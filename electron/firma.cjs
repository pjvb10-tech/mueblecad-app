// Manifiesto firmado de las actualizaciones (sin Electron, para poder probarlo). El instalador no lleva firma digital de Windows, así que lo que
// prueba que una versión es nuestra es esta firma Ed25519: sin ella no se ofrece, no se descarga y no se instala nada.
const crypto = require('node:crypto');
const fs = require('node:fs');

const PRODUCTO = 'MuebleCAD';
const INSTALADOR = 'MuebleCAD-Setup.exe';
const MAX_MANIFIESTO = 64 * 1024;
const MAX_INSTALADOR = 1024 * 1024 * 1024;
/** Va delante de lo firmado: una firma hecha con la misma clave para otra cosa no sirve aquí. */
const CONTEXTO = Buffer.from('MuebleCAD actualización v1\n', 'utf8');

class ErrorActualizacion extends Error {
  constructor(codigo, mensaje) { super(mensaje); this.name = 'ErrorActualizacion'; this.codigo = codigo; }
}

const NUMERO = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
/** Compara versiones x.y.z: positivo si `a` es más nueva. Lo que no sea x.y.z es un error, nunca «igual». */
function comparar(a, b) {
  const [x, y] = [a, b].map((v) => { const m = NUMERO.exec(String(v)); if (!m) throw new ErrorActualizacion('version', `Versión no válida: ${String(v).slice(0, 40)}`); return m.slice(1).map(Number); });
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** Clave pública Ed25519 en base64 (32 bytes), como la entrega `build/firmar.cjs clave`. */
function clavePublica(texto) {
  const bytes = Buffer.from(String(texto), 'base64');
  if (bytes.length !== 32) throw new Error('La clave pública de actualizaciones no es Ed25519 en base64.');
  return crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: bytes.toString('base64url') }, format: 'jwk' });
}

/** Firma el contenido (se usa solo al publicar). */
function firmar(contenido, clavePrivada) {
  const datos = Buffer.from(JSON.stringify(contenido), 'utf8');
  return JSON.stringify({ contenido: datos.toString('base64'), firma: crypto.sign(null, Buffer.concat([CONTEXTO, datos]), clavePrivada).toString('base64') });
}

/** Devuelve el contenido del manifiesto solo si lo firmó una de las claves y es de este programa y este sistema. */
function leerManifiesto(texto, claves, { plataforma = 'win32', arquitectura = 'x64' } = {}) {
  const mal = (codigo, m) => { throw new ErrorActualizacion(codigo, m); };
  if (typeof texto !== 'string' || texto.length > MAX_MANIFIESTO) mal('firma', 'La información de la actualización no es válida.');
  let sobre;
  try { sobre = JSON.parse(texto); } catch { mal('firma', 'La información de la actualización no es válida.'); }
  if (typeof sobre?.contenido !== 'string' || typeof sobre?.firma !== 'string') mal('firma', 'La información de la actualización no está firmada.');
  const datos = Buffer.from(sobre.contenido, 'base64'), firma = Buffer.from(sobre.firma, 'base64'), firmado = Buffer.concat([CONTEXTO, datos]);
  if (firma.length !== 64 || !claves.some((k) => crypto.verify(null, firmado, k, firma))) mal('firma', 'La firma de la actualización no es válida. No se descargó nada.');
  // desde aquí el contenido es de quien tiene la clave; igual se comprueba, por si se firmó algo mal hecho
  const m = JSON.parse(datos.toString('utf8'));
  if (m.esquema !== 1 || m.producto !== PRODUCTO) mal('contenido', 'La actualización no es de MuebleCAD.');
  if (m.plataforma !== plataforma || m.arquitectura !== arquitectura) mal('sistema', 'La actualización no es para este equipo.');
  comparar(m.version, '0.0.0');
  if (m.archivo !== INSTALADOR || !Number.isInteger(m.bytes) || m.bytes < 1 || m.bytes > MAX_INSTALADOR || !/^[A-Za-z0-9+/]{86}==$/.test(m.sha512)) mal('contenido', 'La información de la actualización está incompleta.');
  return { version: m.version, archivo: m.archivo, bytes: m.bytes, sha512: m.sha512, fecha: String(m.fecha ?? '').slice(0, 10), notas: String(m.notas ?? '').slice(0, 4000) };
}

/** Tamaño y SHA-512 de un archivo, leído por partes. */
function huella(archivo) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512');
    let bytes = 0;
    fs.createReadStream(archivo).on('data', (d) => { bytes += d.length; h.update(d); }).on('error', reject).on('end', () => resolve({ bytes, sha512: h.digest('base64') }));
  });
}
/** Lanza error si el archivo no es, byte a byte, el del manifiesto firmado. */
async function comprobarArchivo(archivo, manifiesto) {
  const h = await huella(archivo).catch(() => { throw new ErrorActualizacion('archivo', 'No se encontró el instalador descargado. Vuelve a descargarlo.'); });
  if (h.bytes !== manifiesto.bytes || h.sha512 !== manifiesto.sha512) throw new ErrorActualizacion('archivo', 'El instalador descargado no coincide con el publicado. No se instaló.');
}

module.exports = { comparar, clavePublica, comprobarArchivo, ErrorActualizacion, firmar, huella, INSTALADOR, leerManifiesto, PRODUCTO };
