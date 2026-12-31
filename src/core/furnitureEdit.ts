import { groupOf, nextId, rebuildCabinet } from './furniture';
import { boundsOf } from './solids';
import { cleanMm } from './units';
import type { Part, Project } from './types';

/** Operaciones sobre un mueble completo que no dependen de cómo se generó. Cambian el proyecto en su lugar y lanzan sin tocarlo si no se puede. */

const partsOf = (project: Project, group: string): Part[] => {
  const parts = project.parts.filter((p) => groupOf(p) === group);
  if (!parts.length) throw new Error(`No existe el mueble «${group}».`);
  return parts;
};
/** «Base 1 lateral izq» de «Base 1» → «Base 2 lateral izq». */
const renamed = (p: Part, from: string, to: string) => (p.name === from ? to : p.name.startsWith(`${from} `) ? to + p.name.slice(from.length) : p.name);

/** Cambia el nombre de un mueble, también en los nombres de sus piezas y en sus parámetros. */
export function renameFurniture(project: Project, from: string, name: string): string {
  const to = name.trim(), parts = partsOf(project, from);
  if (!to) throw new Error('Escribe un nombre para el mueble.');
  if (to === from) return to;
  if (project.parts.some((p) => groupOf(p) === to)) throw new Error(`Ya hay un mueble llamado «${to}». Elige otro nombre.`);
  for (const p of parts) { p.name = renamed(p, from, to); p.group = to; }
  if (project.cabinets?.[from]) { project.cabinets[to] = project.cabinets[from]; delete project.cabinets[from]; }
  return to;
}

/** Copia un mueble al lado del original, a su derecha. Devuelve el nombre de la copia. */
export function duplicateFurniture(project: Project, from: string): string {
  const parts = partsOf(project, from), { size } = boundsOf(parts), used = new Set(project.parts.map(groupOf));
  let to = `${from} copia`;
  for (let i = 2; used.has(to); i++) to = `${from} copia ${i}`;
  for (const p of parts) project.parts.push({ ...structuredClone(p), id: nextId(project), name: renamed(p, from, to), group: to, position: [cleanMm(p.position[0] + size[0]), p.position[1], p.position[2]] });
  if (project.cabinets?.[from]) project.cabinets[to] = structuredClone(project.cabinets[from]);
  return to;
}

/** Si regenerar el mueble cambiaría algo aunque no se toquen sus medidas: hay piezas editadas a mano. */
export function hasManualEdits(project: Project, group: string): boolean {
  const look = (l: Part[]) => JSON.stringify(l.map((p) => [p.name, p.size, p.position, p.material, p.edges ?? null, p.shape ?? null, p.rebates ?? null, p.rotX ?? 0, p.rotY ?? 0, p.rotZ ?? 0, p.form ?? 'box', p.layer ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  const copy: Project = { ...project, parts: [...project.parts], cabinets: { ...project.cabinets } };
  try {
    const parts = rebuildCabinet(copy, group, {});
    return !parts || look(parts) !== look(partsOf(project, group));
  } catch { return true; }
}
