import type { Nota } from '../publico';
import type { Limites } from '../servidor/limites';

interface Enlace { id: string; etiqueta: string; creado: string; caduca: string | null; caducado: boolean }
interface Proyecto { id: string; nombre: string; notas: Nota[]; faltan: { usadas: string[]; sinCatalogo: string[]; archivos: string[] }; actualizado: string; bytes: number; enlaces: Enlace[] }
interface Sala { id: string; nombre: string; muros: { clave: string; lado: string; largo: number; aberturas: string[] }[] }

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, clase = '', ...hijos: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  e.append(...hijos);
  return e;
}
const boton = (texto: string, f: () => unknown, clase = '') => { const b = el('button', clase, texto); b.type = 'button'; b.onclick = () => void f(); return b; };
const mb = (b: number) => b > 0 && b < 52429 ? 'menos de 0,1 MB' : `${(b / 1048576).toLocaleString('es', { maximumFractionDigits: 1 })} MB`;
const fecha = (s: string) => new Date(s).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });

let csrf = '', limites: Limites, proyectos: Proyecto[] = [];

class Error401 extends Error {}
async function api(metodo: string, ruta: string, body?: BodyInit): Promise<any> {
  let r: Response;
  try { r = await fetch(`/api/${ruta}`, { method: metodo, headers: csrf ? { 'x-csrf': csrf } : {}, body }); } catch { throw new Error('No hay conexión con el servidor. Inténtalo de nuevo.'); }
  const j = await r.json().catch(() => null);
  if (r.status === 401) throw new Error401(j?.error);
  if (!r.ok) throw new Error(j?.error ?? (r.status === 413 ? 'El archivo es demasiado grande.' : 'El servicio no está disponible por ahora.'));
  return j;
}
function decir(texto: string, mal = false) {
  $('mensaje').hidden = !texto; $('mensaje').textContent = texto; $('mensaje').classList.toggle('mal', mal);
}
/** Ejecuta una acción mostrando el progreso y el error donde corresponde. */
async function hacer(progreso: string, f: () => Promise<string | void>) {
  decir(progreso);
  $<HTMLButtonElement>('subir').disabled = true;
  try { const fin = await f(); await cargar(); decir(fin ?? ''); } catch (e) {
    if (e instanceof Error401) { salirDePantalla(); return; }
    await cargar().catch(() => {});
    decir((e as Error).message, true);
  } finally { $<HTMLButtonElement>('subir').disabled = false; }
}

// --- entrada ---
function salirDePantalla() { csrf = ''; $('panel').hidden = true; $('entrada').hidden = false; $('clave').focus(); }
async function iniciar() {
  try {
    const s = await api('GET', 'sesion');
    csrf = s.csrf; limites = s.limites;
    await cargar();
    $('entrada').hidden = true; $('panel').hidden = false;
  } catch (e) {
    salirDePantalla();
    if (!(e instanceof Error401)) $('errorEntrar').textContent = (e as Error).message;
  }
}
$('entrar').onsubmit = async (e) => {
  e.preventDefault();
  $('errorEntrar').textContent = '';
  try {
    await api('POST', 'entrar', JSON.stringify({ clave: $<HTMLInputElement>('clave').value }));
    $<HTMLInputElement>('clave').value = '';
    await iniciar();
  } catch (x) { $('errorEntrar').textContent = (x as Error).message; }
};
$('salir').onclick = async () => { await api('POST', 'salir').catch(() => {}); salirDePantalla(); };

// --- proyectos ---
async function cargar() {
  proyectos = (await api('GET', 'proyectos')).proyectos;
  $('cuenta').textContent = `${proyectos.length} de ${limites.proyectos} proyectos`;
  $('espacio').textContent = `${mb(proyectos.reduce((s, p) => s + p.bytes, 0))} de ${mb(limites.porUsuario)} usados`;
  $('lista').replaceChildren(...proyectos.map(tarjeta));
  if (!proyectos.length) $('lista').append(el('p', 'tenue', 'Sube un archivo .mcad guardado desde MuebleCAD para crear un enlace de solo lectura.'));
}

function tarjeta(p: Proyecto) {
  const c = el('article', 'proyecto', el('div', '', el('h2', '', p.nombre), el('p', 'tenue', `Actualizado ${fecha(p.actualizado)} · ${mb(p.bytes)}`)));
  const faltan = [...p.faltan.sinCatalogo, ...p.faltan.archivos];
  if (faltan.length) c.append(el('div', 'aviso',
    `Faltan texturas: ${faltan.join(', ')}. Elige en la carpeta de texturas de MuebleCAD (Documentos\\MuebleCAD\\texturas) el archivo catalogo.json y las imágenes; si seleccionas todo, se suben solo las que usa este proyecto.`,
    boton('Agregar texturas', () => elegirArchivos('fTexturas', (f) => subirTexturas(p, f)))));
  const enlaces = el('ul', 'lineas', ...p.enlaces.map((e) => el('li', '',
    el('span', '', e.etiqueta || 'Enlace', el('small', '', `Creado ${fecha(e.creado)} · ${e.caducado ? 'caducó' : e.caduca ? 'caduca' : 'no caduca'}${e.caduca ? ` ${fecha(e.caduca)}` : ''}`)),
    boton('Revocar', () => confirmar('Revocar enlace', `«${e.etiqueta || 'Enlace'}» dejará de abrir el proyecto. No se puede deshacer.`, 'Revocar', () => hacer('Revocando…', async () => { await api('DELETE', `enlaces/${e.id}`); return 'Enlace revocado.'; })), 'peligro'))));
  c.append(el('div', '', el('h3', '', 'Enlaces de solo lectura'), enlaces, boton('Crear enlace', () => dialogoEnlace(p), 'primario')));
  const notas = el('ul', 'lineas', ...p.notas.map((n, i) => el('li', '',
    el('span', '', n.texto, el('small', '', [n.hab, n.muro && `muro ${n.muro}`, n.porDefinir && 'acabado por definir'].filter(Boolean).join(' · '))),
    boton('Editar', () => dialogoNota(p, i)))));
  c.append(el('div', '', el('h3', '', 'Notas para quien construye'), notas, boton('Agregar nota', () => dialogoNota(p, -1))));
  c.append(el('div', 'fila',
    boton('Reemplazar archivo', () => elegirArchivos('fProyecto', ([f]) => confirmar('Reemplazar proyecto', `El contenido de «${p.nombre}» se cambiará por el de «${f.name}». Los enlaces, las notas y las texturas se conservan.`, 'Reemplazar', () => hacer('Subiendo…', async () => { await api('PUT', `proyectos/${p.id}`, await comprimir(f)); return 'Proyecto reemplazado.'; })))),
    boton('Borrar proyecto', () => confirmar('Borrar proyecto', `«${p.nombre}» y sus enlaces se borrarán de la versión en línea. El archivo de tu equipo no se toca.`, 'Borrar', () => hacer('Borrando…', async () => { await api('DELETE', `proyectos/${p.id}`); return 'Proyecto borrado.'; })), 'peligro')));
  return c;
}

function elegirArchivos(id: 'fProyecto' | 'fTexturas', f: (archivos: File[]) => unknown) {
  const i = $<HTMLInputElement>(id);
  i.value = '';
  i.onchange = () => { if (i.files?.length) void f(Array.from(i.files)); };
  i.click();
}
async function comprimir(f: File): Promise<Blob> {
  if (f.size > limites.mcad) throw new Error(`El proyecto es demasiado grande: el máximo es ${mb(limites.mcad)}.`);
  const b = await new Response(f.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  if (b.size > limites.cuerpo) throw new Error(`El proyecto es demasiado grande: comprimido ocupa ${mb(b.size)} y el máximo es ${mb(limites.cuerpo)}.`);
  return b;
}
$('subir').onclick = () => elegirArchivos('fProyecto', ([f]) => hacer('Subiendo…', async () => {
  const { proyecto } = await api('POST', 'proyectos', await comprimir(f));
  return `«${proyecto.nombre}» está en línea. Crea un enlace para compartirlo.`;
}));

const subirTexturas = (p: Proyecto, archivos: File[]) => hacer('Subiendo texturas…', async () => {
  let faltan = p.faltan;
  const cat = archivos.find((f) => f.name.toLowerCase() === 'catalogo.json');
  if (faltan.sinCatalogo.length && !cat) throw new Error('Selecciona también catalogo.json: ahí están las medidas de cada textura.');
  if (cat) ({ faltan } = (await api('PUT', `proyectos/${p.id}/catalogo`, cat)).proyecto as Proyecto);
  for (const nombre of [...faltan.archivos]) {
    const f = archivos.find((x) => x.name === nombre);
    if (!f) continue;
    if (f.size > limites.imagen) throw new Error(`«${nombre}» pesa ${mb(f.size)} y el máximo por imagen es ${mb(limites.imagen)}. Guárdala más liviana con el mismo nombre.`);
    ({ faltan } = (await api('PUT', `proyectos/${p.id}/texturas/${encodeURIComponent(nombre)}`, f)).proyecto as Proyecto);
  }
  const quedan = [...faltan.sinCatalogo, ...faltan.archivos];
  if (quedan.length) throw new Error(`Todavía faltan: ${quedan.join(', ')}. No estaban entre los archivos que elegiste.`);
  return 'Texturas agregadas.';
});

// --- diálogos ---
const dialogo = $<HTMLDialogElement>('dialogo');
function abrirDialogo(titulo: string, cuerpo: Node[], acciones: HTMLElement[], enviar?: () => unknown) {
  const f = el('form', '', el('h2', '', titulo), ...cuerpo, el('div', 'acciones', ...acciones));
  f.onsubmit = (e) => { e.preventDefault(); void enviar?.(); };
  dialogo.replaceChildren(f);
  if (!dialogo.open) dialogo.showModal();
}
const cerrar = (texto = 'Cancelar') => boton(texto, () => dialogo.close());
function confirmar(titulo: string, texto: string, accion: string, f: () => unknown) {
  abrirDialogo(titulo, [el('p', '', texto)], [cerrar(), boton(accion, () => { dialogo.close(); void f(); }, accion === 'Reemplazar' ? 'primario' : 'peligro')]);
}
const campo = (texto: string, c: HTMLElement) => { c.id = `c${Math.random().toString(36).slice(2)}`; const l = el('label', '', texto); l.htmlFor = c.id; return el('div', '', l, c); };
const enviar = (texto: string) => el('button', 'primario', texto);

function dialogoEnlace(p: Proyecto) {
  const etiqueta = el('input'); etiqueta.maxLength = 60; etiqueta.placeholder = 'Por ejemplo: maestro';
  const dias = el('select', '', new Option('No caduca', ''), new Option('7 días', '7'), new Option('30 días', '30'), new Option('90 días', '90'), new Option('1 año', '365'));
  const mal = el('p', 'error');
  abrirDialogo('Crear enlace', [campo('Para quién es', etiqueta), campo('Caducidad', dias), el('p', 'tenue', 'Quien tenga el enlace podrá ver el proyecto, sin precios ni presupuesto. Puedes revocarlo cuando quieras.'), mal], [cerrar(), enviar('Crear')], async () => {
    try {
      const { token } = await api('POST', `proyectos/${p.id}/enlaces`, JSON.stringify({ etiqueta: etiqueta.value, dias: dias.value ? Number(dias.value) : null }));
      await cargar();
      mostrarEnlace(p, `${location.origin}/ver#${token}`);
    } catch (e) { mal.textContent = (e as Error).message; }
  });
}
function mostrarEnlace(p: Proyecto, url: string) {
  const i = el('input'); i.readOnly = true; i.value = url; i.onfocus = () => i.select();
  const copiar = boton('Copiar', async () => {
    try { await navigator.clipboard.writeText(url); } catch { i.select(); document.execCommand('copy'); }
    copiar.textContent = 'Copiado';
  }, 'primario');
  const compartir = typeof navigator.share === 'function' ? [boton('Compartir…', () => navigator.share({ title: p.nombre, url }).catch(() => {}))] : [];
  abrirDialogo('Enlace creado', [campo('Enlace de solo lectura', i), el('p', 'aviso', 'Cópialo ahora: por seguridad no se vuelve a mostrar. Si lo pierdes, revócalo y crea otro.')], [cerrar('Listo'), ...compartir, copiar]);
}

async function dialogoNota(p: Proyecto, i: number) {
  let salas: Sala[];
  try { salas = (await api('GET', `proyectos/${p.id}/muros`)).habitaciones; } catch (e) { decir((e as Error).message, true); return; }
  const n = p.notas[i];
  const texto = el('textarea'); texto.rows = 2; texto.maxLength = limites.textoNota; texto.required = true; texto.value = n?.texto ?? '';
  const hab = el('select', '', new Option('Todo el proyecto', ''), ...salas.map((s) => new Option(s.nombre ? `${s.id} · ${s.nombre}` : s.id, s.id)));
  const muro = el('select'), pend = el('input'); pend.type = 'checkbox'; pend.checked = !!n?.porDefinir;
  const cMuro = campo('Muro', muro), cPend = el('label', 'marcar', pend, 'Acabado por definir: mostrar este muro liso, sin textura');
  const mal = el('p', 'error');
  hab.value = n?.hab ?? '';
  const muros = (elegido: string) => {
    const s = salas.find((x) => x.id === hab.value);
    muro.replaceChildren(new Option('Toda la habitación', ''), ...(s?.muros ?? []).map((m) => new Option(`${m.clave} · ${m.lado} · ${m.largo.toLocaleString('es')} mm${m.aberturas.length ? ` · ${m.aberturas.join(', ')}` : ''}`, m.clave)));
    muro.value = elegido;
    if (muro.selectedIndex < 0) { muro.value = ''; mal.textContent = `El muro ${elegido} ya no existe en esta habitación: elige otro.`; }
    ver();
  };
  const ver = () => { cMuro.hidden = !hab.value; cPend.hidden = !muro.value; };
  hab.onchange = () => muros(''); muro.onchange = ver;
  muros(n?.muro ?? '');
  const guardar = (notas: Nota[], fin: string) => { dialogo.close(); return hacer('Guardando…', async () => { await api('PUT', `proyectos/${p.id}/notas`, JSON.stringify({ notas })); return fin; }); };
  abrirDialogo(n ? 'Editar nota' : 'Agregar nota', [campo('Nota', texto), ...(salas.length ? [campo('Dónde', hab), cMuro, cPend] : []), mal],
    [...(n ? [boton('Quitar', () => guardar(p.notas.filter((_, k) => k !== i), 'Nota quitada.'), 'peligro')] : []), cerrar(), enviar('Guardar')], () => {
      const nueva: Nota = { texto: texto.value.trim(), ...(hab.value ? { hab: hab.value } : {}), ...(muro.value ? { muro: muro.value, porDefinir: pend.checked } : {}) };
      return guardar(n ? p.notas.map((x, k) => (k === i ? nueva : x)) : [...p.notas, nueva], 'Nota guardada.');
    });
}

void iniciar();
