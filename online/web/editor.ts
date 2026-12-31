import './editor.css';
import { aPublico, type Publico } from '../publico';
import { checkDesign, type DesignCheck } from '../../src/core/designCheck';
import { CONFIRM, hingeFor, hingeLibrary, slideFor, slideLibrary } from '../../src/core/fittings';
import { groupOf } from '../../src/core/furniture';
import { duplicateFurniture, hasManualEdits, renameFurniture } from '../../src/core/furnitureEdit';
import { parseMcad } from '../../src/core/mcad';
import { boundsOf } from '../../src/core/solids';
import type { CabinetSpec, Part, Project, Vec3 } from '../../src/core/types';
import { cleanMm } from '../../src/core/units';
import type { Viewer } from '../../src/web/viewer';
import { boton, campo, el } from './dom';
import { Edicion, type Guardado, type Leido, type Respuesta } from './edicion';
import { operar, regenerar, validarMueble } from './operaciones';

export interface Anfitrion {
  visor: Viewer; caja: HTMLElement; estado: HTMLButtonElement;
  /** Dirección de la edición de este proyecto, y ficha de la sesión para escribir. */
  ruta: string; ficha: (renovar?: boolean) => Promise<string>;
  /** Lo que se ve, y lo último que mandó el servidor (de ahí salen las notas y las texturas). */
  pub: () => Publico; guardado: () => Publico;
  /** Muestra otra versión. `ajeno`: la cambió otro, así que se señala; `agente`: fue un agente del dueño. */
  mostrar: (p: Publico, o: { ajeno: boolean; agente: boolean }) => void;
  elegido: () => string | null; elegir: (mueble: string | null) => void; titulo: (mueble: string) => string;
  /** Vuelve a pintar la selección. */
  repintar: () => void;
  avisar: (texto: string) => void; info: (texto: string | null) => void;
  /** Se abrió o se cerró el panel. */
  alCambiar: (abierto: boolean) => void;
  /** Lo guardado ya está en pantalla: la consulta en vivo no tiene que traerlo. */
  tengo: (huella: string) => void;
  /** Esquina de la habitación que se mira, para poner ahí lo nuevo. */
  sala: () => { x0: number; z0: number } | null;
  encuadrar: () => void;
}
export type Editor = Awaited<ReturnType<typeof crearEditor>>;

const ROTULO: Record<Guardado, string> = { guardado: 'Guardado', pendiente: 'Guardando…', guardando: 'Guardando…', desconectado: 'Sin guardar · Reintentar', conflicto: 'Sin guardar · Resolver', rechazado: 'Sin guardar · Revisar', sesion: 'Sin guardar · Entrar', fin: 'Sin guardar' };
const MAX = 100_000;
type Opcion = [valor: string, texto: string];
/** Ninguna repisa, o una opción sin marcar, es lo mismo que no decir nada. */
const nulo = (v: unknown) => v === undefined || v === 0 || v === false;

export async function crearEditor(o: Anfitrion) {
  // --- servidor ---
  async function leer(): Promise<Leido> {
    const r = await fetch(o.ruta, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 401 ? 'Tu sesión se cerró. Entra otra vez desde el panel.' : 'No se pudo abrir la edición. Inténtalo de nuevo.');
    return { proyecto: parseMcad(await r.text()), revision: Number(r.headers.get('x-revision')), huella: r.headers.get('x-huella') ?? '' };
  }
  async function guardar(d: object, ultimo: boolean): Promise<Respuesta> {
    const body = JSON.stringify(d), mandar = async (renovar = false) => fetch(o.ruta, { method: 'POST', headers: { 'x-csrf': await o.ficha(renovar) }, body, cache: 'no-store', keepalive: ultimo && body.length < 60_000 });
    let r = await mandar();
    if (r.status === 403 || r.status === 401) r = await mandar(true); // entró otra vez en otra pestaña: la ficha es nueva
    const j = await r.json().catch(() => null);
    return { estado: r.status, revision: j?.revision, huella: j?.huella, error: j?.error };
  }

  let inicial: Leido;
  try { inicial = await leer(); } catch (e) { throw e instanceof TypeError ? new Error('No hay conexión. Inténtalo de nuevo.') : e; }
  let porAgente = false, desfasado = false, abierto = false, pieza: string | null = null;
  const ed = new Edicion(inicial, { leer, guardar }, {
    alCambiar: (ajeno) => {
      if (pieza && !ed.proyecto.parts.some((p) => p.id === pieza)) pieza = null;
      mostrarLocal(ajeno);
      pintar();
    },
    alEstado: () => { pintarEstado(); pintarAvisos(); },
    alGuardar: (h) => o.tengo(h),
  });
  /** Lo que se está editando, con la misma forma que manda el servidor: el visor no distingue. */
  function mostrarLocal(ajeno: boolean) {
    const { catalogo, notas } = o.guardado(), texturas = catalogo.flatMap((c) => (c.archivo ? [{ archivo: c.archivo, hash: c.archivo }] : []));
    o.mostrar(aPublico(ed.proyecto, { catalogo, notas, texturas, actualizado: new Date() }), { ajeno, agente: ajeno && porAgente });
  }

  // --- estado del guardado ---
  function pintarEstado() {
    const b = o.estado, e = ed.estado, actua = ['desconectado', 'conflicto', 'rechazado', 'sesion'].includes(e);
    b.hidden = !abierto && e === 'guardado';
    if (b.textContent !== ROTULO[e]) b.textContent = ROTULO[e];
    b.className = actua || e === 'fin' ? 'mal' : e; b.disabled = !actua;
  }
  const entrar = () => { window.open('/', '_blank', 'noopener'); };
  o.estado.onclick = () => { if (ed.estado === 'desconectado') void ed.guardar(); else { mostrar(true); if (ed.estado === 'sesion') entrar(); } };
  const reintentar = () => { if (ed.pendiente && (ed.estado === 'desconectado' || ed.estado === 'sesion')) void ed.guardar(); };
  window.addEventListener('online', reintentar);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { if (ed.pendiente) void ed.guardar(true); } else if (ed.estado === 'sesion') reintentar(); });
  window.addEventListener('beforeunload', (e) => { if (!ed.pendiente) return; void ed.guardar(true); e.preventDefault(); });

  const avisos = el('div', 'avisos'); avisos.setAttribute('role', 'alert');
  let avisado = '';
  function pintarAvisos() {
    if (avisado === ed.estado + ed.detalle) return; // rehacerlo volvería a leerlo en voz alta
    avisado = ed.estado + ed.detalle;
    const caja = (texto: string, ...b: HTMLElement[]) => el('div', 'aviso', el('p', '', texto), el('div', 'fila', ...b));
    const resolver = (c: 'mio' | 'otro', texto: string) => { ed.resolver(c); o.avisar(texto); };
    avisos.replaceChildren(...(
      ed.estado === 'conflicto' ? [caja(`Mientras editabas, cambió desde otro lado (tu agente, tu PC u otra ventana): ${ed.detalle}. No se ha perdido nada: elige qué queda ahí. Lo demás se conserva de los dos.`,
        boton('Conservar lo mío', () => resolver('mio', 'Quedó lo tuyo. La otra versión está en el historial.')), boton('Usar lo del otro lado', () => resolver('otro', 'Quedó lo del otro lado en lo que chocó.')))]
      : ed.estado === 'rechazado' ? [caja(`No se pudo guardar: ${ed.detalle} Corrígelo y se guardará solo.`, boton('Volver a lo último guardado', () => { ed.descartar(); o.avisar('Volviste a lo último guardado.'); }))]
      : ed.estado === 'sesion' ? [caja('Tu sesión se cerró. Entra en otra pestaña y vuelve aquí: tus cambios siguen en esta página y se guardarán.', boton('Entrar', entrar), boton('Reintentar', () => void ed.guardar()))]
      : ed.estado === 'fin' ? [caja(`${ed.detalle} Tus últimos cambios no se guardaron.`)] : []));
  }

  // --- panel ---
  const cuerpo = el('div', 'cuerpo'), mal = el('p', 'error'); mal.setAttribute('role', 'alert');
  const des = boton('↶ Deshacer', () => probar(() => { const t = ed.deshacer(); if (t) o.avisar(`Se deshizo: ${t}`); })), reh = boton('↷ Rehacer', () => probar(() => { const t = ed.rehacer(); if (t) o.avisar(`Se rehízo: ${t}`); }));
  const cerrarBtn = boton('×', () => mostrar(false)); cerrarBtn.setAttribute('aria-label', 'Cerrar la edición');
  o.caja.replaceChildren(el('div', 'cab', el('h2', '', 'Editar'), des, reh, cerrarBtn), avisos, mal, cuerpo);
  /** Formulario abierto: no se rehace con cada cambio, para no borrar lo que se está escribiendo. */
  let forma: { nodo: HTMLElement; mueble?: string } | null = null;

  function probar(f: () => void) { mal.textContent = ''; try { f(); } catch (e) { mal.textContent = (e as Error).message; mal.scrollIntoView({ block: 'nearest' }); o.repintar(); pintar(true); } }
  const cambio = <T>(texto: string, f: (p: Project) => T): T => ed.hacer(texto, f);

  /** El visor recorta los nombres muy largos: el mueble se busca por sus piezas. */
  function grupo(): string | null {
    const g = o.elegido();
    if (g === null) return null;
    const id = o.pub().piezas.find((p) => p.group === g)?.id, p = ed.proyecto.parts.find((x) => x.id === id);
    return p ? groupOf(p) : null;
  }
  const elegirMueble = (g: string | null) => { pieza = null; forma = null; o.elegir(g); pintar(); };
  const piezasDe = (g: string) => ed.proyecto.parts.filter((p) => groupOf(p) === g);
  const corto = (p: Part) => { const g = groupOf(p); return (p.name.startsWith(`${g} `) && p.name.slice(g.length).trim()) || p.name; };
  const conMueble = (p: Part, nombre: string) => (p.name.startsWith(`${groupOf(p)} `) ? `${groupOf(p)} ${nombre}` : nombre);

  // --- campos ---
  const valorNum = (i: HTMLInputElement, texto: string, min: number, max = MAX): number => {
    const n = Number(i.value.replace(',', '.'));
    if (!i.value.trim() || !Number.isFinite(n) || n < min || n > max) throw new Error(`«${texto}» debe ser un número entre ${min.toLocaleString('es')} y ${max.toLocaleString('es')}.`);
    return cleanMm(n);
  };
  const entrada = (nombre: string, valor: string, tipo: 'number' | 'text' = 'text') => { const i = el('input'); i.name = nombre; i.type = tipo; if (tipo === 'number') { i.step = 'any'; i.inputMode = 'decimal'; } i.autocomplete = 'off'; i.defaultValue = valor; return i; };
  const lista = (nombre: string, ops: Opcion[], valor: string) => { const s = el('select', '', ...ops.map(([v, t]) => new Option(t, v))); s.name = nombre; s.value = valor; return s; };
  /** Campo que se aplica al salir de él o con Entrar. Si el valor no sirve, vuelve al anterior. */
  const directo = <E extends HTMLInputElement | HTMLSelectElement>(e: E, f: (e: E) => void) => { e.onchange = () => probar(() => f(e)); return e; };
  const numero = (nombre: string, texto: string, valor: number, min: number, f: (n: number) => void) => campo(texto, directo(entrada(nombre, String(cleanMm(valor)), 'number'), (i) => f(valorNum(i, texto, min))));
  const tablas = (p = ed.proyecto): Opcion[] => p.materials.filter((m) => !m.purchased && m.thickness >= 9).map((m) => [m.id, m.name]);
  const materiales = (p = ed.proyecto): Opcion[] => p.materials.map((m) => [m.id, m.name]);
  const trio = (...c: HTMLElement[]) => el('div', 'trio', ...c);
  const conClave = <E extends HTMLElement>(e: E, k: string) => { e.dataset.k = k; return e; };

  // --- vistas ---
  /** `limpio`: descarta lo que se estaba escribiendo, porque no sirvió. */
  function pintar(limpio = false) {
    des.disabled = !ed.puedeDeshacer; des.title = ed.puedeDeshacer ? `Deshacer: ${ed.puedeDeshacer}` : '';
    reh.disabled = !ed.puedeRehacer; reh.title = ed.puedeRehacer ? `Rehacer: ${ed.puedeRehacer}` : '';
    pintarEstado();
    if (!abierto) return;
    pintarAvisos();
    const g = grupo();
    o.visor.movable = g !== null;
    if (forma && (forma.mueble === undefined || piezasDe(forma.mueble).length)) { if (forma.nodo.parentElement !== cuerpo) cuerpo.replaceChildren(forma.nodo); return; }
    forma = null;
    // al rehacer la ficha se conserva el foco, y lo que se estaba escribiendo sin aplicar
    const foco = document.activeElement as HTMLInputElement | null, nombre = foco && cuerpo.contains(foco) ? foco.name || foco.dataset.k || '' : '';
    const escrito = !limpio && nombre && foco!.tagName === 'INPUT' && foco!.value !== foco!.defaultValue ? foco!.value : null;
    const abiertas = Array.from(cuerpo.querySelectorAll<HTMLDetailsElement>('details[open]')).map((d) => d.dataset.k), alto = o.caja.scrollTop;
    const p = pieza ? ed.proyecto.parts.find((x) => x.id === pieza) : undefined;
    cuerpo.replaceChildren(...(p ? vistaPieza(p) : g !== null ? vistaMueble(g) : vistaInicio()));
    cuerpo.querySelectorAll<HTMLDetailsElement>('details').forEach((d) => { if (abiertas.includes(d.dataset.k)) d.open = true; });
    o.caja.scrollTop = alto;
    if (nombre) {
      const n = Array.from(cuerpo.querySelectorAll<HTMLInputElement>('input, select, button')).find((x) => (x.name || x.dataset.k) === nombre);
      if (n && escrito !== null) n.value = escrito;
      n?.focus({ preventScroll: true });
    }
  }

  function vistaInicio(): HTMLElement[] {
    const p = ed.proyecto, grupos = [...new Set(p.parts.map(groupOf))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
    const out: HTMLElement[] = [el('p', 'tenue', grupos.length ? 'Toca un mueble en el 3D o elígelo aquí. Con el mueble elegido, arrástralo para moverlo; desde cualquier otra parte, arrastrar gira la vista.' : 'El proyecto está vacío. Agrega el primer mueble.'),
      el('div', 'fila', conClave(boton('Agregar mueble', () => formaMueble(null), 'primario'), 'agregarMueble'), conClave(boton('Agregar pieza suelta', () => formaPieza(null)), 'agregarSuelta'))];
    if (grupos.length) out.push(campo('Elegir mueble', directo(lista('mueble', [['', 'Ninguno'], ...grupos.map((g): Opcion => [g, g])], ''), (s) => elegirMueble(s.value ? o.pub().piezas.find((q) => q.id === piezasDe(s.value)[0]?.id)?.group ?? null : null))));
    const nombre = campo('Nombre del proyecto', directo(entrada('proyecto', p.name), (i) => { const v = i.value.trim(); if (!v || v.length > 120) throw new Error('El nombre debe tener entre 1 y 120 caracteres.'); cambio('nombre del proyecto', (q) => { q.name = v; }); }));
    const proyecto = conClave(el('details', '', el('summary', '', p.plan?.walls?.length ? 'Proyecto' : 'Proyecto y espacio'), nombre), 'proyecto');
    if (!p.plan?.walls?.length) {
      const r = p.room, lado = (k: 'width' | 'depth' | 'height', texto: string) => numero(`espacio-${k}`, texto, r![k], 100, (n) => cambio('medidas del espacio', (q) => { q.room = { ...q.room!, [k]: n }; }));
      proyecto.append(...(r ? [el('h3', '', 'Espacio (mm)'), trio(lado('width', 'Ancho'), lado('depth', 'Fondo'), lado('height', 'Alto')), conClave(boton('Quitar el espacio', () => probar(() => cambio('quitar el espacio', (q) => { delete q.room; }))), 'espacio')]
        : [el('p', 'tenue', 'Sin espacio definido. Con él, la revisión avisa si un mueble no cabe.'), conClave(boton('Definir el espacio', () => probar(() => { cambio('definir el espacio', (q) => { q.room = { width: 3000, depth: 3000, height: 2400 }; }); })), 'espacio')]));
    }
    out.push(proyecto);
    return out;
  }

  const volver = (texto: string, f: () => void) => conClave(boton(`‹ ${texto}`, f, 'volver'), 'volver');
  function vistaMueble(g: string): HTMLElement[] {
    const piezas = piezasDe(g), b = boundsOf(piezas), spec = ed.proyecto.cabinets?.[g];
    const eje = (i: 0 | 1 | 2, texto: string) => numero(`pos${i}`, texto, b.min[i], -MAX, (n) => cambio(`mover «${g}»`, (p) => operar(p, 'move_furniture', { group: g, [['x', 'y', 'z'][i]]: n })));
    return [
      volver('Todos los muebles', () => elegirMueble(null)),
      // la selección sigue sola al mueble renombrado, por sus piezas
      campo('Nombre del mueble', directo(entrada('nombre', g), (i) => { if (i.value.trim().length > 100) throw new Error('El nombre puede tener hasta 100 caracteres.'); cambio(`renombrar «${g}»`, (p) => renameFurniture(p, g, i.value)); })),
      el('p', 'tenue', `${b.size.map((v) => cleanMm(v).toLocaleString('es')).join(' × ')} mm (ancho × alto × fondo)`),
      el('h3', '', 'Posición (mm)'), trio(eje(0, 'A la derecha'), eje(1, 'Sobre el piso'), eje(2, 'Hacia el frente')),
      el('div', 'fila', ...(spec ? [conClave(boton('Cambiar medidas', () => formaMueble(g), 'primario'), 'medidas')] : []),
        conClave(boton('Duplicar', () => probar(() => { const n = cambio(`duplicar «${g}»`, (p) => duplicateFurniture(p, g)); elegirMueble(n); o.avisar(`Se creó «${n}», al lado del original.`); })), 'duplicar'),
        conClave(boton('Eliminar', () => probar(() => { cambio(`eliminar «${g}»`, (p) => operar(p, 'remove_furniture', { group: g })); elegirMueble(null); o.avisar(`Se eliminó «${g}». Puedes deshacerlo.`); }), 'peligro'), 'eliminar')),
      ...(spec ? [] : [el('p', 'tenue', 'Este mueble no se hizo con el generador: sus medidas se cambian pieza por pieza.')]),
      conClave(el('details', '', el('summary', '', `Piezas (${piezas.length})`), el('ul', '', ...piezas.map((p) => el('li', '', conClave(boton(corto(p), () => { pieza = p.id; o.repintar(); pintar(); }), p.id)))), conClave(boton('Agregar pieza', () => formaPieza(g)), 'agregar')), 'piezas'),
    ];
  }

  function vistaPieza(p: Part): HTMLElement[] {
    const g = groupOf(p), poner = (campos: object, que: string) => cambio(`${que} de «${corto(p)}»`, (q) => operar(q, 'update_part', { id: p.id, ...campos }));
    const eje = (campoDe: 'size' | 'position', i: number, texto: string) => numero(`${campoDe}${i}`, texto, p[campoDe][i], campoDe === 'size' ? 0.1 : -MAX, (n) => poner({ [campoDe]: p[campoDe].map((v, k) => (k === i ? n : v)) }, campoDe === 'size' ? 'medidas' : 'posición'));
    return [
      volver(o.titulo(o.elegido() ?? g), () => { pieza = null; o.repintar(); pintar(); }),
      campo('Nombre de la pieza', directo(entrada('pieza', corto(p)), (i) => { const v = i.value.trim(); if (!v || v.length > 80) throw new Error('El nombre de la pieza debe tener entre 1 y 80 caracteres.'); poner({ name: conMueble(p, v), group: g }, 'nombre'); })),
      el('h3', '', 'Medidas (mm)'), trio(eje('size', 0, 'Ancho'), eje('size', 1, 'Alto'), eje('size', 2, 'Fondo')),
      el('h3', '', 'Posición (mm)'), trio(eje('position', 0, 'A la derecha'), eje('position', 1, 'Sobre el piso'), eje('position', 2, 'Hacia el frente')),
      campo('Material', directo(lista('material', materiales(), p.material), (s) => poner({ material: s.value }, 'material'))),
      el('p', 'tenue', 'El material no cambia el espesor dibujado: si es otro, ajusta también la medida.'),
      el('div', 'fila', conClave(boton('Quitar pieza', () => probar(() => { const n = corto(p), ultima = piezasDe(g).length === 1; cambio(`quitar «${n}»`, (q) => { operar(q, 'remove_part', { id: p.id }); if (ultima && q.cabinets) delete q.cabinets[g]; }); if (ultima) elegirMueble(null); o.avisar(`Se quitó «${n}». Puedes deshacerlo.`); }), 'peligro'), 'quitar')),
    ];
  }

  // --- formularios ---
  function abrirForma(titulo: string, mueble: string | undefined, enviarTexto: string, campos: HTMLElement[], enviar: () => void) {
    const error = el('p', 'error'); error.setAttribute('role', 'alert');
    const f = el('form', '', el('h3', '', titulo), ...campos, error, el('div', 'fila pie', boton('Cancelar', () => { forma = null; pintar(); }), el('button', 'primario', enviarTexto)));
    f.noValidate = true;
    f.onsubmit = (e) => { e.preventDefault(); error.textContent = ''; try { enviar(); } catch (x) { error.textContent = (x as Error).message; error.scrollIntoView({ block: 'nearest' }); } };
    mal.textContent = '';
    forma = { nodo: f, mueble };
    cuerpo.replaceChildren(f); o.caja.scrollTop = 0;
    f.querySelector<HTMLElement>('input, select')?.focus({ preventScroll: true });
  }
  const nombreLibre = (base: string) => { const usados = new Set(ed.proyecto.parts.map(groupOf)); let n = `${base} 1`; for (let i = 2; usados.has(n); i++) n = `${base} ${i}`; return n; };
  /** Dónde poner lo nuevo: en la habitación que se mira o a la derecha de lo que hay, sin salirse del espacio si cabe. */
  function lugar(ancho: number): Vec3 {
    const p = ed.proyecto, s = o.sala();
    if (s) return [cleanMm(s.x0), 0, cleanMm(s.z0)];
    if (!p.parts.length) return [0, 0, 0];
    const b = boundsOf(p.parts), x = cleanMm(b.max[0]);
    return [p.room && x + ancho > p.room.width ? Math.max(0, cleanMm(p.room.width - ancho)) : x, 0, Math.max(0, cleanMm(b.min[2]))];
  }

  function formaPieza(g: string | null) {
    const nombre = entrada('nuevoNombre', ''), material = lista('material', materiales(), tablas()[0]?.[0] ?? materiales()[0]?.[0] ?? '');
    nombre.placeholder = 'Por ejemplo: repisa extra'; nombre.maxLength = 80;
    const m = (['Ancho', 'Alto', 'Fondo'] as const).map((t, i) => [t, entrada(`m${i}`, ['600', '18', '300'][i], 'number')] as const);
    abrirForma(g !== null ? `Agregar pieza a «${o.titulo(g)}»` : 'Agregar pieza suelta', g ?? undefined, 'Agregar', [campo('Nombre', nombre), trio(...m.map(([t, i]) => campo(`${t} (mm)`, i))), campo('Material', material), el('p', 'tenue', g !== null ? 'Se pone encima del mueble; después la mueves arrastrándola o con sus números.' : 'Después la mueves arrastrándola o con sus números.')], () => {
      const n = nombre.value.trim(), size = m.map(([t, i]) => valorNum(i, t, 0.1));
      if (!n) throw new Error('Escribe un nombre para la pieza.');
      if (g === null && ed.proyecto.parts.some((q) => groupOf(q) === n)) throw new Error(`Ya hay un mueble llamado «${n}». Elige otro nombre.`);
      const b = g !== null ? boundsOf(piezasDe(g)) : null, position = b ? [b.min[0], b.max[1], b.min[2]] : lugar(size[0]), vacia = !ed.proyecto.parts.length;
      const x = cambio(`agregar «${n}»`, (p) => operar<Part>(p, 'add_part', { name: g !== null ? `${g} ${n}` : n, group: g ?? n, size, position: position.map(cleanMm), material: material.value }));
      forma = null; o.elegir(o.pub().piezas.find((q) => q.id === x.id)?.group ?? null); pieza = g !== null ? x.id : null; o.repintar(); pintar();
      if (vacia) o.encuadrar();
    });
  }

  /** Agregar con el generador (g = null) o cambiar las medidas de uno. */
  function formaMueble(g: string | null) {
    const p = ed.proyecto, s: Partial<CabinetSpec> = g !== null ? p.cabinets![g] : { width: 800, height: 720, depth: 560, material: tablas()[0]?.[0], shelves: 1, backMaterial: p.materials.find((m) => !m.purchased && m.thickness <= 6)?.id };
    const b0 = s.base, c0 = s.clearance ?? {}, n = (k: string, v: number | undefined, ph = '') => { const i = entrada(k, v === undefined ? '' : String(v), 'number'); i.placeholder = ph; return i; };
    const nombre = entrada('nuevoNombre', nombreLibre('Mueble')), tipo = lista('tipo', [['box', 'Recto'], ['corner', 'Esquinero en L']], s.kind ?? 'box');
    const ancho = n('ancho', s.width), alto = n('alto', s.height), fondo = n('fondo', s.depth), brazo = n('brazo', s.wingB ?? (s.kind === 'corner' ? s.width : 900));
    const mat = lista('mat', tablas(), s.material ?? tablas()[0]?.[0] ?? ''), atras = lista('atras', [['', 'Sin fondo'], ...p.materials.filter((m) => !m.purchased).map((m): Opcion => [m.id, m.name])], s.backMaterial ?? '');
    const conCaj = (s.drawers ?? 0) > 0, repisas = n('repisas', s.shelves ?? 0), frente = lista('frente', [['', 'Abierto'], ['puertas', 'Puertas'], ['cajones', 'Cajones']], conCaj ? 'cajones' : s.doorMaterial ? 'puertas' : '');
    const cuantos = n('cuantos', conCaj ? s.drawers : s.doors || undefined), matFrente = lista('matFrente', tablas(), s.doorMaterial ?? (conCaj ? s.material : undefined) ?? p.materials.find((m) => /puerta|frente/i.test(m.name))?.id ?? s.material ?? tablas()[0]?.[0] ?? '');
    const alturas = entrada('alturas', (s.shelfAt ?? []).join(', ')), barras = entrada('barras', (s.rods ?? []).join(', '));
    const marca = (k: string, v: boolean) => { const i = el('input'); i.type = 'checkbox'; i.name = k; i.checked = v; return i; }, haciaAtras = marca('haciaAtras', !!s.faceBack), embutido = marca('embutido', !!s.rebateBack);
    const base = lista('base', [['', 'Sin base'], ['zocalo', 'Zócalo'], ['patas', 'Patas']], b0?.kind ?? ''), altoBase = n('altoBase', b0?.height, '100'), retiro = n('retiro', b0?.setback, '50');
    const hol = ([['left', 'Izquierda'], ['right', 'Derecha'], ['top', 'Arriba'], ['back', 'Atrás']] as const).map(([k, t]) => [k, t, n(`hol-${k}`, c0[k], '0')] as const);
    const herraje = (k: 'slide' | 'hinge') => { const l = k === 'slide' ? slideLibrary(p) : hingeLibrary(p), del = p.fittings?.[k], x = del ? l.find((m) => m.id === del)?.name ?? del : 'sin elegir'; return lista(k, [['*', `La del proyecto (${x})`], ['', 'Medidas de siempre'], ...l.map((m): Opcion => [m.id, m.name])], s[k] ?? '*'); };
    const corredera = herraje('slide'), bisagra = herraje('hinge'), notaHerraje = el('p', 'tenue', CONFIRM);

    const cCuantos = campo('Cantidad', cuantos), cMatFrente = campo('Material del frente', matFrente), cBrazo = campo('Largo del otro brazo (mm)', brazo), cCorredera = campo('Corredera', corredera), cBisagra = campo('Bisagra', bisagra), cBase = trio(campo('Alto de la base', altoBase), campo('Retiro del frente', retiro));
    const soloRecto = el('div', 'grupo', campo('Alturas fijas de repisas (mm desde la base, separadas por coma)', alturas), campo('Barras de colgar (altura en mm, separadas por coma)', barras), el('label', 'marcar', haciaAtras, 'El frente mira hacia el muro contrario'), el('label', 'marcar', embutido, 'Fondo embutido en un rebaje'));
    const ajustar = () => {
      const r = tipo.value === 'box';
      frente.options[2].disabled = !r;
      if (!r && frente.value === 'cajones') frente.value = 'puertas';
      const cajones = frente.value === 'cajones';
      cBrazo.hidden = r; soloRecto.hidden = !r;
      cCuantos.hidden = cMatFrente.hidden = !frente.value;
      cCuantos.querySelector('label')!.textContent = cajones ? 'Cantidad de cajones' : 'Cantidad de puertas'; cuantos.placeholder = cajones ? '3' : 'automática';
      cCorredera.hidden = !cajones; cBisagra.hidden = frente.value !== 'puertas'; cBase.hidden = !base.value;
      const sel = cajones ? corredera : bisagra, spec = { [cajones ? 'slide' : 'hinge']: sel.value === '*' ? undefined : sel.value };
      notaHerraje.hidden = !frente.value || !(cajones ? slideFor(p, spec) : hingeFor(p, spec));
    };
    for (const x of [tipo, frente, base, corredera, bisagra]) x.onchange = ajustar;
    ajustar();

    const numeros = (i: HTMLInputElement, texto: string) => i.value.split(/[;,\s]+/).filter(Boolean).map((v) => { const x = Number(v); if (!Number.isFinite(x) || x < 0 || x > MAX) throw new Error(`«${texto}»: «${v}» no es una altura.`); return x; });
    const entero = (i: HTMLInputElement, texto: string, min: number) => { const v = valorNum(i, texto, min, 50); if (!Number.isInteger(v)) throw new Error(`«${texto}» debe ser un número entero.`); return v; };
    const opcional = (i: HTMLInputElement, texto: string, max: number) => (i.value.trim() ? valorNum(i, texto, 0, max) || undefined : undefined);
    const definidos = <T extends object>(x: T): T | undefined => { const e = Object.entries(x).filter(([, v]) => v !== undefined); return e.length ? Object.fromEntries(e) as T : undefined; };
    function leerForma(): CabinetSpec {
      const r = tipo.value === 'box', f = frente.value, sel = (x: HTMLSelectElement) => (x.value === '*' ? undefined : x.value), cajones = f === 'cajones', puertas = f === 'puertas';
      return definidos({
        ...s, kind: r ? s.kind : 'corner', width: valorNum(ancho, 'Ancho', 50), height: valorNum(alto, 'Alto', 50), depth: valorNum(fondo, 'Fondo', 50), wingB: r ? undefined : valorNum(brazo, 'Largo del otro brazo', 50),
        material: mat.value || undefined, backMaterial: atras.value || undefined, doorMaterial: !f || (cajones && !s.doorMaterial && matFrente.value === mat.value) ? undefined : matFrente.value || undefined, // cajones sin material propio: el del mueble
       
        shelves: entero(repisas, 'Repisas', 0), drawers: cajones ? (cuantos.value.trim() ? entero(cuantos, 'Cantidad de cajones', 1) : 3) : undefined, doors: puertas && cuantos.value.trim() ? entero(cuantos, 'Cantidad de puertas', 0) : undefined,
        shelfAt: r && alturas.value.trim() ? numeros(alturas, 'Alturas fijas de repisas') : undefined, rods: r && barras.value.trim() ? numeros(barras, 'Barras de colgar') : undefined,
        faceBack: (r && haciaAtras.checked) || undefined, rebateBack: (r && embutido.checked && !!atras.value) || undefined,
        base: base.value ? definidos({ ...(b0?.kind === base.value ? b0 : {}), kind: base.value as 'zocalo' | 'patas', height: altoBase.value.trim() ? valorNum(altoBase, 'Alto de la base', 20, 1000) : 100, setback: retiro.value.trim() ? valorNum(retiro, 'Retiro del frente', 0, 500) : undefined }) : undefined,
        clearance: definidos(Object.fromEntries(hol.map(([k, t, i]) => [k, opcional(i, `Holgura: ${t.toLowerCase()}`, k === 'top' ? 1000 : 500)]))),
        slide: cajones ? sel(corredera) : s.slide, hinge: puertas ? sel(bisagra) : s.hinge,
      }) as CabinetSpec;
    }

    const aviso = el('div', 'aviso'); aviso.hidden = true; aviso.setAttribute('role', 'alert');
    const dHol = el('details', '', el('summary', '', 'Holguras a muros y cielo'), el('p', 'tenue', 'Se descuentan de las medidas de arriba, que pasan a ser las del hueco.'), el('div', 'trio dos', ...hol.map(([, t, i]) => campo(`${t} (mm)`, i))));
    const dMas = el('details', '', el('summary', '', 'Más opciones'), soloRecto);
    dHol.open = hol.some(([, , i]) => !!i.value); dMas.open = !!(alturas.value || barras.value || haciaAtras.checked || embutido.checked);
    const campos = [
      ...(g === null ? [campo('Nombre', nombre), campo('Tipo', tipo)] : [el('p', 'tenue', 'El mueble se vuelve a dibujar en el mismo lugar con estas medidas.')]),
      trio(campo('Ancho (mm)', ancho), campo('Alto (mm)', alto), campo('Fondo (mm)', fondo)), cBrazo,
      campo('Material', mat), campo('Repisas', repisas), campo('Frente', frente), cCuantos, cMatFrente, cCorredera, cBisagra, notaHerraje, campo('Tablero del fondo', atras),
      campo('Base', base), cBase, dHol, dMas, aviso,
    ];

    if (g === null) {
      abrirForma('Agregar mueble', undefined, 'Agregar', campos, () => {
        const nom = nombre.value.trim(), spec = leerForma(), vacia = !ed.proyecto.parts.length, [x, y, z] = lugar(spec.width);
        if (!nom || nom.length > 100) throw new Error('Escribe un nombre de hasta 100 caracteres.');
        if (ed.proyecto.parts.some((q) => groupOf(q) === nom)) throw new Error(`Ya hay un mueble llamado «${nom}». Elige otro nombre.`);
        cambio(`agregar «${nom}»`, (q) => { validarMueble(q, spec); operar(q, 'add_cabinet', { ...spec, name: nom, x, y, z }); });
        elegirMueble(nom);
        if (vacia) o.encuadrar();
        o.avisar(`Se agregó «${nom}». Arrástralo para ubicarlo.`);
      });
      return;
    }
    const aplicar = () => {
      const spec = leerForma();
      // solo lo que la persona cambió respecto de lo que se le mostró; lo demás queda como esté ahora
      const parche: Record<string, unknown> = {}, a = spec as unknown as Record<string, unknown>, b = s as Record<string, unknown>;
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k]) !== JSON.stringify(b[k]) && !(nulo(a[k]) && nulo(b[k]))) parche[k] = a[k];
      cambio(`cambiar medidas de «${g}»`, (q) => regenerar(q, g, parche));
      forma = null; pieza = null; o.repintar(); pintar();
      o.avisar(`«${o.titulo(g)}» se volvió a dibujar.`);
    };
    abrirForma(`Medidas de «${o.titulo(g)}»`, g, 'Aplicar medidas', campos, () => {
      leerForma(); // primero, que los valores sirvan
      if (!aviso.hidden || !hasManualEdits(ed.proyecto, g)) return aplicar();
      aviso.replaceChildren(el('p', '', 'Este mueble tiene piezas cambiadas a mano, o se hizo con otra versión del generador. Al aplicar se vuelven a generar todas y esos cambios se pierden. Podrás deshacerlo.'));
      aviso.hidden = false; forma!.nodo.querySelector('button.primario')!.textContent = 'Aplicar y perder esos cambios'; aviso.scrollIntoView({ block: 'nearest' });
    });
  }

  // --- 3D ---
  o.visor.onInfo = (t) => o.info(t);
  o.visor.onDragEnd = (d) => {
    const g = grupo();
    probar(() => {
      if (g === null || !d.some(Boolean)) { o.repintar(); return; }
      const p = pieza ? ed.proyecto.parts.find((x) => x.id === pieza) : undefined;
      if (p) cambio(`mover «${corto(p)}»`, (q) => operar(q, 'update_part', { id: p.id, position: p.position.map((v, i) => cleanMm(v + d[i])) }));
      else { const { min } = boundsOf(piezasDe(g)), [x, y, z] = min.map((v, i) => cleanMm(v + d[i])); cambio(`mover «${g}»`, (q) => operar(q, 'move_furniture', { group: g, x, y, z })); }
    });
  };
  document.addEventListener('keydown', (e) => {
    if (!abierto || !(e.ctrlKey || e.metaKey) || e.altKey || (e.target as Element).matches('input, textarea, select') || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); des.click(); } else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); reh.click(); }
  });

  function mostrar(v: boolean, mueble: string | null = null) {
    if (v && desfasado) { desfasado = false; void ed.llegar('').then(() => pintar()); }
    if (v === abierto) { if (v && mueble !== null) elegirMueble(mueble); return; }
    abierto = v; o.caja.hidden = !v; o.visor.movable = false; forma = null; pieza = null; mal.textContent = '';
    if (!v && ed.pendiente) void ed.guardar();
    o.alCambiar(v);
    if (mueble !== null) o.elegir(mueble);
    pintar();
  }

  return {
    abierto: () => abierto, mostrar,
    pieza: () => (abierto ? pieza : null),
    /** Tocar un mueble lo elige; tocar una pieza del que ya está elegido, la elige a ella. */
    tocar(id: string) {
      const p = o.pub().piezas.find((x) => x.id === id);
      if (!p || forma) return; // con un formulario abierto, un toque no debe borrar lo escrito
      if (p.group === o.elegido()) { pieza = pieza === id ? null : id; o.repintar(); pintar(); } else elegirMueble(p.group!);
    },
    /** La selección cambió desde otra parte de la página. */
    alElegir() { if (pieza && !o.pub().piezas.some((p) => p.id === pieza && p.group === o.elegido())) pieza = null; if (forma?.mueble !== undefined) forma = null; pintar(); },
    /** Llegó otra versión por la consulta en vivo. Verdadero: la muestra el editor, junto con lo que falta guardar. */
    recibir(agente: boolean, huella: string): boolean {
      if (!abierto && !ed.pendiente) { desfasado = true; return false; }
      porAgente = agente;
      void ed.llegar(huella).then(() => mostrarLocal(false)); // las notas y las texturas no pasan por la edición
      return true;
    },
    /** Revisión del diseño de lo que hay en pantalla, guardado o no. */
    revisar: (): DesignCheck | null => (abierto || ed.pendiente ? checkDesign(ed.proyecto) : null),
  };
}
