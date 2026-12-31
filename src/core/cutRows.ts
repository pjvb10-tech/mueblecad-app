import type { Project } from './types';
import { cutSettingsFor, cutSize, partGrain } from './cutSettings';
import { groupOf } from './furniture';
import { isShaped, rebateText } from './nesting';
import { isSolid } from './solids';

/**
 * Una línea del pedido de corte. Contrato con las plantillas de exportación: medidas en mm; `finished*` es la medida terminada
 * (con tapacanto) y `cut*` la que debe salir de la sierra. En `edges`, el valor es el espesor del canto (0 = sin canto):
 * l1/l2 son los cantos largos (paralelos al largo) y a1/a2 los cortos.
 */
export interface CutRow {
  id: string; qty: number; group: string; name: string; material: string; materialName: string; thickness: number;
  finishedLength: number; finishedWidth: number; cutLength: number; cutWidth: number;
  grain: 'largo' | 'ancho' | 'libre';
  edges: { l1: number; l2: number; a1: number; a2: number };
  notes: string;
}

/**
 * Piezas que se cortan de planchas (sin comprados ni formas sólidas), en el orden del proyecto. `group` y `material` filtran (nombre del mueble, id del material).
 * Con `merge` se suman en una línea las piezas iguales; nombres y muebles distintos quedan separados por comas y `id` es el de la primera.
 */
export function cutRows(project: Project, opts: { group?: string; material?: string; merge?: boolean } = {}): CutRow[] {
  const rows: CutRow[] = [];
  const settings = new Map(project.materials.map((m) => [m.id, cutSettingsFor(project, m.id)]));
  for (const part of project.parts) {
    const material = project.materials.find((m) => m.id === part.material);
    if (material?.purchased || isSolid(part)) continue;
    if (opts.group !== undefined && groupOf(part) !== opts.group) continue;
    if (opts.material !== undefined && part.material !== opts.material) continue;
    const s = settings.get(part.material) ?? cutSettingsFor(project);
    const c = cutSize(part, s);
    rows.push({
      id: part.id, qty: 1, group: groupOf(part), name: part.name, material: part.material, materialName: material?.name ?? part.material, thickness: c.thickness,
      finishedLength: c.finishedLength, finishedWidth: c.finishedWidth, cutLength: c.cutLength, cutWidth: c.cutWidth,
      grain: partGrain(part, material, s), edges: c.bands,
      notes: [isShaped(part.shape) ? 'con forma especial' : '', rebateText(part)].filter(Boolean).join('; '),
    });
  }
  if (!opts.merge) return rows;

  const merged = new Map<string, { row: CutRow; names: Set<string>; groups: Set<string> }>();
  for (const row of rows) {
    // Las piezas con forma solo se juntan si la forma es idéntica.
    const part = project.parts.find((p) => p.id === row.id)!;
    const key = JSON.stringify([row.material, row.thickness, row.finishedLength, row.finishedWidth, row.cutLength, row.cutWidth, row.grain, row.edges, row.notes, isShaped(part.shape) ? part.shape : 0]);
    const hit = merged.get(key);
    if (hit) { hit.row.qty++; hit.names.add(row.name); hit.groups.add(row.group); } else merged.set(key, { row, names: new Set([row.name]), groups: new Set([row.group]) });
  }
  return [...merged.values()].map(({ row, names, groups }) => ({ ...row, name: [...names].join(', '), group: [...groups].filter(Boolean).join(', ') }));
}
