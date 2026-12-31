import { $, api, boton, el, ponerCsrf, SinSesion, tomarAviso } from './dom';
import { pintarEntrada } from './entrada';

/**
 * Autorizar un agente (OAuth). La página es estática y pregunta al servidor qué se está pidiendo; el servidor lo revisa todo otra vez al aceptar.
 * No hay formulario que se envíe a otro sitio: la decisión va por fetch y después se navega a la dirección que devuelve el servidor.
 */
interface Solicitud { destino: string; tipo: string; nombre: string; vuelve: string; puedeEscribir: boolean; sincroniza?: boolean }
const consulta = location.search.slice(1);
const mostrar = (id: string) => { for (const s of ['espera', 'entrada', 'pedido']) $(s).hidden = s !== id; };

async function cargar() {
  const aviso = tomarAviso();
  try {
    const r = await api('GET', `autorizar?${consulta}`);
    if (r.url) { location.replace(r.url); return; }
    ponerCsrf(r.csrf);
    pintar(r.solicitud, r.cuenta);
  } catch (e) {
    if (!(e instanceof SinSesion)) { $('espera').textContent = (e as Error).message; mostrar('espera'); return; }
    const caja = el('div');
    $('entrada').replaceChildren(el('h1', '', 'Entra para continuar con la conexión'), caja);
    await pintarEntrada(caja, { volver: `/autorizar?${consulta}`, aviso, listo: cargar });
    mostrar('entrada');
  }
}

function pintar(s: Solicitud, cuenta: string) {
  const local = s.tipo === 'local', quien = local ? s.nombre : s.destino, mal = el('p', 'error');
  mal.setAttribute('role', 'alert');
  const opcion = (valor: string, titulo: string, detalle: string, marcada: boolean) => {
    const i = el('input'); i.type = 'radio'; i.name = 'permiso'; i.value = valor; i.checked = marcada;
    return el('label', 'opcion', i, el('span', '', el('strong', '', titulo), el('small', '', detalle)));
  };
  const opciones = el('fieldset', '', el('legend', '', 'Qué podrá hacer'),
    ...(s.puedeEscribir ? [opcion('escribir', 'Ver y modificar', 'Consultar, medir, crear proyectos y cambiarlos. Cada cambio guarda la versión anterior.', true)] : []),
    opcion('leer', 'Solo ver', 'Consultar y medir tus proyectos, sin cambiar nada.', !s.puedeEscribir));
  const decidir = async (aceptar: boolean) => {
    acciones.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const escribir = document.querySelector<HTMLInputElement>('input[name=permiso]:checked')?.value === 'escribir';
      location.replace((await api('POST', 'autorizar', JSON.stringify({ consulta, aceptar, escribir }))).url);
      mostrar('espera'); $('espera').textContent = aceptar ? `Conectado. Volviendo a ${quien}…` : 'Conexión cancelada. Ya puedes cerrar esta página.';
    } catch (e) { mal.textContent = (e as Error).message; acciones.querySelectorAll('button').forEach((b) => { b.disabled = false; }); }
  };
  const acciones = el('div', 'acciones', boton('Cancelar', () => decidir(false)), boton('Autorizar', () => decidir(true), 'primario'));
  $('pedido').replaceChildren(
    el('h1', '', `¿Conectar ${quien} con tu cuenta?`),
    el('p', 'cuenta', el('span', '', `Entraste como ${cuenta}`), boton('Usar otra cuenta', async () => { await api('POST', 'salir', '{}').catch(() => {}); await cargar(); }, 'texto')),
    ...(local ? [el('p', 'aviso', `Este programa se presenta como «${s.nombre}» y corre en tu equipo (${s.vuelve}). Autoriza solo si tú acabas de iniciar la conexión.`)] : [el('p', '', `El acceso se entregará a ${s.destino} (${s.vuelve}).`)]),
    ...(s.sincroniza ? [
      el('p', '', 'Mantendrá iguales los proyectos que pongas «En línea» en ese PC y sus copias en esta página. Para eso puede ver, crear, reemplazar y quitar los proyectos de tu cuenta.'),
      el('p', 'tenue', 'No puede crear enlaces para compartir ni usar tus agentes. Puedes desconectarlo cuando quieras desde el panel: no se borra nada, ni aquí ni en el PC.'),
    ] : [opciones, el('p', 'tenue', 'No podrá borrar proyectos ni crear enlaces para compartir. Lo que consulte pasa por el servicio del agente, con sus propias condiciones. Puedes desconectarlo cuando quieras desde el panel.')]),
    mal, acciones);
  mostrar('pedido');
}
void cargar();
