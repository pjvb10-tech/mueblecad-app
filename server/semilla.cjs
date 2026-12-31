// Siembra del proyecto de ejemplo (portón) en la primera ejecución: solo si la carpeta de datos no tiene nada.
const fs = require('node:fs');
const path = require('node:path');

/** Decisión pura: sembrar únicamente si no hay proyecto activo ni ningún proyecto en la biblioteca. */
function debeSembrar({ hayProyecto, proyectosEnBiblioteca }) {
  return !hayProyecto && proyectosEnBiblioteca === 0;
}

/**
 * Si `dataDir` está vacío de proyectos, copia `seedFile` a project.json y a projects/<nombre>.json.
 * Devuelve true si sembró. Nunca pisa datos existentes ni falla si el ejemplo no existe o está dañado.
 */
function sembrarEjemplo(dataDir, seedFile) {
  if (!seedFile) return false;
  const project = path.join(dataDir, 'project.json');
  const lib = path.join(dataDir, 'projects');
  let n = 0;
  try { n = fs.readdirSync(lib).filter((f) => f.toLowerCase().endsWith('.json')).length; } catch { /* sin biblioteca */ }
  if (!debeSembrar({ hayProyecto: fs.existsSync(project), proyectosEnBiblioteca: n })) return false;
  let texto;
  try { texto = fs.readFileSync(seedFile, 'utf8'); JSON.parse(texto); } catch { return false; }
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(project, texto, { flag: 'wx' });
  return true;
}

module.exports = { debeSembrar, sembrarEjemplo };
