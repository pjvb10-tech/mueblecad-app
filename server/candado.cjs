// Escrituras seguras en la carpeta de datos, que comparten tres programas: la ventana, el servidor MCP (otro proceso) y la sincronización.
// El candado es un archivo que solo existe durante los milisegundos de cada «comprobar y guardar».
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const VENCE_MS = 10_000, ESPERA_MS = 15_000;
const dormir = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const PASAJERO = new Set(['EPERM', 'EBUSY', 'EACCES']); // en Windows, el archivo está abierto un instante por otro programa (antivirus, respaldo)

/** Reemplaza un archivo de una vez: o queda el anterior completo o el nuevo completo, también si se corta la luz. */
function escribirSeguro(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 8 || !PASAJERO.has(e.code)) { try { fs.unlinkSync(tmp); } catch { /* ya no existe */ } throw e; }
      dormir(25 * (i + 1));
    }
  }
}

const tomados = new Map(); // dentro del mismo proceso se puede volver a entrar (todo lo de adentro es síncrono)

/** Ejecuta `fn` (síncrona) sin que otro proceso guarde a la vez en `dir`. Si un programa murió con el candado puesto, se le quita. */
function conCandado(dir, fn) {
  const file = path.join(dir, '.candado');
  if (tomados.get(file)) return fn();
  fs.mkdirSync(dir, { recursive: true });
  const mio = `${process.pid}:${randomUUID()}`, t0 = performance.now();
  for (;;) {
    try { fs.writeFileSync(file, mio, { flag: 'wx' }); break; } catch (e) {
      if (e.code !== 'EEXIST' && !PASAJERO.has(e.code)) throw e;
      if (performance.now() - t0 > ESPERA_MS) throw new Error('Otro programa está guardando en la carpeta de MuebleCAD. Inténtalo de nuevo.');
      try {
        const visto = fs.readFileSync(file, 'utf8'), edad = Date.now() - fs.statSync(file).mtimeMs;
        // si el reloj retrocedió, la edad sale negativa: pasada la espera también se considera abandonado
        if ((edad > VENCE_MS || performance.now() - t0 > VENCE_MS) && fs.readFileSync(file, 'utf8') === visto) fs.unlinkSync(file);
      } catch { /* lo acaban de soltar */ }
      dormir(5);
    }
  }
  tomados.set(file, true);
  try { return fn(); } finally {
    tomados.delete(file);
    for (let i = 0; ; i++) {
      try { if (fs.readFileSync(file, 'utf8') === mio) fs.unlinkSync(file); break; } catch (e) { if (e.code === 'ENOENT' || i >= 8) break; dormir(10); }
    }
  }
}

module.exports = { conCandado, escribirSeguro };
