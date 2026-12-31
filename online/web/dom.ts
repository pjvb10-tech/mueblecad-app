/** Piezas comunes del panel, la entrada y la autorización de agentes. Lo que viene del servidor se escribe siempre como texto, nunca como HTML. */
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, clase = '', ...hijos: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (clase) e.className = clase;
  e.append(...hijos);
  return e;
}
export const boton = (texto: string, f: () => unknown, clase = '') => { const b = el('button', clase, texto); b.type = 'button'; b.onclick = () => void f(); return b; };
export const enlace = (texto: string, a: string) => { const x = el('a', '', texto); x.href = a; return x; };
export const fecha = (s: string) => new Date(s).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });
export const fechaHora = (s: string) => new Date(s).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const campo = (texto: string, c: HTMLElement) => { c.id ||= `c${Math.random().toString(36).slice(2)}`; const l = el('label', '', texto); l.htmlFor = c.id; return el('div', 'campo', l, c); };

export class SinSesion extends Error {}
let csrf = '';
export const ponerCsrf = (v: string) => { csrf = v; };
export async function api(metodo: string, ruta: string, body?: BodyInit, cabeceras: Record<string, string> = {}): Promise<any> {
  let r: Response;
  try { r = await fetch(`/api/${ruta}`, { method: metodo, headers: { ...(csrf ? { 'x-csrf': csrf } : {}), ...cabeceras }, body }); } catch { throw new Error('No hay conexión con el servidor. Inténtalo de nuevo.'); }
  const j = await r.json().catch(() => null);
  if (r.status === 401) throw new SinSesion(j?.error);
  if (!r.ok) throw new Error(j?.error ?? (r.status === 413 ? 'El archivo es demasiado grande.' : 'El servicio no está disponible por ahora.'));
  return j;
}

/** Copia un texto y lo confirma en el propio botón. */
export const botonCopiar = (campoTexto: HTMLInputElement, clase = '') => {
  const b = boton('Copiar', async () => {
    try { await navigator.clipboard.writeText(campoTexto.value); } catch { campoTexto.select(); document.execCommand('copy'); }
    b.textContent = 'Copiado';
    setTimeout(() => { b.textContent = 'Copiar'; }, 2500);
  }, clase);
  return b;
};

/** Aviso que dejó la vuelta de Google (una galleta de un minuto): se lee una vez. */
export function tomarAviso(): string {
  const v = /(?:^|; )__Host-mcad-aviso=([^;]*)/.exec(document.cookie)?.[1];
  if (!v) return '';
  document.cookie = '__Host-mcad-aviso=; Path=/; Secure; SameSite=Strict; Max-Age=0';
  try { return decodeURIComponent(v); } catch { return ''; }
}
