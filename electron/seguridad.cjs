// Reglas de seguridad de la ventana (sin Electron, para poder probarlas): origen propio, permisos y política de contenido.

/** ¿`url` es de la propia app? `origin`: http://127.0.0.1:<puerto>. Una URL no válida o un origen aún desconocido nunca lo son. */
function mismoOrigen(url, origin) {
  try { return !!origin && new URL(url).origin === origin; } catch { return false; }
}

/** Páginas de ayuda que la interfaz enlaza («Conectar agente»): las únicas que se abren fuera, en el navegador del usuario. */
const AYUDA = new Set(['support.google.com', 'developers.openai.com', 'help.openai.com']);
function enlaceAyuda(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && AYUDA.has(u.host) && !u.username && !u.password; } catch { return false; }
}

/** El único permiso que usa la app es escribir en el portapapeles («Copiar»). */
const permisoAceptado = (permission, url, origin) => permission === 'clipboard-sanitized-write' && mismoOrigen(url, origin);

/**
 * Solo código y datos de la propia app; nada de Internet. Los estilos en línea los usa la interfaz (y los planos SVG); blob: y data:, las
 * descargas, las texturas y las fotos de materiales. El worker de formatos es un archivo propio y se ejecuta con su propia respuesta HTTP.
 */
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
  "connect-src 'self' data: blob:", "worker-src 'self' blob:", "object-src 'none'", "frame-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ');

module.exports = { CSP, enlaceAyuda, mismoOrigen, permisoAceptado };
