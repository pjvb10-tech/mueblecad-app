import './comentarios.css';
import type { Part, Vec3 } from '../../src/core/types';
import { groupOf } from '../../src/core/furniture';
import type { Viewer } from '../../src/web/viewer';
import type { Comentario, Conversacion, Hilo } from '../servidor/comentarios';
import { novedades, quien } from './comentarios-texto';
import { boton, el, fechaHora } from './dom';
import { atender, EnVivo, type Ritmo } from './envivo';

/** Más pausado que el diseño: una conversación no necesita verse al instante. */
export const RITMO_COMENTARIOS: Ritmo = { tramos: [[60_000, 5000], [180_000, 10_000], [Infinity, 20_000]], pausa: 600_000 };
const NOMBRE = 'mcad-nombre-comentarios';

export interface Anfitrion {
  visor: Viewer; caja: HTMLElement; abridor: HTMLElement; seccion: HTMLElement;
  /** Petición a la API de comentarios de este proyecto, con el acceso que corresponda. */
  pedir: (metodo: string, ruta: string, o?: { cuerpo?: unknown; tengo?: string; signal?: AbortSignal }) => Promise<Response>;
  piezas: () => Part[];
  titulo: (mueble: string) => string;
  avisar: (texto: string) => void;
  /** Se abre o se cierra el panel: el 3D cambia de tamaño. */
  alCambiar: (abierto: boolean) => void;
  /** Que la pieza se pueda ver, si está en un mueble que no se muestra. */
  mostrarMueble: (mueble: string) => void;
}

interface Borrador { hilo: string | null; texto: HTMLTextAreaElement; nombre: HTMLInputElement | null; pieza: string; donde: Vec3 | null }

/** Panel de comentarios y sus marcas sobre el 3D. Todo lo que escriben las personas se pone como texto, nunca como HTML. */
export function iniciarComentarios(o: Anfitrion) {
  let datos: Conversacion | null = null, abierto = false, marcando = false, elegido: string | null = null, borrador: Borrador | null = null, firma = '', cortado = false;
  const pines = el('div', 'pines'), marcas = new Map<string, { el: HTMLElement; pieza: string; donde: Vec3 }>();
  o.seccion.querySelector('.vista')!.append(pines);
  const lista = el('div'), forma = el('div'), mal = el('p', 'error'); mal.setAttribute('role', 'alert');
  const nuevo = boton('Nuevo comentario', () => comentar(null, ''), 'primario');
  const cerrarBtn = boton('×', () => mostrar(false)); cerrarBtn.setAttribute('aria-label', 'Cerrar comentarios');
  const nota = el('p', 'tenue');
  o.caja.replaceChildren(el('div', 'cab', el('h2', '', 'Comentarios'), cerrarBtn), nota, el('div', 'fila', nuevo), forma, mal, lista);

  const corto = (p: Part) => { const g = groupOf(p); return p.name.startsWith(g) ? p.name.slice(g.length).trim() || p.name : p.name; };
  const existe = (id: string) => o.piezas().find((p) => p.id === id);

  // --- servidor ---
  const vivo = new EnVivo<Conversacion>('', {
    ritmo: RITMO_COMENTARIOS, pedir: (tengo, signal) => o.pedir('GET', '', { tengo, signal }), aplicar: (d) => recibir(d),
    alEstado: (e) => { if (e === 'fin') { cortado = true; marcar(false); borrador = null; pintar(true); } },
  });
  /** Hace un cambio y pinta lo que devuelve el servidor. */
  async function mandar(metodo: string, ruta: string, cuerpo?: unknown): Promise<string | undefined> {
    mal.textContent = '';
    let r: Response;
    try { r = await o.pedir(metodo, ruta, { cuerpo }); } catch { throw new Error('No hay conexión. Lo que escribiste sigue aquí: inténtalo de nuevo.'); }
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error ?? 'No se pudo completar. Inténtalo de nuevo.');
    vivo.descartar(); // una consulta que venía en camino traería la conversación de antes
    const { nuevo: id, ...d } = j;
    datos = d as Conversacion;
    return id;
  }
  const accion = (f: () => Promise<unknown>) => async () => { try { await f(); pintar(); } catch (e) { mal.textContent = (e as Error).message; mal.scrollIntoView({ block: 'nearest' }); } };
  function recibir(d: Conversacion) {
    const antes = datos;
    datos = d;
    if (antes) { const { n, de } = novedades(antes, d); if (n) o.avisar(`${n === 1 ? 'Comentario nuevo' : `${n} comentarios nuevos`}${de === 'Dueño del proyecto' ? ' del dueño del proyecto' : de ? ` de ${de.replace(/^Tu/, 'tu')}` : ''}`); }
    pintar();
  }

  // --- escribir ---
  function comentar(hilo: string | null, pieza: string, donde: Vec3 | null = null) {
    if (!datos) return;
    const texto = el('textarea'); texto.maxLength = 1000; texto.required = true; texto.rows = 3;
    let nombre: HTMLInputElement | null = null;
    if (datos.pideNombre) {
      nombre = el('input'); nombre.maxLength = 40; nombre.required = true; nombre.autocomplete = 'off';
      try { nombre.value = datos.nombre || sessionStorage.getItem(NOMBRE) || ''; } catch { nombre.value = datos.nombre; }
    }
    borrador = { hilo, texto, nombre, pieza, donde };
    marcar(false);
    pintar(true);
    texto.focus();
  }
  async function enviar(b: Borrador, btn: HTMLButtonElement) {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const id = await mandar('POST', '', { texto: b.texto.value, ...(b.nombre ? { nombre: b.nombre.value } : {}), ...(b.hilo ? { hilo: b.hilo } : b.pieza ? { pieza: b.pieza, donde: b.donde } : {}) });
      if (b.nombre) try { sessionStorage.setItem(NOMBRE, b.nombre.value.trim()); } catch { /* sin almacenamiento: se vuelve a escribir */ }
      if (borrador === b) borrador = null;
      marcar(false);
      elegido = b.hilo ?? id ?? null;
      pintar(true);
      (lista.querySelector<HTMLElement>(`[data-hilo="${elegido}"]`) ?? nuevo).focus({ preventScroll: true });
      lista.querySelector(`[data-hilo="${elegido}"]`)?.scrollIntoView({ block: 'nearest' });
    } catch (e) { mal.textContent = (e as Error).message; mal.scrollIntoView({ block: 'nearest' }); btn.disabled = false; }
  }
  /** Mientras se marca, tocar una pieza la elige en vez de abrirla. */
  function marcar(si: boolean) { marcando = si; o.seccion.classList.toggle('marcando', si); window.dispatchEvent(new Event('resize')); }

  function formulario(b: Borrador): HTMLElement {
    const btn = el('button', 'primario', b.hilo ? 'Responder' : 'Comentar'), partes: Node[] = [];
    if (!b.hilo) {
      const sel = el('select', '', new Option('Todo el proyecto', '')), grupos = new Map<string, Part[]>();
      for (const p of o.piezas()) grupos.set(groupOf(p), [...(grupos.get(groupOf(p)) ?? []), p]);
      for (const g of [...grupos.keys()].sort((x, y) => o.titulo(x).localeCompare(o.titulo(y), 'es', { numeric: true }))) {
        const og = el('optgroup'); og.label = o.titulo(g); og.append(...grupos.get(g)!.map((p) => new Option(corto(p), p.id))); sel.append(og);
      }
      if (b.pieza && !existe(b.pieza)) { b.pieza = ''; b.donde = null; }
      sel.value = b.pieza;
      sel.onchange = () => { b.pieza = sel.value; b.donde = null; pintarPines(); };
      const m = boton(marcando ? 'Cancelar la marca' : 'Marcar en el 3D', () => { marcar(!marcando); pintar(true); o.caja.querySelector<HTMLElement>('.marcar')?.focus({ preventScroll: true }); }, 'marcar'); m.setAttribute('aria-pressed', String(marcando));
      const g = el('p', 'guia', 'Toca la pieza en el punto que quieres comentar. Puedes girar y acercar.'); g.setAttribute('role', 'status'); g.hidden = !marcando;
      partes.push(el('label', '', 'Dónde', sel), m, g);
    }
    if (b.nombre) partes.push(el('label', '', 'Tu nombre', b.nombre), el('p', 'tenue', 'Lo verán las demás personas que comentan. No escribas tu correo.'));
    const f = el('form', '', ...partes, el('label', '', b.hilo ? 'Tu respuesta' : 'Comentario', b.texto), el('div', 'fila', boton('Cancelar', () => { borrador = null; marcar(false); pintar(true); (b.hilo ? lista.querySelector<HTMLElement>(`[data-hilo="${b.hilo}"]`) : nuevo)?.focus({ preventScroll: true }); }), btn));
    f.onsubmit = (e) => { e.preventDefault(); void enviar(b, btn); };
    return f;
  }

  // --- pintar ---
  const numeros = () => new Map((datos?.hilos ?? []).map((h, i) => [h.id, i + 1])); // en orden de llegada: no cambian al resolver
  function mensaje(c: Comentario) {
    const rotulo = c.papel === 'visita' ? ' · sin cuenta, nombre no verificado' : c.papel === 'cuenta' ? ` · ${c.mio ? 'tú' : 'con cuenta'}` : '';
    return el('div', 'msj', el('small', '', el('b', '', quien(c)), `${rotulo} · ${fechaHora(c.creado)}`), c.texto ? el('p', '', c.texto) : el('p', 'borrado', 'Comentario borrado por quien lo escribió'));
  }
  function borrarBtn(c: Comentario, conRespuestas: boolean) {
    const b = boton('Borrar', () => {
      if (b.dataset.seguro) { void accion(() => mandar('DELETE', `/${c.id}`))(); return; }
      b.dataset.seguro = '1'; b.textContent = conRespuestas ? '¿Borrar con sus respuestas?' : '¿Borrar?';
      setTimeout(() => { delete b.dataset.seguro; b.textContent = 'Borrar'; }, 5000);
    }, 'peligro');
    return b;
  }
  function hilo(h: Hilo, n: number) {
    const a = el('article', h.id === elegido ? 'elegido' : ''); a.dataset.hilo = h.id; a.tabIndex = -1;
    const num = el('span', 'num', String(n)); num.setAttribute('aria-hidden', 'true');
    if (h.pieza) {
      const p = existe(h.pieza.id);
      if (p) { const b = boton('', () => ir(h), 'lugar'); b.append(num, `${o.titulo(groupOf(p))} · ${corto(p)}`); b.title = 'Ver en el 3D'; a.append(b); }
      else a.append(el('p', 'lugar', num, `${h.pieza.nombre} — esta pieza ya no está en el diseño`));
    } else a.append(el('p', 'lugar', num, 'Todo el proyecto'));
    a.append(mensaje(h), el('div', 'respuestas', ...h.respuestas.map((r) => { const m = mensaje(r); if (r.borrable) m.append(el('div', 'acc', borrarBtn(r, false))); return m; })));
    if (borrador?.hilo === h.id) a.append(formulario(borrador));
    const acc = el('div', 'acc');
    if (datos!.escribe && borrador?.hilo !== h.id) acc.append(boton('Responder', () => { elegido = h.id; comentar(h.id, ''); }));
    if (datos!.decide) acc.append(boton(h.resuelto ? 'Reabrir' : 'Resolver', accion(() => mandar('PUT', `/${h.id}`, { resuelto: !h.resuelto }))));
    if (h.borrable) acc.append(borrarBtn(h, !datos!.pideNombre && h.respuestas.length > 0));
    for (const b of Array.from(acc.children)) b.setAttribute('aria-label', `${b.textContent}: comentario ${n}`);
    if (acc.childElementCount) a.append(acc);
    return a;
  }
  /** Rehace la lista solo si algo cambió, y conserva el foco, lo escrito y el desplazamiento. */
  function pintar(forzar = false) {
    const abiertos = datos?.hilos.filter((h) => !h.resuelto) ?? [], n = abiertos.length;
    o.abridor.textContent = n ? `Comentarios (${n})` : 'Comentarios';
    const f = JSON.stringify([datos, elegido, cortado, o.piezas().map((p) => [p.id, p.name])]);
    if (!abierto || (!forzar && f === firma)) { pintarPines(); return; }
    firma = f;
    const activo = document.activeElement as HTMLElement | null, dentro = !!activo && o.caja.contains(activo), y = o.caja.scrollTop, de = activo?.closest<HTMLElement>('[data-hilo]')?.dataset.hilo, texto = activo?.textContent;
    const cursor = activo instanceof HTMLTextAreaElement || (activo instanceof HTMLInputElement && activo.type === 'text') ? [activo.selectionStart, activo.selectionEnd] as const : null;
    const nums = numeros(), resueltos = datos?.hilos.filter((h) => h.resuelto) ?? [], desplegado = !!lista.querySelector('details[open]') || resueltos.some((h) => h.id === elegido);
    nuevo.hidden = !datos?.escribe || cortado || (!!borrador && !borrador.hilo);
    nota.textContent = cortado ? 'Los comentarios dejaron de estar disponibles.' : !datos ? 'Cargando…' : !datos.escribe ? 'Con este enlace se pueden leer, pero no escribir.' : n || resueltos.length ? '' : 'Todavía no hay comentarios. Marca una pieza y escribe lo que haya que ver.';
    nota.hidden = !nota.textContent;
    forma.replaceChildren(...(borrador && !borrador.hilo ? [formulario(borrador)] : []));
    const d = el('details', '', el('summary', '', `Resueltos (${resueltos.length})`), ...resueltos.map((h) => hilo(h, nums.get(h.id)!)).reverse()); d.open = desplegado;
    lista.replaceChildren(...(cortado ? [] : [...abiertos.map((h) => hilo(h, nums.get(h.id)!)).reverse(), ...(resueltos.length ? [d] : [])]));
    o.caja.scrollTop = y;
    if (dentro && document.activeElement !== activo) {
      const donde = de ? lista.querySelector<HTMLElement>(`[data-hilo="${de}"]`) : o.caja;
      const igual = activo.isConnected ? activo : Array.from(donde?.querySelectorAll<HTMLElement>('button, summary, select') ?? []).find((b) => b.textContent === texto);
      (igual ?? donde)?.focus({ preventScroll: true });
      if (cursor && activo.isConnected) (activo as HTMLTextAreaElement).setSelectionRange(cursor[0], cursor[1]);
    }
    pintarPines();
  }

  // --- marcas en el 3D ---
  function pintarPines() {
    pines.replaceChildren(); marcas.clear();
    if (!abierto || cortado) return;
    const nums = numeros();
    for (const h of datos?.hilos ?? []) {
      if (h.resuelto && h.id !== elegido) continue;
      if (!h.pieza || !existe(h.pieza.id)) continue;
      const b = boton(String(nums.get(h.id)), () => { elegir(h.id); }, `pin${h.id === elegido ? ' elegido' : ''}`);
      b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); // la lista ofrece lo mismo con teclado y lector de pantalla
      marcas.set(h.id, { el: b, pieza: h.pieza.id, donde: h.donde ?? [0.5, 0.5, 0.5] });
    }
    if (borrador?.pieza) marcas.set('', { el: el('span', 'pin nuevo', '+'), pieza: borrador.pieza, donde: borrador.donde ?? [0.5, 0.5, 0.5] });
    pines.append(...[...marcas.values()].map((m) => m.el));
    colocar();
  }
  function colocar() {
    for (const m of marcas.values()) {
      const p = o.visor.screenOf(m.pieza, m.donde);
      m.el.hidden = !p;
      if (p) m.el.style.transform = `translate(${p[0]}px, ${p[1]}px) translate(-50%, -50%)`;
    }
  }
  o.visor.onPlaced = colocar;
  function elegir(id: string) {
    elegido = id;
    pintar(true);
    const a = lista.querySelector<HTMLElement>(`[data-hilo="${id}"]`);
    a?.scrollIntoView({ block: 'nearest' }); a?.focus({ preventScroll: true });
  }
  function ir(h: Hilo) {
    const p = existe(h.pieza!.id);
    if (!p) return;
    elegido = h.id;
    o.mostrarMueble(groupOf(p));
    pintar(true);
    if (!o.visor.screenOf(p.id, h.donde ?? [0.5, 0.5, 0.5])) { o.avisar('Esa pieza no se ve ahora: enciende su capa en «Mostrar» o usa «Encuadrar».'); return; }
    o.visor.flashPart(p.id, 2500, matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function mostrar(v: boolean) {
    if (v === abierto) return;
    abierto = v;
    if (!v) marcar(false);
    o.caja.hidden = !v; o.seccion.classList.toggle('comentando', v);
    o.abridor.classList.toggle('activo', v); o.abridor.setAttribute('aria-expanded', String(v));
    o.alCambiar(v);
    pintar(true);
    if (v) cerrarBtn.focus({ preventScroll: true }); else o.abridor.focus({ preventScroll: true });
  }
  o.abridor.hidden = false;
  o.abridor.onclick = () => mostrar(!abierto);
  atender(vivo);

  return {
    mostrar, abierto: () => abierto,
    /** Toque en una pieza. Devuelve si lo usó: si no se está marcando, el toque sigue su curso normal. */
    tocar(id: string, donde: Vec3): boolean {
      if (!marcando || !borrador) return false;
      borrador.pieza = id; borrador.donde = donde;
      marcar(false); pintar(true);
      borrador.texto.focus();
      return true;
    },
    /** Escape: primero deja de marcar, luego cierra. */
    escapar(): boolean { if (!abierto) return false; if (marcando) { marcar(false); pintar(true); } else mostrar(false); return true; },
    /** El diseño cambió: las marcas siguen a sus piezas. */
    refrescar: () => pintar(),
  };
}
