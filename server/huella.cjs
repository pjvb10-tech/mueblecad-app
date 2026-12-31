// Huella del contenido de un proyecto. La calculan igual el PC y el servidor en línea: dos copias con la misma huella son el mismo diseño,
// aunque cambien el orden de los campos, los espacios o la fecha del archivo.
const { createHash } = require('node:crypto');

const sha = (d) => createHash('sha256').update(d).digest('hex');

/** JSON con las claves ordenadas y sin campos vacíos. */
function canonico(v) {
  if (Array.isArray(v)) return `[${v.map((x) => canonico(x === undefined ? null : x)).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonico(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** Texturas que nombra el proyecto: entradas del catálogo (`ids`) e imágenes sueltas de los proyectos antiguos (`imagenes`). */
function texturasDe(project) {
  const ids = new Set(), imagenes = new Set();
  const mirar = (v) => {
    if (!v || typeof v !== 'object') return;
    if (typeof v.tex === 'string' && v.tex) ids.add(v.tex);
    for (const x of Object.values(v)) mirar(x);
  };
  mirar(project.finishes);
  for (const f of Object.values(project.roomFloors ?? {})) if (f && typeof f.image === 'string') imagenes.add(f.image);
  return { ids: [...ids].sort(), imagenes: [...imagenes].sort() };
}

/** Entradas del catálogo que usa el proyecto, en orden. */
function catalogoUsado(project, catalogo) {
  const { ids } = texturasDe(project);
  return ids.flatMap((id) => catalogo.find((c) => c.id === id) ?? []);
}

const huella = (project, catalogo) => sha(canonico({ project, catalogo: catalogoUsado(project, catalogo) }));

module.exports = { canonico, catalogoUsado, huella, sha, texturasDe };
