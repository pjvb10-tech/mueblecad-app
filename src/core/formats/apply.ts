import { nextId } from '../furniture';
import type { ImportMeshResult } from '../meshImport';
import { validatePart } from '../solids';
import type { Material, Project } from '../types';

export interface AddOptions {
  /** Crea un material «comprado» por cada color del archivo (no entra en cortes) en vez de usar el material elegido. */
  colores?: boolean;
  /** Mueble al que pertenecen: 'archivo' (todo en un mueble) o 'conjuntos' (uno por cada conjunto principal del archivo). */
  agrupar?: 'archivo' | 'conjuntos';
  nombre: string;
}

/** Material de solo referencia para un color importado; se reutiliza si ya existe. */
function colorMaterial(project: Project, color: string): string {
  const id = `imp-${color.slice(1).toLowerCase()}`;
  if (!project.materials.some((m) => m.id === id)) project.materials.push({ id, name: `Importado ${color}`, thickness: 1, sheetW: 2440, sheetH: 1830, color, grain: false, purchased: true });
  return id;
}

/** Agrega al proyecto las piezas de una importación: ids definitivos, muebles y colores. Devuelve los ids. */
export function addImported(project: Project, r: ImportMeshResult, o: AddOptions): string[] {
  const added: string[] = [];
  // el primer nivel de la ruta suele ser el archivo o ensamble raíz: solo sirve para agrupar si distingue algo
  const rutas = r.parts.map((p) => r.rutas[p.id] ?? []);
  const rootShared = rutas.length > 1 && rutas.every((x) => x.length && x[0] === rutas[0][0]) ? 1 : 0;
  r.parts.forEach((part, i) => {
    const err = validatePart(part);
    if (err) throw new Error(err);
    const color = r.colores[part.id];
    const sub = o.agrupar === 'conjuntos' ? rutas[i][rootShared] : undefined;
    part.group = sub ? `${o.nombre} / ${sub}` : part.group ?? o.nombre;
    if (o.colores && color) part.material = colorMaterial(project, color);
    part.id = nextId(project);
    project.parts.push(part);
    added.push(part.id);
  });
  return added;
}

/** Crea (o reutiliza) una plancha del espesor dado para los tableros convertidos. Copia el formato de plancha del primer material. */
export function boardMaterial(project: Project, thickness: number, color?: string): Material {
  const t = Math.round(thickness * 10) / 10, id = `tablero${String(t).replace('.', '_')}`;
  const hit = project.materials.find((m) => m.id === id);
  if (hit) return hit;
  const base = project.materials.find((m) => !m.purchased);
  const m: Material = { id, name: `Tablero ${String(t).replace('.', ',')} mm`, thickness: t, sheetW: base?.sheetW ?? 2440, sheetH: base?.sheetH ?? 1830, color: color ?? '#d9c4a0', grain: false, price: 0 };
  project.materials.push(m);
  return m;
}
