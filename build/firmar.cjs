// Firma de las actualizaciones. La clave privada vive fuera del repositorio y nunca se imprime.
//   node build/firmar.cjs clave <ruta.pem>       crea la clave (una sola vez) y muestra la parte pública, que va en electron/claves-actualizacion.json
//   node build/firmar.cjs publicar <ruta.pem>    firma release/MuebleCAD-Setup.exe y deja release/actualizacion.json, listo para subir a la versión
// Con contraseña en la clave: variable MUEBLECAD_CLAVE_FRASE.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { clavePublica, firmar, huella, INSTALADOR, leerManifiesto, PRODUCTO } = require('../electron/firma.cjs');

const root = path.join(__dirname, '..');
const salir = (m) => { console.error(m); process.exit(1); };
const [tarea, ruta] = process.argv.slice(2), frase = process.env.MUEBLECAD_CLAVE_FRASE;
if (!['clave', 'publicar'].includes(tarea) || !ruta) salir('Uso: node build/firmar.cjs clave|publicar <ruta de la clave privada>');
const archivo = path.resolve(ruta), rel = path.relative(root, archivo);
if (!rel.startsWith('..') && !path.isAbsolute(rel)) salir('La clave privada no puede estar dentro del repositorio.');
const publica = (k) => Buffer.from(crypto.createPublicKey(k).export({ format: 'jwk' }).x, 'base64url').toString('base64');

if (tarea === 'clave') {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(archivo), { recursive: true });
  try { fs.writeFileSync(archivo, privateKey.export({ type: 'pkcs8', format: 'pem', ...(frase ? { cipher: 'aes-256-cbc', passphrase: frase } : {}) }), { flag: 'wx', mode: 0o600 }); } catch (e) { salir(e.code === 'EEXIST' ? 'Ya existe un archivo ahí: no se reemplaza una clave.' : e.message); }
  console.log(`Clave privada guardada en ${archivo}. Haz una copia de respaldo: sin ella no se pueden publicar actualizaciones.\nClave pública: ${publica(privateKey)}`);
} else {
  (async () => {
    const clave = crypto.createPrivateKey({ key: fs.readFileSync(archivo), ...(frase ? { passphrase: frase } : {}) });
    if (clave.asymmetricKeyType !== 'ed25519') salir('La clave no es Ed25519.');
    const aceptadas = JSON.parse(fs.readFileSync(path.join(root, 'electron', 'claves-actualizacion.json'), 'utf8'));
    if (!aceptadas.includes(publica(clave))) salir('La parte pública de esta clave no está en electron/claves-actualizacion.json: los programas instalados la rechazarían.');
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')), notas = process.env.MUEBLECAD_NOTAS || '';
    const h = await huella(path.join(root, 'release', INSTALADOR));
    const texto = firmar({ esquema: 1, producto: PRODUCTO, plataforma: 'win32', arquitectura: 'x64', version, archivo: INSTALADOR, ...h, fecha: new Date().toISOString().slice(0, 10), notas }, clave);
    leerManifiesto(texto, aceptadas.map(clavePublica)); // lo mismo que hará el programa
    fs.writeFileSync(path.join(root, 'release', 'actualizacion.json'), texto);
    console.log(`Firmada la versión ${version} (${(h.bytes / 1048576).toFixed(1)} MB). Sube juntos a la versión v${version}: ${INSTALADOR} y actualizacion.json (publícala como la más reciente).`);
  })().catch((e) => salir(e.message));
}
