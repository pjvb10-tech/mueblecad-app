import type { Opciones } from './opciones';

/**
 * Qué programas pueden conectarse. La lista es cerrada: un código de autorización solo se entrega a Claude, ChatGPT, Gemini o un programa
 * del propio equipo de la persona (Claude Code y similares escuchan en localhost). Así un enlace de autorización preparado por un tercero
 * no puede llevarse el acceso a otro sitio.
 */
export type Destino = 'claude' | 'chatgpt' | 'gemini' | 'local';
export const NOMBRE_DESTINO: Record<Destino, string> = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', local: 'Un programa de este equipo' };

const FIJAS: Record<string, Destino> = {
  'https://claude.ai/api/mcp/auth_callback': 'claude',
  'https://claude.com/api/mcp/auth_callback': 'claude',
  'https://chatgpt.com/connector_platform_oauth_redirect': 'chatgpt',
};
const GEMINI = new Set(['oauth-redirect.googleusercontent.com', 'oauth-redirect-sandbox.googleusercontent.com', 'oauth-redirect-test.googleusercontent.com']);

/** A quién pertenece una dirección de vuelta, o null si no está permitida. */
export function destinoDe(uri: unknown): Destino | null {
  if (typeof uri !== 'string' || uri.length > 500) return null;
  if (Object.hasOwn(FIJAS, uri)) return FIJAS[uri];
  let u: URL;
  try { u = new URL(uri); } catch { return null; }
  // se exige la forma normalizada: nada de «..», codificaciones raras, usuario, consulta ni fragmento
  if ((u.href !== uri && u.href !== `${uri}/`) || u.username || u.password || uri.includes('?') || uri.includes('#')) return null;
  if (u.protocol === 'https:' && !u.port) {
    if (u.hostname === 'chatgpt.com' && /^\/connector\/oauth\/[\w-]{1,100}$/.test(u.pathname)) return 'chatgpt';
    if (GEMINI.has(u.hostname) && /^\/[ar]\/[\w.~/-]{1,200}$/.test(u.pathname)) return 'gemini';
  }
  if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return 'local';
  return null;
}

/** ¿La dirección pedida es una de las registradas? Exacta; en el propio equipo el puerto puede variar (RFC 8252). */
export function redireccionRegistrada(pedida: string, registradas: string[]): boolean {
  if (registradas.includes(pedida)) return true;
  if (destinoDe(pedida) !== 'local') return false;
  const sinPuerto = (s: string) => { const u = new URL(s); u.port = ''; return u.href; };
  return registradas.some((r) => destinoDe(r) === 'local' && sinPuerto(r) === sinPuerto(pedida));
}

export interface Documento { id: string; nombre: string; redirecciones: string[] }
export const limpiarNombre = (v: unknown) => (typeof v === 'string' ? v.replace(/[^\p{L}\p{N} ._()-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '') || 'Agente';

const ANFITRIONES_CIMD = ['claude.ai', 'claude.com', 'chatgpt.com'];
const MAX_DOCUMENTO = 16 * 1024;

/** ¿Es la dirección de un documento de cliente que se puede leer? Solo https, anfitriones conocidos y sin nada que cambie el destino. */
export function esDocumento(id: string): boolean {
  let u: URL;
  try { u = new URL(id); } catch { return false; }
  return u.href === id && id.length <= 300 && u.protocol === 'https:' && !u.port && !u.username && !u.password && !u.search && !u.hash && u.pathname.length > 1 && ANFITRIONES_CIMD.includes(u.hostname);
}

/**
 * Lee el documento de un cliente (Client ID Metadata Document). El servidor solo pide direcciones de la lista cerrada, no sigue redirecciones
 * y corta por tiempo y por tamaño: no se le puede hacer consultar otra cosa (SSRF).
 */
export async function leerDocumento(id: string, buscar: Opciones['buscar']): Promise<Documento | null> {
  if (!esDocumento(id)) return null;
  try {
    const r = await buscar(id, { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { accept: 'application/json' } });
    if (r.status !== 200 || !/^application\/([\w.-]+\+)?json\b/i.test(r.headers.get('content-type') ?? '') || !r.body) return null;
    const trozos: Uint8Array[] = [];
    let n = 0;
    for await (const t of r.body as unknown as AsyncIterable<Uint8Array>) { if ((n += t.length) > MAX_DOCUMENTO) return null; trozos.push(t); }
    const d = JSON.parse(Buffer.concat(trozos).toString('utf8'));
    if (d?.client_id !== id || !Array.isArray(d.redirect_uris)) return null;
    // el servidor solo admite clientes públicos con PKCE: el documento debe aceptarlo (ChatGPT prefiere otro método, pero lo lista)
    const metodos = [d.token_endpoint_auth_method, ...(Array.isArray(d.token_endpoint_auth_methods_supported) ? d.token_endpoint_auth_methods_supported : [])];
    if (!metodos.includes('none')) return null;
    const redirecciones = d.redirect_uris.filter((x: unknown) => destinoDe(x));
    return redirecciones.length ? { id, nombre: limpiarNombre(d.client_name), redirecciones } : null;
  } catch { return null; }
}
