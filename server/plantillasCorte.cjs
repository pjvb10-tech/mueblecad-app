// Plantillas de exportación de cortes del usuario: un archivo JSON por plantilla en <datos>/plantillas-corte/<id>.json.
// Aquí solo se guarda y se lee; el contenido lo valida normalizeTemplate (src/core/cutTemplates.ts) al usarlo.
const fs = require('node:fs');
const path = require('node:path');
const { escribirAtomico } = require('./texturas.cjs');

const MAX_BYTES = 14 * 1024 * 1024; // incluye el Excel de la tienda (8 MB) en base64
const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const carpeta = (dataDir) => path.join(dataDir, 'plantillas-corte');
const idValido = (id) => typeof id === 'string' && ID.test(id) && !id.startsWith('fabrica-') && !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(id);

function leerPlantillas(dataDir) {
  const dir = carpeta(dataDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && idValido(f.slice(0, -5))).sort().flatMap((f) => {
    try {
      const full = path.join(dir, f);
      if (fs.statSync(full).size > MAX_BYTES) return [];
      const t = JSON.parse(fs.readFileSync(full, 'utf8'));
      return t && typeof t === 'object' ? [{ ...t, id: f.slice(0, -5) }] : [];
    } catch { return []; } // un archivo dañado no impide usar las demás
  });
}

function guardarPlantilla(dataDir, id, t) {
  if (!idValido(id)) throw new Error('Identificador de plantilla no válido.');
  if (!t || typeof t !== 'object' || typeof t.name !== 'string' || !Array.isArray(t.columns)) throw new Error('No es una plantilla de exportación.');
  fs.mkdirSync(carpeta(dataDir), { recursive: true });
  escribirAtomico(path.join(carpeta(dataDir), `${id}.json`), JSON.stringify({ ...t, id }, null, 1));
}

function borrarPlantilla(dataDir, id) {
  if (!idValido(id)) throw new Error('Identificador de plantilla no válido.');
  const file = path.join(carpeta(dataDir), `${id}.json`);
  if (!fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  return true;
}

module.exports = { MAX_BYTES, leerPlantillas, guardarPlantilla, borrarPlantilla };
