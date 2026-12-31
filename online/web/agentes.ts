import { api, boton, botonCopiar, campo, el, fechaHora } from './dom';

/** Sección «Conectar agentes» del panel. Los nombres de menú son los que muestra hoy cada aplicación, en su idioma. */
interface Agente { id: string; nombre: string; destino: string; escribe: boolean; sincroniza?: boolean; creada: string; ultimoUso: string | null }
const GUIAS: { nombre: string; pasos: string[]; requisitos: string }[] = [
  { nombre: 'Claude', pasos: ['En Claude, abre la página de conectores y elige «+ Add».', 'Elige «Add custom connector».', 'Pega la dirección de arriba y sigue con «Continue».', 'Entra a MuebleCAD si te lo pide, elige qué puede hacer y autoriza.', 'Termina con «Add».'], requisitos: 'Sirve en todos los planes; el gratuito admite un solo conector propio. Una vez conectado funciona en la web, en el computador y en el celular.' },
  { nombre: 'ChatGPT', pasos: ['En ChatGPT desde la web, abre Plugins y elige «+».', 'Elige «Add custom MCP server» y pega la dirección de arriba.', 'Como autenticación deja OAuth, entra a MuebleCAD y autoriza.', 'Termina con «Create as a plugin».'], requisitos: 'Según la ayuda de OpenAI, hace falta un plan Business, Enterprise o Edu, y se usa solo desde la web.' },
  { nombre: 'Gemini', pasos: ['En Gemini desde la web, abre Ajustes → Connected Apps → Custom apps.', 'Elige «Add a custom app», pega la dirección de arriba y sigue con «Next».', 'Entra a MuebleCAD y autoriza.'], requisitos: 'Se agrega desde la web y después también sirve en el celular. Según la ayuda de Google, es para mayores de 18 años con cuenta personal, en inglés y en Estados Unidos; puede que a ti ya te aparezca.' },
  { nombre: 'Otro', pasos: ['Agrega un servidor MCP remoto (Streamable HTTP) con la dirección de arriba.', 'En Claude Code: claude mcp add --transport http mueblecad y la dirección; después, /mcp para autorizar.', 'Al conectar se abre esta página para que entres y autorices.'], requisitos: 'El programa debe admitir OAuth. Por seguridad solo se acepta Claude, ChatGPT, Gemini y programas que se autorizan en tu propio equipo (localhost).' },
];

export async function pintarAgentes(caja: HTMLElement, url: string, o: { hacer: (progreso: string, f: () => Promise<string | void>) => unknown; confirmar: (t: string, x: string, a: string, f: () => unknown) => void }) {
  const dir = el('input'); dir.readOnly = true; dir.value = url; dir.onfocus = () => dir.select();
  const guia = el('div', 'guia'), pestanas = el('div', 'pestanas');
  pestanas.setAttribute('role', 'group'); pestanas.setAttribute('aria-label', 'Aplicación');
  const elegir = (i: number) => {
    pestanas.querySelectorAll('button').forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    guia.replaceChildren(el('ol', '', ...GUIAS[i].pasos.map((p) => el('li', '', p))), el('p', 'tenue', GUIAS[i].requisitos));
  };
  pestanas.append(...GUIAS.map((g, i) => boton(g.nombre, () => elegir(i))));
  elegir(0);
  const { agentes } = await api('GET', 'agentes') as { agentes: Agente[] };
  const lista = agentes.length ? el('ul', 'lineas', ...agentes.map((a) => el('li', '',
    el('span', '', a.destino === 'Un programa de este equipo' ? a.nombre : a.destino, el('small', '', `${a.sincroniza ? 'Sincroniza los proyectos con el PC' : a.escribe ? 'Ver y modificar' : 'Solo ver'} · ${a.ultimoUso ? `usado ${fechaHora(a.ultimoUso)}` : `conectado ${fechaHora(a.creada)}, sin uso`}`)),
    boton('Desconectar', () => o.confirmar(a.sincroniza ? 'Desconectar el PC' : 'Desconectar agente', a.sincroniza ? 'Ese PC dejará de sincronizar de inmediato. No se borra ningún proyecto, ni aquí ni en el PC.' : `${a.destino} dejará de tener acceso de inmediato. Lo que ya modificó se conserva.`, 'Desconectar', () => o.hacer('Desconectando…', async () => { await api('DELETE', `agentes/${a.id}`); return a.sincroniza ? 'PC desconectado.' : 'Agente desconectado.'; })), 'peligro')))) : el('p', 'tenue', 'Todavía no hay agentes conectados.');
  caja.replaceChildren(
    el('p', '', 'Conecta el asistente que ya usas para que consulte, mida y modifique tus proyectos por ti. Cada cambio guarda la versión anterior.'),
    el('div', 'copiable', campo('Dirección del servidor MCP', dir), botonCopiar(dir, 'primario')),
    pestanas, guia, el('h3', '', 'Agentes y programas conectados'), lista);
}
