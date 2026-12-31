import type { Publico } from '../publico';
import { nombreAcabado } from '../publico';
import { Viewer, type FlashItem } from '../../src/web/viewer';
import { setupLook } from '../../src/web/lookPanel';
import { renderCheck } from '../../src/web/checkList';
import { checkSummary, type DesignCheck, type Finding } from '../../src/core/designCheck';
import { boundsOf, isRotated, partBounds } from '../../src/core/solids';
import type { Part, Vec3 } from '../../src/core/types';
import { comoProyecto, leerCasa, m2, materialesDe, medidas, medidasMueble, mm, murosPorDefinir, nombreHab, notasUbicadas, tipoVano, vanosDeHabitacion, type Casa, type Mueble, type NotaUbicada } from './datos';
import { comparar, hayCambios, resumir, type Cambios } from './cambios';
import { avisoSolicitud, botonGoogle } from './entrada';
import { iniciarComentarios } from './comentarios';
import { atender, EnVivo, type Estado } from './envivo';
import type { Editor } from './editor';
import { Lienzo } from './lienzo';
import { alzado, murosConAlzado, plantaGeneral, plantaHabitacion, vistasMueble, type Plano } from './planos';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
/** Crea un elemento con texto: todo lo que viene del proyecto se escribe como texto, nunca como HTML. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, clase = '', ...hijos: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  e.append(...hijos);
  return e;
}

// --- carga ------------------------------------------------------------------------------------------

/** El secreto va detrás de «#»: el navegador no lo envía en la dirección, así que no queda en registros. Viaja solo en una cabecera. */
const token = () => decodeURIComponent(location.hash.slice(1));
/**
 * De dónde viene el proyecto: de un enlace (el visitante no necesita cuenta y no se mandan galletas) o, desde el panel, de la propia cuenta
 * con ?propio=id o ?compartido=id.
 */
const deCuenta = (() => {
  const p = new URLSearchParams(location.search), id = /^[0-9a-f-]{36}$/;
  if (id.test(p.get('propio') ?? '')) return `/api/proyectos/${p.get('propio')}/ver`;
  return id.test(p.get('compartido') ?? '') ? `/api/compartidos/${p.get('compartido')}/ver` : null;
})();
const pedir = (huella = '', mas: { tengo?: string; signal?: AbortSignal } = {}) => {
  const headers = { ...(mas.tengo ? { 'if-none-match': mas.tengo } : {}) }, { signal } = mas;
  return deCuenta
    ? fetch(deCuenta + (huella && `/${huella}`), { headers, cache: 'no-cache', signal })
    : fetch(huella ? `/api/ver/texturas/${huella}` : '/api/ver', { headers: { ...headers, 'x-enlace': token() }, credentials: 'omit', cache: 'no-cache', signal });
};

/** Los comentarios usan el mismo acceso que el proyecto: el enlace, o la sesión con su ficha en cada escritura. */
let ficha = '';
async function pedirComentarios(metodo: string, ruta: string, o: { cuerpo?: unknown; tengo?: string; signal?: AbortSignal } = {}): Promise<Response> {
  const headers: Record<string, string> = { ...(o.tengo ? { 'if-none-match': o.tengo } : {}) }, body = o.cuerpo === undefined ? undefined : JSON.stringify(o.cuerpo);
  if (!deCuenta) return fetch(`/api/ver/comentarios${ruta}`, { method: metodo, headers: { ...headers, 'x-enlace': token() }, body, credentials: 'omit', cache: 'no-store', signal: o.signal });
  if (metodo !== 'GET') await pedirFicha();
  return fetch(`${deCuenta.replace(/ver$/, 'comentarios')}${ruta}`, { method: metodo, headers: { ...headers, 'x-csrf': ficha }, body, cache: 'no-store', signal: o.signal });
}

/** Edición: solo en un proyecto propio. El servidor lo comprueba otra vez en cada petición. */
const rutaPropia = deCuenta?.startsWith('/api/proyectos/') ? deCuenta.replace(/\/ver$/, '') : null;
const pedirFicha = async (renovar = false) => { if (renovar || !ficha) ficha = (await fetch('/api/sesion').then((r) => (r.ok ? r.json() : null)))?.csrf ?? ''; return ficha; };
let vivo: EnVivo<Publico> | undefined;

let clave = '';
async function abrir() {
  clave = token();
  $('espera').hidden = false; $('app').hidden = true; $('reintentar').hidden = true;
  $('esperaTexto').textContent = 'Cargando el proyecto…';
  try {
    const r = deCuenta || /^[\w-]{43}$/.test(clave) ? await pedir() : null;
    if (r?.status === 401) { location.replace('/'); return; }
    if (!r || r.status === 404) { $('esperaTexto').textContent = 'Este enlace no está disponible. Pide uno nuevo a quien te lo envió.'; return; }
    if (!r.ok) throw new Error();
    const aplicar = iniciar(await r.json() as Publico, r.headers.get('x-comentarios') === '1');
    seguir(r.headers.get('etag') ?? '', aplicar);
    $('miAgente').textContent = deCuenta ? 'Volver al panel' : 'Usar mi agente';
    $('miAgente').onclick = deCuenta ? () => { location.href = '/'; } : () => void ofrecerCuenta(r.headers.get('x-copia') === '1');
  } catch {
    $('esperaTexto').textContent = 'No se pudo cargar el proyecto. Revisa tu conexión e inténtalo de nuevo.';
    $('reintentar').hidden = false;
  }
}
$('reintentar').onclick = () => void abrir();
window.addEventListener('hashchange', () => { if (token() !== clave) location.reload(); });

const imagen = async (huella: string): Promise<HTMLImageElement | null> => {
  try {
    const r = await pedir(encodeURIComponent(huella));
    if (!r.ok) return null;
    const img = new Image(), url = URL.createObjectURL(await r.blob());
    img.src = url;
    await img.decode();
    URL.revokeObjectURL(url);
    return img;
  } catch { return null; }
};

// --- en vivo ------------------------------------------------------------------------------------------

let ocultarAviso = 0;
/** Aviso breve sobre el contenido; `fijo` se queda. */
function avisar(texto: string, fijo = false) {
  clearTimeout(ocultarAviso);
  $('novedad').textContent = texto; $('novedad').classList.toggle('fija', fijo); $('novedad').hidden = !texto;
  if (!fijo) ocultarAviso = window.setTimeout(() => { $('novedad').hidden = true; }, 6000);
}
const ROTULO: Record<Estado, string> = { vivo: 'En vivo', oculta: 'En vivo', error: 'Reconectando…', pausa: 'En pausa · Reanudar', fin: 'Sin actualizar' };
/** Muestra los cambios a medida que se guardan. Lo que ya se cargó sigue en pantalla aunque se pierda el acceso. */
function seguir(huella: string, aplicar: (p: Publico, agente: boolean, huella: string) => void) {
  const b = $<HTMLButtonElement>('vivo');
  const alEstado = (e: Estado, motivo?: number) => {
    b.hidden = false; b.textContent = ROTULO[e]; b.className = e; b.disabled = e !== 'pausa' && e !== 'error';
    b.title = e === 'pausa' ? 'Se detuvo tras un rato sin cambios. Toca cualquier parte para seguir.' : e === 'vivo' ? 'Los cambios aparecen solos' : '';
    if (e === 'fin') avisar(motivo === 401 ? 'Tu sesión se cerró. Entra otra vez desde el panel para seguir viendo los cambios.' : deCuenta?.startsWith('/api/proyectos') ? 'Este proyecto ya no está en tu cuenta. Lo que ves es lo último que se cargó.' : 'Este enlace dejó de estar disponible. Lo que ves es lo último que se cargó.', true);
  };
  // el botón no necesita su propia acción: cualquier toque en la página reanuda
  atender(vivo = new EnVivo<Publico>(huella, { pedir: (tengo, signal) => pedir('', { tengo, signal }), aplicar: (p, r) => aplicar(p, r.headers.get('x-cambio') === 'agente', r.headers.get('etag') ?? ''), alEstado }));
}

/** Ofrece llevar este proyecto a la cuenta de quien mira. El visor no sabe ni muestra nada de quien lo compartió. */
async function ofrecerCuenta(copia: boolean) {
  const d = $<HTMLDialogElement>('cuenta'), mal = el('p', 'error'), cabeceras = { 'x-enlace': token() };
  mal.setAttribute('role', 'alert');
  const s = await fetch('/api/sesion').then((r) => (r.ok ? r.json() : null), () => null) as { csrf: string; cuenta: { nombre: string } } | null;
  const mandar = async (ruta: string, csrf = '') => {
    const r = await fetch(ruta, { method: 'POST', headers: { ...cabeceras, 'x-csrf': csrf }, body: '{}' }), j = await r.json().catch(() => null);
    if (!r.ok) throw new Error(j?.error ?? 'No se pudo completar. Inténtalo de nuevo.');
    return j;
  };
  let accion: HTMLElement;
  if (s) {
    const b = el('button', 'primario', 'Agregar a mi cuenta');
    b.onclick = async () => { b.disabled = true; try { await mandar('/api/compartidos', s.csrf); location.href = '/#compartidos'; } catch (e) { mal.textContent = (e as Error).message; b.disabled = false; } };
    accion = el('div', '', el('p', 'tenue', `Entraste como ${s.cuenta.nombre}`), b);
  } else {
    const { google, solicitud } = await fetch('/api/entrada').then((r) => r.json(), () => ({ google: false }));
    accion = el('div', '', botonGoogle('Continuar con Google', () => mandar('/api/google/iniciar'), (m) => { mal.textContent = m; }, google), ...(google ? avisoSolicitud(solicitud) : [el('p', 'tenue', 'Aún no configurado')]));
  }
  const cerrar = el('button', '', 'Ahora no'); cerrar.onclick = () => d.close();
  d.replaceChildren(el('h2', '', 'Entrar para usar mi agente'),
    el('p', '', 'Agrega este proyecto a tu cuenta y conecta Claude, ChatGPT o Gemini para que lo consulten y lo midan por ti.'),
    el('p', '', copia ? 'Es de solo lectura, pero puedes hacer una copia tuya y modificarla. El original nunca cambia.' : 'Es de solo lectura: el original nunca cambia.'),
    el('p', 'tenue', `Si quien lo compartió revoca el enlace, dejarás de verlo${copia ? '; las copias que hayas hecho se conservan' : ''}.`), accion, mal, cerrar);
  d.showModal();
}

// --- aplicación ---------------------------------------------------------------------------------------

type Pestana = 'd3' | 'planos' | 'muebles';

/** Cuánto dura el resaltado de lo que cambió. */
const DESTACADO = 4000;

/** Arma la aplicación y devuelve cómo aplicarle una versión más nueva. */
function iniciar(pub: Publico, conComentarios: boolean) {
  $('espera').hidden = true; $('app').hidden = false;
  let casa: Casa = leerCasa(pub), notas = notasUbicadas(casa), proyecto = comoProyecto(pub);
  function pintarTitulo() {
    document.title = pub.nombre;
    $('nombre').textContent = pub.nombre;
    $('fecha').textContent = `Actualizado ${new Date(pub.actualizado).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  }
  pintarTitulo();

  let editor: Editor | null = null, ultimo = pub;
  const editando = () => !!editor?.abierto();
  let pestana: Pestana = 'd3', sala = '', elegido: string | null = null, hoja = 0;
  const hab = () => casa.habitaciones.find((h) => h.sala.id === sala);

  // --- 3D ---
  const tactil = matchMedia('(pointer: coarse)').matches;
  if (!tactil) $('ayuda3d').textContent = 'Arrastra para girar, usa la rueda para acercar y el botón derecho para desplazar. Haz clic en un mueble para ver sus medidas.';
  const visor = new Viewer($<HTMLCanvasElement>('lienzo3d'), { readOnly: { nextFrame: (f) => { requestAnimationFrame(f); } }, maxPixelRatio: tactil ? 1.75 : 2, shadowSize: tactil ? 1024 : 2048, loadImage: imagen });
  visor.setGrid(!casa.plan);
  const capas: Record<string, { texto: string; ver: boolean; si: () => boolean }> = {
    muros: { texto: 'Muros', ver: true, si: () => !!casa.plan },
    techo: { texto: 'Techo', ver: false, si: () => !!casa.plan?.roof },
    acabados: { texto: 'Pisos y revestimientos', ver: true, si: () => !!Object.keys(pub.acabados).length },
    nombres: { texto: 'Nombres', ver: true, si: () => !!casa.plan },
    claves: { texto: 'Claves de muros y vanos', ver: false, si: () => !!casa.plan },
    espacio: { texto: 'Espacio', ver: true, si: () => !casa.plan && !!pub.espacio },
  };
  const ocultas = new Set<string>();
  let rotulos = rotulosNotas(casa, notas), tocado = false;

  function pintar3d() {
    $('d3').classList.toggle('claves', capas.claves.ver);
    $('d3').classList.toggle('sin-nombres', !capas.nombres.ver);
    // de lejos y en una pantalla pequeña, los nombres completos se taparían unos a otros: queda la clave (H5) y el nombre está en la lista
    const angosta = visor.viewSize().w < 700, plan = proyecto.plan;
    const pieza = mirar.piece() ?? editor?.pieza() ?? null;
    visor.update(plan && angosta ? { ...proyecto, plan: { ...plan, rooms: plan.rooms?.map((r) => (r.id === sala ? r : { ...r, name: '' })) } } : proyecto, {
      selected: pieza ? new Set([pieza]) : new Set(casa.muebles.find((m) => m.nombre === elegido)?.piezas.map((p) => p.id)),
      isHidden: (p) => ocultas.has(p.layer!), showRoom: capas.espacio.ver, showWalls: capas.muros.ver, showRoof: capas.techo.ver, showFloors: capas.acabados.ver,
      catalog: pub.catalogo, pendingWalls: murosPorDefinir(pub.notas), notes: !capas.nombres.ver ? [] : angosta && !sala ? rotulos.map((r) => ({ ...r, text: `Nota ${r.n}` })) : rotulos,
    });
  }
  /** Lleva la cámara a una caja vista desde `dir`, entera y centrada también con la pantalla en vertical. */
  function encuadrar(min: Vec3, max: Vec3, dir: Vec3) {
    const { w, h } = visor.viewSize(), c = [0, 1, 2].map((i) => (min[i] + max[i]) / 2) as Vec3;
    const n = Math.hypot(...dir), d = dir.map((v) => v / n) as Vec3;
    // ejes de la pantalla para esa dirección
    const der: Vec3 = [d[2], 0, -d[0]], nd = Math.hypot(...der) || 1, r = der.map((v) => v / nd) as Vec3;
    const up: Vec3 = [d[1] * r[2] - d[2] * r[1], d[2] * r[0] - d[0] * r[2], d[0] * r[1] - d[1] * r[0]];
    // en el celular la ficha tapa la parte de abajo: se encuadra en lo que queda a la vista
    const tapa = tapado('d3'), total = Math.tan((35 / 2) * Math.PI / 180), tv = total * (1 - tapa / h), th = total * (w / h);
    let dist = 0;
    for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) {
      const v = [x - c[0], y - c[1], z - c[2]], p = (e: Vec3) => Math.abs(v[0] * e[0] + v[1] * e[1] + v[2] * e[2]);
      dist = Math.max(dist, p(r) / th + (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]), p(up) / tv + (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]));
    }
    dist *= 1.08;
    const baja = dist * total * (tapa / h), meta = c.map((v, i) => v - up[i] * baja) as Vec3;
    visor.setCamera(meta.map((v, i) => v + d[i] * dist) as Vec3, meta);
  }
  /** Píxeles del área de trabajo que cubre la ficha (solo cuando va pegada abajo, a todo el ancho). */
  const tapado = (area: string) => ($('ficha').hidden || matchMedia('(min-width: 900px)').matches ? 0 : Math.max(0, $(area).getBoundingClientRect().bottom - $('ficha').getBoundingClientRect().top));
  let desde: Vec3 | null = null; // desde dónde mirar el mueble que se ve solo: de frente a sus cajones y puertas
  function encuadre(desdeArriba = false) {
    const m = casa.muebles.find((x) => x.nombre === elegido), h = hab(), alto = casa.plan?.panelH ?? 2440;
    let min: Vec3, max: Vec3, dir: Vec3 = [0.45, 0.95, 1];
    if (m) { min = m.min; max = m.max; dir = haciaDentro(casa, m); const g = Math.max(350, Math.max(...m.size) * 0.45); min = min.map((v) => v - g) as Vec3; max = max.map((v) => v + g) as Vec3; }
    else if (h) { min = [h.sala.x0, 0, h.sala.z0]; max = [h.sala.x1, alto, h.sala.z1]; dir = [0.25, 1.35, 0.9]; }
    else if (casa.plan) {
      const w = casa.plan.walls!;
      min = [Math.min(...w.map((q) => q.x0)), 0, Math.min(...w.map((q) => q.z0))]; max = [Math.max(...w.map((q) => q.x1)), alto, Math.max(...w.map((q) => q.z1))];
      // con la pantalla en vertical, la casa se mira a lo largo de su lado mayor: así ocupa mucho más
      const v = visor.viewSize();
      if (v.h > v.w && max[0] - min[0] > max[2] - min[2]) dir = [1, 1.15, 0.35];
    } else {
      const b = pub.piezas.map(partBounds);
      min = [0, 1, 2].map((i) => Math.min(...b.map((q) => q.min[i]))) as Vec3; max = [0, 1, 2].map((i) => Math.max(...b.map((q) => q.max[i]))) as Vec3;
      if (!b.length) { min = [0, 0, 0]; max = [1000, 1000, 1000]; }
      dir = [0.7, 0.5, 1];
    }
    const visto = mirar.isOpen() && (visor.getLook().only !== null || (visor.getLook().explode > 0 && !casa.plan)) ? visor.bounds() : null;
    if (visto) {
      // un solo mueble o piezas separadas: manda lo que se ve, no las medidas del proyecto
      const g = Math.max(120, Math.max(...visto.max.map((v, i) => v - visto.min[i])) * 0.06);
      min = visto.min.map((v) => v - g) as Vec3; max = visto.max.map((v) => v + g) as Vec3;
      const solo = casa.muebles.find((x) => x.nombre === visor.getLook().only);
      dir = desde ?? (solo ? haciaDentro(casa, solo) : dir);
    }
    encuadrar(min, max, desdeArriba ? [0, 1, 0.001] : dir);
  }
  /** Abrir cajones y puertas, ver por dentro, despiece y un solo mueble. Cierra la ficha: abajo cabe una sola cosa. */
  const mirar = setupLook({
    viewer: visor, el: $('mirar'), parts: () => pub.piezas.filter((p) => !ocultas.has(p.layer!)), title: (g) => casa.muebles.find((m) => m.nombre === g)?.corto ?? g,
    repaint: () => { if (pestana === 'd3') pintar3d(); }, frame: (d) => { desde = d; encuadre(); },
    onToggle: (v) => {
      desde = null;
      if (v) { comentarios?.mostrar(false); editor?.mostrar(false); elegir(null); }
      $('ayuda3d').hidden = true;
      $('mirarBtn').classList.toggle('activo', v); $('mirarBtn').setAttribute('aria-expanded', String(v));
      window.dispatchEvent(new Event('resize')); // el 3D cambia de tamaño
    },
  });
  // con los comentarios encima, el botón vuelve a mostrar el panel, que seguía activo detrás
  $('mirarBtn').onclick = () => { if (comentarios?.abierto() && mirar.isOpen()) comentarios.mostrar(false); else mirar.show(!mirar.isOpen()); };
  const comentarios = conComentarios ? iniciarComentarios({
    visor, caja: $('comentarios'), abridor: $('comentariosBtn'), seccion: $('d3'), pedir: pedirComentarios, avisar,
    piezas: () => pub.piezas, titulo: (g) => casa.muebles.find((m) => m.nombre === g)?.corto ?? g,
    mostrarMueble: (g) => { const { only } = visor.getLook(); if (only !== null && only !== g) mirar.solo(null, false); },
    alCambiar: (v) => { if (v) { editor?.mostrar(false); elegir(null); } $('ayuda3d').hidden = true; window.dispatchEvent(new Event('resize')); },
  }) : null;
  if (new URLSearchParams(location.search).has('comentarios')) setTimeout(() => comentarios?.mostrar(true));
  visor.onPick = (id, at) => { if (comentarios?.tocar(id, at)) return; if (mirar.isOpen()) return mirar.tap(id); if (editando()) return editor!.tocar(id); const p = pub.piezas.find((q) => q.id === id); if (p) elegir(p.group === elegido ? null : p.group!); };
  $('encuadrar').onclick = () => encuadre();
  $('arriba').onclick = () => encuadre(true);
  $('lienzo3d').addEventListener('pointerdown', () => { $('ayuda3d').hidden = true; tocado = true; }, { once: true });

  // --- edición: se carga al pedirla, y solo en un proyecto propio ---
  const editarBtn = $<HTMLButtonElement>('editarBtn');
  async function editar(mueble: string | null = null) {
    if (!rutaPropia) return;
    cambiar('d3');
    if (!editor) {
      if (editarBtn.disabled) return;
      editarBtn.disabled = true; editarBtn.textContent = 'Abriendo…';
      try {
        editor = await (await import('./editor')).crearEditor({
          visor, caja: $('editar'), estado: $<HTMLButtonElement>('guardado'), ruta: `${rutaPropia}/edicion`, ficha: pedirFicha,
          pub: () => pub, guardado: () => ultimo, mostrar: (p, o) => aplicar(p, o.agente, o.ajeno), elegido: () => elegido, elegir, titulo: (g) => casa.muebles.find((m) => m.nombre === g)?.corto ?? g,
          repintar: () => { if (pestana === 'd3') pintar3d(); }, avisar, info: (t) => { $('ayuda3d').textContent = t ?? ''; $('ayuda3d').hidden = !t; },
          alCambiar: (v) => {
            if (v) { mirar.show(false); comentarios?.mostrar(false); }
            $('ayuda3d').hidden = true;
            editarBtn.classList.toggle('activo', v); editarBtn.setAttribute('aria-expanded', String(v));
            pintarFicha(); pintar3d();
            window.dispatchEvent(new Event('resize'));
          },
          tengo: (h) => vivo?.tengo(h), sala: () => { const h = hab(); return h ? { x0: Math.min(...h.piso.map((r) => r.x0)), z0: Math.min(...h.piso.map((r) => r.z0)) } : null; }, encuadrar: () => encuadre(),
        });
      } catch (e) { avisar((e as Error).message.startsWith('Failed') ? 'No hay conexión. Inténtalo de nuevo.' : (e as Error).message); return; } finally { editarBtn.disabled = false; editarBtn.textContent = 'Editar'; }
    }
    editor.mostrar(true, mueble);
  }
  editarBtn.onclick = () => { if (editando()) editor!.mostrar(false); else void editar(elegido); };

  // --- capas ---
  const caja = (texto: string, ver: boolean, cambiar: (v: boolean) => void) => {
    const i = el('input'); i.type = 'checkbox'; i.checked = ver;
    i.onchange = () => { cambiar(i.checked); pintar3d(); mirar.refresh(); };
    return el('label', '', i, texto);
  };
  let capasPintadas = '';
  function pintarCapas() {
    const fijas = Object.values(capas).filter((c) => c.si()), nombres = [...new Set(pub.piezas.map((p) => p.layer!))].sort((a, b) => a.localeCompare(b, 'es'));
    const lista = JSON.stringify([fijas.map((c) => c.texto), nombres]);
    if (lista === capasPintadas) return; // un cambio que no agrega ni quita capas no toca la lista, que puede estar abierta
    capasPintadas = lista;
    $('capas').replaceChildren(
      ...fijas.map((c) => caja(c.texto, c.ver, (v) => { c.ver = v; })),
      ...nombres.map((n) => caja(n === 'Referencia' ? 'Equipos y decoración' : `Muebles: ${n.toLowerCase()}`, !ocultas.has(n), (v) => { if (v) ocultas.delete(n); else ocultas.add(n); })));
  }
  pintarCapas();
  const abrirCapas = (v: boolean) => { $('capas').hidden = !v; $('capasBtn').setAttribute('aria-expanded', String(v)); };
  $('capasBtn').onclick = () => abrirCapas($('capas').hidden);
  document.addEventListener('pointerdown', (e) => { if (!(e.target as Element).closest('.barra')) abrirCapas(false); });
  document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if ($('capas').hidden && pestana === 'd3' && comentarios?.escapar()) return; if ($('capas').hidden && !elegido && mirar.isOpen() && pestana === 'd3') { mirar.show(false); $('mirarBtn').focus(); } abrirCapas(false); elegir(null); });

  // --- planos ---
  const lienzo = new Lienzo($('plano'));
  lienzo.alTocar = (m) => elegir(m);
  lienzo.alCambiarTamano = () => { if (pestana === 'planos') pintarPlano(); };
  $('mas').onclick = () => lienzo.zoom(1 / 1.6);
  $('menos').onclick = () => lienzo.zoom(1.6);
  $('todo').onclick = () => lienzo.ajustar();

  /** Hojas disponibles según la habitación elegida. */
  function hojas(): { nombre: string; hacer: (esc: number) => Plano; w: number; h: number }[] {
    const h = hab();
    if (!casa.plan) return vistasMueble(casa, 1).map((v, i) => ({ nombre: ['Frente', 'Planta', 'Lado'][i] ?? v.titulo, hacer: (esc: number) => vistasMueble(casa, esc)[i], w: v.caja.w, h: v.caja.h }));
    if (!h) { const w = casa.plan.walls!, X = Math.max(...w.map((q) => q.x1)) - Math.min(...w.map((q) => q.x0)), Z = Math.max(...w.map((q) => q.z1)) - Math.min(...w.map((q) => q.z0)); return [{ nombre: 'Planta general', hacer: (e) => plantaGeneral(casa, notas, e), w: X, h: Z }]; }
    return [
      { nombre: 'Planta', hacer: (e) => plantaHabitacion(casa, h, notas, e), w: h.sala.x1 - h.sala.x0, h: h.sala.z1 - h.sala.z0 },
      ...murosConAlzado(casa, h).map(({ cara, lado }) => ({ nombre: `Muro ${lado}`, hacer: (e: number) => alzado(casa, h, cara, lado, notas, e), w: cara.a1 - cara.a0, h: casa.plan!.panelH ?? 2440 })),
    ];
  }
  /** `conservar`: la misma hoja con cambios, sin perder el zoom. */
  function pintarPlano(conservar = false) {
    const lista = hojas();
    hoja = Math.min(hoja, Math.max(0, lista.length - 1));
    $('hojas').replaceChildren(...(lista.length > 1 ? lista.map((x, i) => {
      const b = el('button', '', x.nombre);
      b.setAttribute('aria-pressed', String(i === hoja));
      b.onclick = () => { hoja = i; pintarPlano(); };
      return b;
    }) : []));
    if (!lista.length || !lienzo.visible) return;
    // las cotas se separan en píxeles: la escala se busca en dos pasos, porque su margen también ocupa sitio
    const x = lista[hoja];
    let p = x.hacer(lienzo.escalaPara(x.w, x.h) * 1.3);
    p = x.hacer(lienzo.escalaPara(p.caja.w, p.caja.h));
    lienzo.mostrar(p, conservar);
    lienzo.marcar(elegido);
    pintarDetalle();
  }
  function pintarDetalle() {
    const h = hab(), out: HTMLElement[] = [];
    if (h) {
      const caj = el('div', '', el('h2', '', nombreHab(h)), el('p', '', `Superficie ${m2(h.area)} · altura de muros ${mm(casa.plan!.panelH ?? 2440)} mm`));
      const ac = pub.acabados[h.sala.id], piso = nombreAcabado(ac?.floor, pub.catalogo), muro = nombreAcabado(ac?.walls, pub.catalogo);
      const pend = notas.filter((n) => n.porDefinir && n.hab === h.sala.id);
      if (piso) caj.append(el('p', '', `Piso: ${piso}`));
      if (muro) caj.append(el('p', '', `Muros: ${muro}${pend.length ? `, salvo los muros por definir (${pend.length > 1 ? 'notas' : 'nota'} ${pend.map((n) => n.n).join(', ')})` : ''}`));
      out.push(caj);
    }
    const suyas = h ? notas.filter((n) => n.sala === h.sala || !n.sala) : notas;
    if (suyas.length) out.push(el('div', '', el('h2', '', 'Notas'), listaNotas(suyas)));
    const vanos = h ? vanosDeHabitacion(casa, h) : casa.vanos;
    if (vanos.length) {
      const t = el('table'), cab = el('tr');
      for (const s of ['Clave', 'Tipo', 'Ancho × alto', 'Antepecho']) cab.append(el('th', '', s));
      t.append(el('thead', '', cab), el('tbody', '', ...vanos.map((v) => el('tr', '', el('td', '', v.o.tag ? `${v.id} (${v.o.tag})` : v.id), el('td', '', tipoVano(v)), el('td', '', `${mm(v.a1 - v.a0)} × ${mm(v.o.h)}`), el('td', '', v.o.y > 1 ? mm(v.o.y) : 'a piso')))));
      out.push(el('div', '', el('h2', '', 'Puertas y ventanas'), t));
    }
    if (casa.plan) out.push(el('p', 'tenue', h ? 'Cotas interiores entre caras de muro. Trazo azul discontinuo: muebles colgados. Acerca el plano para ver las medidas pequeñas.' : 'Cotas interiores de cada habitación y totales de la casa. Elige una habitación para verla con más detalle.'));
    $('detalle').replaceChildren(...out);
  }
  const listaNotas = (l: NotaUbicada[]) => el('ul', 'notas', ...l.map((n) => {
    const lugar = [n.sala && (n.sala.name || n.sala.id), n.caras.length ? `muro ${n.caras[0].side}` : ''].filter(Boolean).join(', ');
    return el('li', '', el('b', '', String(n.n)), el('span', '', n.texto, ...(lugar || n.porDefinir ? [el('small', '', [lugar, n.porDefinir ? 'acabado por definir' : ''].filter(Boolean).join(' · '))] : [])));
  }));

  // --- lista de muebles ---
  function pintarMuebles() {
    const cont = el('div'), h = hab();
    const grupo = (titulo: string, l: Mueble[]) => {
      if (!l.length) return;
      cont.append(el('h2', '', titulo), el('ul', '', ...l.map((m) => {
        const q = medidasMueble(m), b = el('button', '', m.corto, el('small', '', `${mm(q.ancho)} × ${mm(q.alto)} × ${mm(q.fondo)} mm`));
        b.onclick = () => elegir(m.nombre);
        b.dataset.mueble = m.nombre;
        return el('li', '', b);
      })));
    };
    for (const x of h ? [h] : casa.habitaciones) grupo(nombreHab(x), casa.muebles.filter((m) => m.hab === x.sala.id));
    if (!h) grupo(casa.habitaciones.length ? 'Sin habitación' : 'Muebles', casa.muebles.filter((m) => !m.hab));
    if (!cont.childElementCount) cont.append(el('p', 'tenue', h ? 'Esta habitación no tiene muebles en el proyecto.' : 'El proyecto no tiene muebles.'));
    else cont.prepend(el('p', 'tenue', 'Ancho × alto × fondo'));
    if (deRevision) cont.prepend(cajaRevision);
    $('muebles').replaceChildren(cont);
    void revisar();
  }

  // --- revisión del diseño: solo en los proyectos propios. La hace el servidor, que tiene los datos que el visor no recibe (rebajes, herrajes) ---
  const deRevision = rutaPropia && `${rutaPropia}/revision`;
  const resumen = el('summary', '', 'Revisión del diseño'), hallazgos = el('div'), cajaRevision = el('details', 'revisar', resumen, hallazgos);
  let revisada: Publico | null = null;
  async function revisar() {
    if (!deRevision || revisada === pub) return;
    const de = revisada = pub;
    try {
      let c = editor?.revisar(); // lo que se está editando puede no estar guardado todavía
      if (!c) {
        const r = await fetch(deRevision, { cache: 'no-store' });
        if (!r.ok) throw new Error();
        c = await r.json() as DesignCheck;
      }
      if (de !== pub) return; // llegó otra versión entretanto
      resumen.textContent = `Revisión del diseño: ${c.findings.length ? checkSummary(c) : 'sin problemas a la vista'}`;
      renderCheck(hallazgos, c, { pick: senalar, title: (g) => casa.muebles.find((m) => m.nombre === g)?.corto ?? g });
    } catch { if (de === pub) { revisada = null; resumen.textContent = 'Revisión del diseño: no se pudo hacer. Vuelve a abrir esta pestaña para reintentar.'; } }
  }
  /** Lleva al 3D y resalta las piezas del hallazgo. */
  function senalar(f: Finding) {
    const ids = new Set(f.parts), l = pub.piezas.filter((p) => ids.has(p.id));
    if (!l.length) return;
    cambiar('d3'); mirar.show(false); $('ayuda3d').hidden = true;
    const g = f.furniture || l[0].group!;
    if (elegido !== g) elegir(g);
    encuadre();
    visor.flash(l.slice(0, 60).map((p) => ({ ...partBounds(p), ids: [p.id], kind: 'edit' as const })), DESTACADO, matchMedia('(prefers-reduced-motion: reduce)').matches);
    avisar(`${f.title.charAt(0).toUpperCase()}${f.title.slice(1)}`);
  }

  // --- ficha ---
  function elegir(nombre: string | null) {
    if (elegido === nombre) return;
    if (nombre) { mirar.show(false); comentarios?.mostrar(false); }
    elegido = nombre;
    if (pestana === 'd3') pintar3d(); else if (pestana === 'planos') lienzo.marcar(nombre);
    pintarFicha();
    editor?.alElegir();
    $('ficha').scrollTop = 0;
    if (nombre && pestana === 'planos') lienzo.asomar(nombre, tapado('plano'));
  }
  function pintarFicha() {
    const m = casa.muebles.find((x) => x.nombre === elegido);
    $('ficha').hidden = !m || (editando() && pestana === 'd3');
    if (!m || $('ficha').hidden) return;
    const q = medidasMueble(m), h = casa.habitaciones.find((x) => x.sala.id === m.hab);
    const cerrar = el('button', 'cerrar', '×'); cerrar.setAttribute('aria-label', 'Cerrar'); cerrar.onclick = () => elegir(null);
    const donde = [`Ancho × alto × fondo`, m.min[1] > 1 ? `a ${mm(m.min[1])} mm del piso` : 'apoyado en el piso', h && nombreHab(h)].filter(Boolean).join(' · ');
    const datos = [el('p', 'med', `${mm(q.ancho)} × ${mm(q.alto)} × ${mm(q.fondo)} mm`), el('p', 'tenue', donde), el('p', '', `Material: ${materialesDe(casa, m).join(', ')}`)];
    const piezas = el('details', '', el('summary', '', `Piezas (${m.piezas.length})`), el('table', '', el('tbody', '', ...m.piezas.map((p) => el('tr', '', el('td', '', p.name.startsWith(m.nombre) ? p.name.slice(m.nombre.length).trim() || p.name : p.name), el('td', '', medidas(isRotated(p) ? partBounds(p).size : p.size)))))));
    const ir = (texto: string, f: () => void) => { const b = el('button', '', texto); b.onclick = f; return b; };
    const acciones = el('div', 'acciones');
    acciones.append(ir('Ver en 3D', () => { cambiar('d3'); encuadre(); }), ir('Abrir y desarmar', () => { const g = m.nombre; cambiar('d3'); mirar.show(true, g); $('mirar').querySelector('select')?.focus({ preventScroll: true }); }));
    if (rutaPropia) acciones.append(ir('Editar', () => void editar(m.nombre)));
    if (h) acciones.append(ir('Ver en plano', () => { ponerSala(h.sala.id, false); hoja = 0; cambiar('planos'); requestAnimationFrame(() => lienzo.enfocar(m.nombre, tapado('plano'))); }));
    $('ficha').replaceChildren(el('div', 'cabeza', el('h2', '', m.corto), cerrar), ...datos, acciones, piezas);
  }

  // --- navegación ---
  function cambiar(p: Pestana) {
    pestana = p;
    for (const s of ['d3', 'planos', 'muebles']) $(s).hidden = s !== p;
    document.querySelectorAll<HTMLElement>('nav button').forEach((b) => { if (b.dataset.tab === p) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    $('capasBtn').hidden = $('mirarBtn').hidden = p !== 'd3'; $('comentariosBtn').hidden = p !== 'd3' || !comentarios; editarBtn.hidden = p !== 'd3' || !rutaPropia; abrirCapas(false);
    (document.querySelector('.barra') as HTMLElement).hidden = !casa.plan && p !== 'd3';
    if (p === 'd3') pintar3d(); else if (p === 'planos') pintarPlano(); else pintarMuebles();
  }
  function ponerSala(id: string, mover = true) {
    if (id === sala) return;
    sala = id; hoja = 0;
    $<HTMLSelectElement>('sala').value = id;
    if (!mover) return;
    if (visor.getLook().only !== null) mirar.solo(null, false);
    if (elegido && casa.muebles.find((m) => m.nombre === elegido)?.hab !== id) elegir(null);
    if (pestana === 'd3') { pintar3d(); encuadre(); } else if (pestana === 'planos') pintarPlano(); else pintarMuebles();
  }
  document.querySelectorAll<HTMLElement>('nav button').forEach((b) => { b.onclick = () => { elegir(null); cambiar(b.dataset.tab as Pestana); }; });
  let salasPintadas = '';
  function pintarSalas() {
    $('salaCaja').hidden = !casa.plan;
    const lista = JSON.stringify(casa.habitaciones.map((h) => nombreHab(h)));
    if (lista === salasPintadas) return;
    salasPintadas = lista;
    $('sala').replaceChildren(new Option('Toda la casa', ''), ...casa.habitaciones.map((h) => new Option(nombreHab(h), h.sala.id)));
    $<HTMLSelectElement>('sala').value = sala;
  }
  pintarSalas();
  $('sala').onchange = () => ponerSala($<HTMLSelectElement>('sala').value);
  cambiar('d3');
  requestAnimationFrame(() => encuadre());

  // --- en vivo ---
  /** Señala por un momento lo que cambió, sin mover la cámara ni el plano. */
  function destacar(c: Cambios) {
    const quieto = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const vistas = (l: Part[]) => l.filter((p) => !ocultas.has(p.layer!));
    if (pestana === 'd3') {
      const items = ([['new', c.nuevas], ['edit', c.cambiadas], ['del', c.quitadas]] as const).flatMap(([kind, l]): FlashItem[] => {
        const v = vistas(l);
        if (v.length <= 24) return v.map((p) => ({ ...partBounds(p), ids: [p.id], kind }));
        // muchas cajas superpuestas no dejan ver nada: una por mueble
        const grupos = new Map<string, Part[]>();
        for (const p of v) grupos.set(p.group!, [...(grupos.get(p.group!) ?? []), p]);
        return [...grupos.values()].slice(0, 60).map((g) => ({ ...boundsOf(g), ids: g.map((p) => p.id), kind }));
      });
      visor.flash(items, DESTACADO, quieto);
      return;
    }
    const muebles = new Set([...c.nuevas, ...c.cambiadas].map((p) => p.group!));
    if (pestana === 'planos') { lienzo.destacar(muebles, DESTACADO); return; }
    const l = Array.from($('muebles').querySelectorAll<HTMLElement>('[data-mueble]')).filter((b) => muebles.has(b.dataset.mueble!));
    l.forEach((b) => b.classList.add('cambiado'));
    setTimeout(() => l.forEach((b) => b.classList.remove('cambiado')), DESTACADO);
  }
  /** Vuelve a pintar una zona sin perder su desplazamiento, sus desplegables ni el foco del teclado. */
  function conservando(zonas: string[], f: () => void) {
    const antes = zonas.map((z) => [$(z), $(z).scrollTop, $(z).scrollLeft] as const), foco = document.activeElement as HTMLElement | null;
    const caja = foco && zonas.map((z) => $(z)).find((z) => z !== foco && z.contains(foco)), texto = foco?.textContent, abierto = !!$('ficha').querySelector('details[open]');
    f();
    if (abierto) $('ficha').querySelector('details')?.setAttribute('open', '');
    for (const [z, y, x] of antes) { z.scrollTop = y; z.scrollLeft = x; }
    if (caja && !foco.isConnected) {
      const l = Array.from(caja.querySelectorAll<HTMLElement>('button, summary'));
      (l.find((b) => (foco.dataset.mueble ? b.dataset.mueble === foco.dataset.mueble : b.textContent === texto)) ?? (foco.tagName === 'SUMMARY' ? l.find((b) => b.tagName === 'SUMMARY') : null))?.focus({ preventScroll: true });
    }
  }
  /** `ajeno`: no lo cambió esta página, así que se señala y se avisa. */
  function aplicar(nuevo: Publico, agente: boolean, ajeno = true) {
    const c = comparar(pub, nuevo), vacio = !pub.piezas.length && !casa.plan, antes = casa.muebles.find((m) => m.nombre === elegido), nombreHoja = hojas()[hoja]?.nombre;
    pub = nuevo;
    if (hayCambios(c)) {
      casa = leerCasa(pub); notas = notasUbicadas(casa); proyecto = comoProyecto(pub); rotulos = rotulosNotas(casa, notas);
      if (sala && !hab()) sala = '';
      // la selección sigue al mueble aunque le cambien el nombre; si ya no existe, se suelta
      if (antes && !casa.muebles.some((m) => m.nombre === elegido)) {
        const ids = new Set(antes.piezas.map((p) => p.id));
        elegido = casa.muebles.find((m) => m.piezas.some((p) => ids.has(p.id)))?.nombre ?? null;
      }
      hoja = Math.max(0, hojas().findIndex((x) => x.nombre === nombreHoja));
      visor.setGrid(!casa.plan);
      conservando(['ficha', 'planos', 'hojas', 'detalle', 'muebles'], () => {
        pintarSalas(); pintarCapas(); pintarFicha();
        (document.querySelector('.barra') as HTMLElement).hidden = !casa.plan && pestana !== 'd3';
        if (pestana === 'd3') pintar3d(); else if (pestana === 'planos') pintarPlano(hojas()[hoja]?.nombre === nombreHoja); else pintarMuebles();
        mirar.refresh();
      });
      comentarios?.refrescar();
      // única excepción a no mover la cámara: el proyecto estaba vacío y nadie la había movido, así que no había nada que mirar
      if (vacio && !tocado) encuadre();
      if (ajeno) destacar(c);
    }
    pintarTitulo();
    const texto = ajeno && resumir(c, agente);
    if (texto) avisar(texto);
  }
  if (new URLSearchParams(location.search).has('editar')) setTimeout(() => void editar().then(() => { if (!tocado) encuadre(); }));
  return (nuevo: Publico, agente: boolean, huella: string) => { ultimo = nuevo; if (!editor?.recibir(agente, huella)) aplicar(nuevo, agente); };
}

/** Dirección para mirar un mueble: desde el centro de su habitación y algo desde arriba. */
function haciaDentro(casa: Casa, m: Mueble): Vec3 {
  const h = casa.habitaciones.find((x) => x.sala.id === m.hab);
  if (!h) return [0.6, 0.5, 1];
  const dx = h.sala.cx - (m.min[0] + m.max[0]) / 2, dz = h.sala.cz - (m.min[2] + m.max[2]) / 2, n = Math.hypot(dx, dz);
  return n < 200 ? [0.3, 1, 0.8] : [dx / n, 0.75, dz / n];
}

/** Rótulos de las notas en el espacio: sobre el muro anotado o en el centro de la habitación; las generales van solo en la lista. */
function rotulosNotas(casa: Casa, notas: NotaUbicada[]): { n: number; pos: Vec3; text: string }[] {
  return notas.flatMap((n) => {
    const text = `${n.n} · ${n.texto}`;
    if (n.caras.length) {
      const f = [...n.caras].sort((a, b) => b.a1 - b.a0 - (a.a1 - a.a0))[0], a = (f.a0 + f.a1) / 2, y = (casa.plan!.panelH ?? 2440) * 0.8;
      return [{ n: n.n, text, pos: (f.axis === 'z' ? [a, y, f.c + f.n * 20] : [f.c + f.n * 20, y, a]) as Vec3 }];
    }
    return n.sala ? [{ n: n.n, text, pos: [n.sala.cx, 1500, n.sala.cz] as Vec3 }] : [];
  });
}

void abrir();
