import type { Nota } from '../publico';
import type { Limites } from '../servidor/limites';
import { pintarAgentes } from './agentes';
import { $, api, boton, botonCopiar, campo, el, fecha, fechaHora, ponerCsrf, SinSesion, tomarAviso } from './dom';
import { mcadFileName } from '../../src/core/mcad';
import { botonGoogle, pintarEntrada } from './entrada';
import { atender, EnVivo, RITMO_PANEL } from './envivo';

interface Enlace { id: string; etiqueta: string; creado: string; caduca: string | null; caducado: boolean; copia: boolean; comentarios: 'no' | 'cuentas' | 'leer' | 'escribir' }
interface Compartido { id: string; nombre: string; actualizado: string; copia: boolean; comentarios: boolean; caduca: string | null }
interface Proyecto { id: string; nombre: string; revision: number; notas: Nota[]; faltan: { usadas: string[]; sinCatalogo: string[]; archivos: string[] }; actualizado: string; bytes: number; comentarios: number; enlaces: Enlace[] }
interface Sala { id: string; nombre: string; muros: { clave: string; lado: string; largo: number; aberturas: string[] }[] }
interface Cuenta { nombre: string; google: boolean; correo: string | null; clave: boolean; admin: boolean }

const mb = (b: number) => b > 0 && b < 52429 ? 'menos de 0,1 MB' : `${(b / 1048576).toLocaleString('es', { maximumFractionDigits: 1 })} MB`;
/** La revisión que se está mostrando: si entretanto la cambió un agente, el servidor avisa en vez de pisarla. */
const vista = (p: Proyecto) => ({ 'x-revision': String(p.revision) });

let limites: Limites, proyectos: Proyecto[] = [], cuenta: Cuenta, conGoogle = false, urlMcp = '';

function decir(texto: string, mal = false) {
  $('mensaje').hidden = !texto; $('mensaje').textContent = texto; $('mensaje').classList.toggle('mal', mal);
  if (texto) $('mensaje').scrollIntoView({ block: 'nearest' });
}
/** Ejecuta una acción mostrando el progreso y el error donde corresponde. */
async function hacer(progreso: string, f: () => Promise<string | void>) {
  decir(progreso);
  $<HTMLButtonElement>('subir').disabled = true;
  try { const fin = await f(); await cargar(); decir(fin ?? ''); } catch (e) {
    if (e instanceof SinSesion) { await salirDePantalla(); return; }
    await cargar().catch(() => {});
    decir((e as Error).message, true);
  } finally { $<HTMLButtonElement>('subir').disabled = false; }
}

// --- entrada ---
async function salirDePantalla(aviso = '') {
  dejarDeSeguir(); dejarDeSeguir = () => {};
  $('panel').hidden = true; $('entrada').hidden = false;
  await pintarEntrada($('formulario'), { volver: '/', aviso, listo: iniciar });
}
async function iniciar() {
  const aviso = tomarAviso();
  try {
    const s = await api('GET', 'sesion');
    ponerCsrf(s.csrf); limites = s.limites; cuenta = s.cuenta; conGoogle = s.google; urlMcp = s.mcp;
    await cargar();
    $('entrada').hidden = true; $('panel').hidden = false;
    seguirProyectos();
    if (aviso) decir(aviso);
    if (location.hash.length > 1) document.querySelector(location.hash.replace(/[^#\w]/g, ''))?.scrollIntoView();
  } catch (e) { await salirDePantalla(e instanceof SinSesion ? aviso : (e as Error).message); }
}

// --- cuenta ---
async function pintarCuenta() {
  const c = await api('GET', 'sesion'); cuenta = c.cuenta;
  const salir = (todas: boolean) => async () => { await api('POST', 'salir', JSON.stringify({ todas })).catch(() => {}); await salirDePantalla(); };
  const google = cuenta.google
    ? el('div', '', el('h3', '', 'Google'), el('p', 'tenue', `Vinculada: ${cuenta.correo ?? ''}`), ...(cuenta.clave ? [boton('Desvincular', () => confirmar('Desvincular Google', 'Seguirás entrando con tu clave de acceso. Tus proyectos no cambian.', 'Desvincular', () => hacer('Desvinculando…', async () => { await api('DELETE', 'google'); return 'Google desvinculado.'; })))] : [el('p', 'tenue', 'Es tu forma de entrar, así que no se puede desvincular.')]))
    : el('div', '', el('h3', '', 'Google'), el('p', 'tenue', conGoogle ? 'Vincúlala para entrar sin la clave. Conservas todos tus proyectos.' : 'Aún no configurado'), botonGoogle('Vincular con Google', () => api('POST', 'google/iniciar', JSON.stringify({ vincular: true, volver: '/' })), (m) => decir(m, true), conGoogle));
  $('cuentaCaja').replaceChildren(el('p', '', `Entraste como ${cuenta.nombre}`), google, el('div', 'fila', boton('Salir', salir(false)), boton('Cerrar todas las sesiones', salir(true))),
    el('div', '', el('h3', '', 'Tus datos'), el('p', 'tenue', 'Descarga todos tus proyectos y sus notas, o borra la cuenta con todo lo que contiene.'), el('div', 'fila', boton('Descargar mis proyectos', () => hacer('Preparando la descarga…', descargarTodo)), boton('Borrar mi cuenta', dialogoBorrarCuenta, 'peligro'))));
  await pintarAdmin();
}

/** Un .zip hecho en el navegador con el .mcad de cada proyecto y sus notas. */
async function descargarTodo(): Promise<string> {
  if (!proyectos.length) throw new Error('No tienes proyectos que descargar.');
  const { zipSync, strToU8 } = await import('fflate');
  const archivos: Record<string, Uint8Array> = {};
  for (const p of proyectos) {
    const r = await fetch(`/api/proyectos/${p.id}/archivo`);
    if (!r.ok) throw new Error(`No se pudo descargar «${p.nombre}».`);
    let base = mcadFileName(p.nombre).replace(/\.mcad$/, '');
    for (let i = 2; archivos[`${base}.mcad`]; i++) base = `${mcadFileName(p.nombre).replace(/\.mcad$/, '')} (${i})`;
    archivos[`${base}.mcad`] = new Uint8Array(await r.arrayBuffer());
    if (p.notas.length) archivos[`${base} - notas.txt`] = strToU8(p.notas.map((n, i) => `${i + 1}. ${n.texto}${n.hab ? ` (${[n.hab, n.muro].filter(Boolean).join(', ')})` : ''}`).join('\r\n'));
  }
  const a = el('a'); a.href = URL.createObjectURL(new Blob([zipSync(archivos) as Uint8Array<ArrayBuffer>], { type: 'application/zip' })); a.download = 'MuebleCAD - mis proyectos.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return 'Descarga lista.';
}

function dialogoBorrarCuenta() {
  const t = el('input'), mal = el('p', 'error'); t.autocomplete = 'off'; t.required = true;
  const b = el('button', 'peligro', 'Borrar todo');
  abrirDialogo('Borrar mi cuenta', [el('p', '', 'Se borrarán tus proyectos, su historial, tus enlaces y el acceso de tus agentes. No se puede deshacer. Las copias que otras personas hicieron con tu permiso no se borran. Si el sitio funciona por invitación, necesitarás otra para volver.'), campo('Escribe BORRAR para confirmar', t), mal], [cerrar(), b], async () => {
    try { await api('DELETE', 'cuenta', JSON.stringify({ confirmar: t.value.trim() })); dialogo.close(); await salirDePantalla('Tu cuenta y tus datos se borraron.'); } catch (e) { mal.textContent = (e as Error).message; }
  });
}

/** Solo para quien administra: cuentas y espacio, sin nada de los proyectos ajenos. */
async function pintarAdmin() {
  $('admin').hidden = !cuenta.admin;
  if (!cuenta.admin) { ponerAvisoSolicitudes(); return; }
  const a = await api('GET', 'admin') as { cuentas: { id: string; nombre: string; creado: string; admin: boolean; suspendida: boolean; proyectos: number; bytes: number }[]; maximo: number; bytes: number; tope: number; registro: string; solicitudes: SolicitudAcceso[]; avisos: AvisosCorreo } & Invitaciones;
  $('adminCaja').replaceChildren(
    el('p', '', `${a.cuentas.length} de ${a.maximo} cuentas · ${mb(a.bytes)} de ${mb(a.tope)} usados · registro ${a.registro === 'abierto' ? 'abierto' : 'por lista'}`),
    el('ul', 'lineas', ...a.cuentas.map((c) => el('li', '',
      el('span', '', c.nombre, el('small', '', `${c.suspendida ? 'Suspendida · ' : ''}${c.proyectos} ${c.proyectos === 1 ? 'proyecto' : 'proyectos'} · ${mb(c.bytes)} · desde ${fecha(c.creado)}`)),
      ...(c.admin ? [el('small', 'tenue', 'Administra')] : [c.suspendida
        ? boton('Reactivar', () => hacer('Reactivando…', async () => { await api('PUT', `admin/${c.id}`, JSON.stringify({ suspender: false })); return 'Cuenta reactivada.'; }))
        : boton('Suspender', () => confirmar('Suspender cuenta', `${c.nombre} no podrá entrar, y sus agentes y enlaces dejarán de funcionar. No se borra nada y puedes reactivarla.`, 'Suspender', () => suspender(c.id)), 'peligro')])))),
    ...(a.registro === 'abierto' ? [] : [seccionSolicitudes(a.solicitudes)]),
    seccionInvitados(a, a.registro === 'abierto', a.cuentas.length >= a.maximo), seccionAvisos(a.avisos));
  ponerAvisoSolicitudes(a.registro === 'abierto' ? 0 : a.solicitudes.filter((s) => s.estado === 'pendiente').length);
}

interface AvisosCorreo { configurado: boolean; activo: boolean; fallo: boolean }
function seccionAvisos(a: AvisosCorreo) {
  const i = el('input'); i.type = 'checkbox'; i.checked = a.activo && a.configurado; i.disabled = !a.configurado;
  i.onchange = () => hacer('Guardando…', async () => { await api('PUT', 'admin/avisos', JSON.stringify({ activo: i.checked })); return i.checked ? 'Avisos por correo encendidos.' : 'Avisos por correo apagados.'; });
  return el('div', 'invitados', el('h3', '', 'Avisos por correo'),
    el('label', 'marcar', i, 'Avisarme de solicitudes de acceso y de comentarios en mis proyectos'),
    el('p', 'tenue', a.configurado ? 'El correo solo dice cuántos hay y enlaza a este panel. Se agrupan, y son como mucho 10 al día.' : 'Aún no configurado: faltan las variables del servicio de correo en el sitio.'),
    ...(a.fallo && a.activo && a.configurado ? [el('p', 'aviso', 'El último aviso no se pudo enviar. Se intentará de nuevo con la próxima novedad; si se repite, revisa la configuración del servicio de correo.')] : []));
}

interface SolicitudAcceso { id: string; correo: string; estado: 'pendiente' | 'rechazada'; creado: string }
/** Las que se muestran y las que dijo el servidor la última vez: difieren si llegó alguna con un diálogo abierto. */
let porAprobar = 0, esperando = 0;
/** Lo primero que ve quien administra si alguien espera respuesta. */
function ponerAvisoSolicitudes(n = 0) {
  porAprobar = esperando = n;
  $('avisoSolicitudes').hidden = !n;
  $('avisoSolicitudes').textContent = n ? `${n === 1 ? 'Una persona pide' : `${n} personas piden`} acceso. Revisar ›` : '';
}
/** La cantidad viene con la consulta periódica de proyectos. Se rehace solo esta sección, para no perder lo que se esté escribiendo en «Invitar». */
async function refrescarSolicitudes(n = 0) {
  if (n === porAprobar || dialogo.open || $<HTMLButtonElement>('subir').disabled) return;
  try {
    const { solicitudes } = await api('GET', 'admin') as { solicitudes: SolicitudAcceso[] };
    if (dialogo.open || $<HTMLButtonElement>('subir').disabled) return; // empezó una acción mientras llegaba: al terminar se vuelve a cargar todo
    const caja = document.getElementById('solicitudes'), foco = document.activeElement, id = caja?.contains(foco) ? foco!.closest('li')?.dataset.id : undefined;
    const nueva = seccionSolicitudes(solicitudes);
    caja?.replaceWith(nueva);
    if (id) Array.from(nueva.querySelectorAll<HTMLElement>(`li[data-id="${id}"] button`)).find((b) => b.textContent === foco!.textContent)?.focus({ preventScroll: true });
    ponerAvisoSolicitudes(solicitudes.filter((s) => s.estado === 'pendiente').length);
  } catch { /* la siguiente consulta lo vuelve a intentar si cambia algo */ }
}
function seccionSolicitudes(todas: SolicitudAcceso[]) {
  const decidir = (s: SolicitudAcceso, que: string) => api('POST', `admin/solicitudes/${s.id}/${que}`);
  const aprobar = (s: SolicitudAcceso) => boton('Aprobar', () => hacer('Aprobando…', async () => {
    const { correo, lleno } = await decidir(s, 'aprobar') as { correo: string; lleno: boolean };
    return `${correo} quedó con acceso. ${lleno ? 'Pero el sitio llegó a su capacidad: no podrá crear su cuenta hasta que se libere un lugar.' : 'Avísale que entre otra vez con «Continuar con Google»: MuebleCAD no envía correos.'}`;
  }), s.estado === 'pendiente' ? 'primario' : '');
  const fila = (s: SolicitudAcceso, ...botones: HTMLElement[]) => {
    for (const b of botones) b.setAttribute('aria-label', `${b.textContent} a ${s.correo}`);
    const li = el('li', '', el('span', '', s.correo, el('small', '', `Pidió acceso el ${fechaHora(s.creado)}`)), el('div', 'fila', ...botones));
    li.dataset.id = s.id;
    return li;
  };
  const pendientes = todas.filter((s) => s.estado === 'pendiente'), rechazadas = todas.filter((s) => s.estado === 'rechazada');
  const c = el('div', 'invitados', el('h3', '', 'Solicitudes de acceso'),
    ...(pendientes.length ? [el('p', 'tenue', 'Comprueba que conoces el correo antes de aprobar.'), el('ul', 'lineas', ...pendientes.map((s) => fila(s,
      boton('Rechazar', () => confirmar('Rechazar solicitud', `${s.correo} no podrá crear una cuenta y no volverá a aparecer como pendiente. Puedes aprobarla más adelante.`, 'Rechazar', () => hacer('Rechazando…', async () => { await decidir(s, 'rechazar'); return 'Solicitud rechazada.'; })), 'peligro'), aprobar(s))))]
      : [el('p', 'tenue', 'No hay solicitudes pendientes. Comparte la dirección del sitio: quien entre con Google sin tener cuenta aparecerá aquí.')]),
    ...(rechazadas.length ? [el('details', '', el('summary', '', `Rechazadas (${rechazadas.length})`), el('ul', 'lineas', ...rechazadas.map((s) => fila(s,
      boton('Eliminar', () => confirmar('Eliminar solicitud', `Se olvidará el rechazo de ${s.correo}: si vuelve a entrar con Google, podrá enviar otra solicitud.`, 'Eliminar', () => hacer('Eliminando…', async () => { await api('DELETE', `admin/solicitudes/${s.id}`); return 'Solicitud eliminada.'; })), 'peligro'), aprobar(s)))))] : []));
  c.id = 'solicitudes';
  return c;
}

interface CuentaDe { id: string; admin: boolean; suspendida: boolean }
interface Invitaciones { invitados: { id: string; correo: string; nota: string; creado: string; cuenta: CuentaDe | null }[]; fijos: { correo: string; cuenta: CuentaDe | null }[]; maximoInvitados: number }
const suspender = (id: string) => hacer('Suspendiendo…', async () => { await api('PUT', `admin/${id}`, JSON.stringify({ suspender: true })); return 'Cuenta suspendida. Puedes reactivarla cuando quieras.'; });

/** Quién puede crear una cuenta con Google. Rige de inmediato, sin volver a publicar el sitio. */
function seccionInvitados(a: Invitaciones, abierto: boolean, lleno: boolean) {
  const correo = el('input'), nota = el('input'), mal = el('p', 'error');
  correo.type = 'email'; correo.required = true; correo.autocomplete = 'off'; correo.placeholder = 'nombre@ejemplo.com'; correo.maxLength = 254;
  correo.setAttribute('autocapitalize', 'none'); correo.spellcheck = false;
  nota.maxLength = 80; nota.autocomplete = 'off'; nota.placeholder = 'Por ejemplo: maestro de la obra';
  mal.setAttribute('role', 'alert');
  const b = enviar('Invitar'), f = el('form', 'invitar', campo('Correo de Google', correo), campo('Nota (opcional)', nota), mal, b);
  f.onsubmit = async (e) => {
    e.preventDefault();
    mal.textContent = ''; b.disabled = true;
    try {
      const r = await api('POST', 'admin/invitados', JSON.stringify({ correo: correo.value, nota: nota.value })) as { correo: string; resultado: string };
      await cargar();
      dialogoInvitada(r);
    } catch (x) { if (x instanceof SinSesion) await salirDePantalla(); else mal.textContent = (x as Error).message; } finally { b.disabled = false; }
  };
  const estado = (c: CuentaDe | null) => (!c ? 'Todavía no entra' : c.suspendida ? 'Ya entró · cuenta suspendida' : 'Ya entró');
  const filas = [
    ...a.invitados.map((i) => el('li', '', el('span', '', i.correo, el('small', '', [estado(i.cuenta), i.nota, `invitación del ${fecha(i.creado)}`].filter(Boolean).join(' · '))), boton('Quitar', () => dialogoQuitar(i), 'peligro'))),
    ...a.fijos.map((i) => el('li', '', el('span', '', i.correo, el('small', '', `${estado(i.cuenta)} · fijo, se cambia en Vercel`)))),
  ];
  return el('div', 'invitados', el('h3', '', 'Personas invitadas'),
    el('p', 'tenue', abierto ? 'El registro está abierto: cualquiera con una cuenta de Google puede crear la suya. Esta lista valdrá si vuelves al registro por lista.' : 'Estas personas pueden crear una cuenta con Google sin pedir acceso. Los cambios rigen de inmediato.'),
    ...(lleno ? [el('p', 'aviso', 'Se llegó al máximo de cuentas: quien invites no podrá entrar hasta que se libere un lugar.')] : []),
    f, filas.length ? el('ul', 'lineas', ...filas) : el('p', 'tenue', 'Todavía no hay personas invitadas.'));
}
function dialogoInvitada(r: { correo: string; resultado: string }) {
  const url = `${location.origin}/`, i = el('input'); i.readOnly = true; i.value = url; i.onfocus = () => i.select();
  const compartir = typeof navigator.share === 'function' ? [boton('Compartir…', () => navigator.share({ title: 'MuebleCAD', text: 'Te invité a MuebleCAD. Entra con «Continuar con Google».', url }).catch(() => {}))] : [];
  const [titulo, texto] = r.resultado === 'nueva' ? ['Invitación guardada', `${r.correo} ya puede entrar con «Continuar con Google».`]
    : r.resultado === 'con cuenta' ? ['Ya tiene cuenta', `${r.correo} ya creó su cuenta: no necesita invitación.`] : ['Ya estaba en la lista', `${r.correo} ya podía entrar con «Continuar con Google».`];
  abrirDialogo(titulo, [el('p', '', texto), campo('Mándale esta dirección', i), el('p', 'tenue', 'MuebleCAD no envía correos: avísale tú.')], [cerrar('Listo'), ...compartir, botonCopiar(i, 'primario')]);
}
/** Quitar solo evita una cuenta nueva; si ya entró se explica y se ofrece suspenderla. */
function dialogoQuitar(i: Invitaciones['invitados'][number]) {
  const quitar = boton('Quitar invitación', () => { dialogo.close(); void hacer('Quitando…', async () => { await api('DELETE', `admin/invitados/${i.id}`); return 'Invitación quitada.'; }); }, 'peligro');
  const c = i.cuenta, activa = c && !c.suspendida && !c.admin;
  abrirDialogo('Quitar invitación', c
    ? [el('p', '', `${i.correo} ya creó su cuenta. Quitar la invitación no le corta el acceso ni borra sus proyectos.`), ...(activa ? [el('p', '', 'Para que deje de entrar, suspende su cuenta: tampoco funcionarán sus agentes ni sus enlaces, y puedes reactivarla.')] : [])]
    : [el('p', '', `${i.correo} no podrá crear una cuenta, salvo que la invites otra vez.`)],
  [cerrar(), ...(activa ? [boton('Suspender cuenta', () => { dialogo.close(); void suspender(c.id); }, 'peligro')] : []), quitar]);
}

// --- proyectos ---
async function cargar() {
  proyectos = (await api('GET', 'proyectos')).proyectos;
  pendientes = null; lista?.descartar(); // una consulta que venía en camino traería la lista de antes
  pintarProyectos();
  await Promise.all([pintarCompartidos(), pintarCuenta(), pintarAgentes($('agentesCaja'), urlMcp, { hacer, confirmar })]);
}
function pintarProyectos() {
  $('cantidad').textContent = `${proyectos.length} de ${limites.proyectos} proyectos`;
  $('espacio').textContent = `${mb(proyectos.reduce((s, p) => s + p.bytes, 0))} de ${mb(limites.porUsuario)} usados`;
  $('lista').replaceChildren(...proyectos.map(tarjeta));
  if (!proyectos.length) $('lista').append(el('p', 'tenue', 'Crea un proyecto nuevo o sube un archivo .mcad guardado desde MuebleCAD.'));
}

/** La lista refleja sola lo que crean o cambian los agentes. Con un diálogo abierto o una acción en curso espera a que termine. */
let dejarDeSeguir = () => {}, lista: EnVivo<{ proyectos: Proyecto[]; solicitudes?: number }> | undefined, pendientes: Proyecto[] | null = null;
function ponerPendientes() {
  if (!pendientes || dialogo.open || $<HTMLButtonElement>('subir').disabled) return;
  const antes = new Map(proyectos.map((p) => [p.id, p.revision])), iguales = JSON.stringify(pendientes) === JSON.stringify(proyectos);
  if (!iguales) {
    const foco = document.activeElement, enLista = $('lista').contains(foco), donde = Array.from($('lista').children).findIndex((c) => c.contains(foco)), id = proyectos[donde]?.id;
    proyectos = pendientes;
    pintarProyectos();
    proyectos.forEach((p, i) => { if (antes.get(p.id) !== p.revision) $('lista').children[i].classList.add('cambiada'); });
    if (enLista) Array.from($('lista').children[proyectos.findIndex((p) => p.id === id)]?.querySelectorAll('button') ?? []).find((b) => b.textContent === foco!.textContent)?.focus({ preventScroll: true });
  }
  pendientes = null;
}
function seguirProyectos() {
  dejarDeSeguir();
  dejarDeSeguir = atender(lista = new EnVivo<{ proyectos: Proyecto[]; solicitudes?: number }>('', {
    ritmo: RITMO_PANEL,
    pedir: (tengo, signal) => fetch('/api/proyectos', { headers: tengo ? { 'if-none-match': tengo } : {}, cache: 'no-store', signal }),
    aplicar: (d) => { pendientes = d.proyectos; ponerPendientes(); void refrescarSolicitudes(esperando = d.solicitudes ?? 0); },
  }));
}

async function pintarCompartidos() {
  const { compartidos } = await api('GET', 'compartidos') as { compartidos: Compartido[] };
  $('compartidos').hidden = !compartidos.length;
  $('compartidosCaja').replaceChildren(...compartidos.map((c) => el('article', 'tarjeta',
    el('div', '', el('h2', '', c.nombre), el('p', 'tenue', `Solo lectura${c.comentarios ? ', con comentarios' : ''} · actualizado ${fecha(c.actualizado)}${c.caduca ? ` · disponible hasta el ${fecha(c.caduca)}` : ''}`)),
    el('p', 'tenue', `Tus agentes pueden consultarlo y medirlo. Si quien lo compartió revoca el enlace, desaparece de aquí${c.copia ? '; las copias que hagas se conservan' : ''}.`),
    el('div', 'fila', boton('Ver', () => { location.href = `/ver?compartido=${c.id}`; }),
      ...(c.copia ? [boton('Hacer una copia', () => hacer('Copiando…', async () => { const { proyecto } = await api('POST', `compartidos/${c.id}/copia`); return `Se creó «${proyecto.nombre}» en tus proyectos. Puedes modificarla: el original no cambia.`; }))] : []),
      boton('Quitar', () => confirmar('Quitar de mi cuenta', `«${c.nombre}» dejará de aparecer y tus agentes no podrán consultarlo. Para volver a agregarlo necesitas el enlace.`, 'Quitar', () => hacer('Quitando…', async () => { await api('DELETE', `compartidos/${c.id}`); return 'Quitado de tu cuenta.'; })), 'peligro')))));
}

const COMENTAN: Record<Enlace['comentarios'], string> = { no: 'sin comentarios', cuentas: 'comentan quienes entren con su cuenta', leer: 'comentarios a la vista', escribir: 'cualquiera comenta' };
function tarjeta(p: Proyecto) {
  const c = el('article', 'tarjeta', el('div', '', el('h2', '', p.nombre), el('p', 'tenue', `Actualizado ${fecha(p.actualizado)} · ${mb(p.bytes)}`)));
  const faltan = [...p.faltan.sinCatalogo, ...p.faltan.archivos];
  if (faltan.length) c.append(el('div', 'aviso',
    `Faltan texturas: ${faltan.join(', ')}. Elige en la carpeta de texturas de MuebleCAD (Documentos\\MuebleCAD\\texturas) el archivo catalogo.json y las imágenes; si seleccionas todo, se suben solo las que usa este proyecto.`,
    boton('Agregar texturas', () => elegirArchivos('fTexturas', (f) => subirTexturas(p, f)))));
  const enlaces = el('ul', 'lineas', ...p.enlaces.map((e) => el('li', '',
    el('span', '', e.etiqueta || 'Enlace', el('small', '', `${e.copia ? 'Ver y copiar' : 'Solo ver'} · ${COMENTAN[e.comentarios]} · creado ${fecha(e.creado)} · ${e.caducado ? 'caducó' : e.caduca ? 'caduca' : 'no caduca'}${e.caduca ? ` ${fecha(e.caduca)}` : ''}`)),
    boton('Revocar', () => confirmar('Revocar enlace', `«${e.etiqueta || 'Enlace'}» dejará de abrir el proyecto, también para quienes lo agregaron a su cuenta y para sus agentes.${e.copia ? ' Las copias que ya hicieron se conservan.' : ''} No se puede deshacer.`, 'Revocar', () => hacer('Revocando…', async () => { await api('DELETE', `enlaces/${e.id}`); return 'Enlace revocado.'; })), 'peligro'))));
  c.append(el('div', '', el('h3', '', 'Enlaces de solo lectura'), enlaces, boton('Crear enlace', () => dialogoEnlace(p), 'primario')));
  const notas = el('ul', 'lineas', ...p.notas.map((n, i) => el('li', '',
    el('span', '', n.texto, el('small', '', [n.hab, n.muro && `muro ${n.muro}`, n.porDefinir && 'acabado por definir'].filter(Boolean).join(' · '))),
    boton('Editar', () => dialogoNota(p, i)))));
  c.append(el('div', '', el('h3', '', 'Notas para quien construye'), notas, boton('Agregar nota', () => dialogoNota(p, -1))));
  c.append(el('div', 'fila',
    boton('Ver', () => { location.href = `/ver?propio=${p.id}`; }),
    boton('Editar', () => { location.href = `/ver?propio=${p.id}&editar=1`; }),
    ...(p.comentarios ? [boton(`${p.comentarios === 1 ? '1 comentario' : `${p.comentarios} comentarios`} sin resolver`, () => { location.href = `/ver?propio=${p.id}&comentarios=1`; })] : []),
    boton('Descargar', () => { location.href = `/api/proyectos/${p.id}/archivo`; }),
    boton('Historial', () => dialogoHistorial(p)),
    boton('Reemplazar archivo', () => elegirArchivos('fProyecto', ([f]) => confirmar('Reemplazar proyecto', `El contenido de «${p.nombre}» se cambiará por el de «${f.name}». Los enlaces, las notas y las texturas se conservan, y la versión actual queda en el historial.`, 'Reemplazar', () => hacer('Subiendo…', async () => { await api('PUT', `proyectos/${p.id}`, await comprimir(f), vista(p)); return 'Proyecto reemplazado.'; })))),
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

$('nuevo').onclick = () => {
  const nombre = el('input'), mal = el('p', 'error'); nombre.maxLength = 120; nombre.required = true; nombre.autocomplete = 'off'; nombre.placeholder = 'Por ejemplo: closet de visitas'; mal.setAttribute('role', 'alert');
  const b = enviar('Crear');
  abrirDialogo('Proyecto nuevo', [campo('Nombre', nombre), el('p', 'tenue', 'Empieza vacío, con materiales básicos, y se abre para editarlo.'), mal], [cerrar(), b], async () => {
    b.disabled = true; mal.textContent = '';
    try { const { proyecto } = await api('POST', 'proyectos/nuevo', JSON.stringify({ nombre: nombre.value })); location.href = `/ver?propio=${proyecto.id}&editar=1`; } catch (e) { mal.textContent = (e as Error).message; b.disabled = false; }
  });
};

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
dialogo.addEventListener('close', () => { ponerPendientes(); void refrescarSolicitudes(esperando); });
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
const enviar = (texto: string) => el('button', 'primario', texto);

function dialogoEnlace(p: Proyecto) {
  const etiqueta = el('input'); etiqueta.maxLength = 60; etiqueta.placeholder = 'Por ejemplo: maestro';
  const dias = el('select', '', new Option('No caduca', ''), new Option('7 días', '7'), new Option('30 días', '30'), new Option('90 días', '90'), new Option('1 año', '365'));
  const permite = el('select', '', new Option('Solo ver', ''), new Option('Ver y hacer una copia', '1')), copias = el('p', 'tenue', 'Quien entre con su cuenta podrá crear una copia propia y modificarla. Tu proyecto no cambia, pero las copias se conservan aunque revoques el enlace.');
  copias.hidden = true; permite.onchange = () => { copias.hidden = !permite.value; };
  const comentan = el('select', '', new Option('Solo quienes entren con su cuenta', 'cuentas'), new Option('Con cuenta; los demás solo leen', 'leer'), new Option('Cualquiera que tenga el enlace', 'escribir'), new Option('Nadie', 'no'));
  const abiertos = el('p', 'tenue'); abiertos.hidden = true;
  comentan.onchange = () => { abiertos.hidden = !['leer', 'escribir'].includes(comentan.value); abiertos.textContent = comentan.value === 'leer' ? 'Quien abra el enlace verá todos los comentarios del proyecto.' : 'Quien abra el enlace verá todos los comentarios y podrá escribir sin entrar: el nombre que ponga no se comprueba.'; };
  const mal = el('p', 'error');
  abrirDialogo('Crear enlace', [campo('Para quién es', etiqueta), campo('Qué permite', permite), copias, campo('Quién comenta', comentan), abiertos, campo('Caducidad', dias), el('p', 'tenue', 'Quien tenga el enlace podrá ver el proyecto, sin precios ni presupuesto. Puedes revocarlo cuando quieras.'), mal], [cerrar(), enviar('Crear')], async () => {
    try {
      const { token } = await api('POST', `proyectos/${p.id}/enlaces`, JSON.stringify({ etiqueta: etiqueta.value, dias: dias.value ? Number(dias.value) : null, copia: !!permite.value, comentarios: comentan.value }));
      await cargar();
      mostrarEnlace(p, `${location.origin}/ver#${token}`);
    } catch (e) { mal.textContent = (e as Error).message; }
  });
}
function mostrarEnlace(p: Proyecto, url: string) {
  const i = el('input'); i.readOnly = true; i.value = url; i.onfocus = () => i.select();
  const copiar = botonCopiar(i, 'primario');
  const compartir = typeof navigator.share === 'function' ? [boton('Compartir…', () => navigator.share({ title: p.nombre, url }).catch(() => {}))] : [];
  abrirDialogo('Enlace creado', [campo('Enlace de solo lectura', i), el('p', 'aviso', 'Cópialo ahora: por seguridad no se vuelve a mostrar. Si lo pierdes, revócalo y crea otro.')], [cerrar('Listo'), ...compartir, copiar]);
}

/** Versiones anteriores: restaurar también guarda la actual, así que se puede volver atrás. */
async function dialogoHistorial(p: Proyecto) {
  let versiones: { revision: number; motivo: string; reemplazada: string }[];
  try { ({ versiones } = await api('GET', `proyectos/${p.id}/versiones`)); } catch (e) { decir((e as Error).message, true); return; }
  const lista = el('ul', 'lineas', ...versiones.map((v) => el('li', '',
    el('span', '', `Antes de: ${v.motivo || 'un cambio'}`, el('small', '', `Revisión ${v.revision} · ${fechaHora(v.reemplazada)}`)),
    boton('Restaurar', () => { dialogo.close(); void hacer('Restaurando…', async () => { await api('POST', `proyectos/${p.id}/versiones`, JSON.stringify({ version: v.revision }), vista(p)); return `«${p.nombre}» volvió a la revisión ${v.revision}. La anterior quedó en el historial.`; }); }))));
  abrirDialogo('Historial', [el('p', 'tenue', versiones.length ? 'Cada cambio tuyo o de un agente guarda la versión anterior. Se conservan las últimas 10 y la primera de cada día reciente.' : 'Todavía no hay versiones anteriores.'), lista], [cerrar('Cerrar')]);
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
  const guardar = (notas: Nota[], fin: string) => { dialogo.close(); return hacer('Guardando…', async () => { await api('PUT', `proyectos/${p.id}/notas`, JSON.stringify({ notas }), vista(p)); return fin; }); };
  abrirDialogo(n ? 'Editar nota' : 'Agregar nota', [campo('Nota', texto), ...(salas.length ? [campo('Dónde', hab), cMuro, cPend] : []), mal],
    [...(n ? [boton('Quitar', () => guardar(p.notas.filter((_, k) => k !== i), 'Nota quitada.'), 'peligro')] : []), cerrar(), enviar('Guardar')], () => {
      const nueva: Nota = { texto: texto.value.trim(), ...(hab.value ? { hab: hab.value } : {}), ...(muro.value ? { muro: muro.value, porDefinir: pend.checked } : {}) };
      return guardar(n ? p.notas.map((x, k) => (k === i ? nueva : x)) : [...p.notas, nueva], 'Nota guardada.');
    });
}

void iniciar();
