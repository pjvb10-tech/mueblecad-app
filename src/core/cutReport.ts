import type { Edges, Part, Project, Rebate, Vec3 } from './types';
import { bandSides, cutSettingsFor, cutSize, partBands, partGrain, setPartBand, stockFor, grainAlongX } from './cutSettings';
import { groupOf, nextId } from './furniture';
import { fitReason, isShaped, usableArea, type NestingResult, type SheetLoss, type UnplacedReason } from './nesting';
import { panelAxes } from './shapes';
import { isRotated, isSolid } from './solids';
import { cleanMm } from './units';

// ---------------------------------------------------------------- pérdidas

export interface CutTotals extends SheetLoss { material: string; name: string; sheets: number; offcutSheets: number }

/** Pérdidas por material y el total (m², metros y número de cortes). */
export function cutTotals(result: NestingResult): { rows: CutTotals[]; total: CutTotals } {
  const zero = (material: string, name: string): CutTotals => ({ material, name, sheets: 0, offcutSheets: 0, board: 0, pieces: 0, trim: 0, saw: 0, useful: 0, waste: 0, cuts: 0, cutMeters: 0 });
  const rows = new Map<string, CutTotals>();
  const total = zero('', 'Total');
  for (const s of result.sheets) {
    const row = rows.get(s.material.id) ?? zero(s.material.id, s.material.name);
    rows.set(s.material.id, row);
    for (const t of [row, total]) {
      if (s.stock?.offcut) t.offcutSheets++; else t.sheets++;
      for (const k of ['board', 'pieces', 'trim', 'saw', 'useful', 'waste', 'cuts', 'cutMeters'] as const) t[k] += s.loss[k];
    }
  }
  return { rows: [...rows.values()], total };
}

// ---------------------------------------------------------------- piezas que no caben

export interface SplitOption { along: 'largo' | 'ancho'; segments: number[]; label: string }
export interface MisfitPiece {
  partId: string; name: string; material: string;
  length: number; width: number; cutLength: number; cutWidth: number;
  reason: UnplacedReason;
  message: string;
  options: SplitOption[];
}

/** Reparte `total` en tramos iguales (a la décima de mm) de como máximo `max`. */
function equalSegments(total: number, max: number): number[] {
  const n = Math.ceil(total / max - 1e-9);
  for (const step of [1, 0.1]) {
    const base = Math.floor(total / n / step + 1e-9) * step;
    const extra = Math.round((total - base * n) / step);
    const segs = Array.from({ length: n }, (_, i) => cleanMm(base + (i < extra ? step : 0)));
    if (segs.every((s) => s <= max + 1e-6) && Math.abs(segs.reduce((a, b) => a + b, 0) - total) < 1e-6) return segs;
  }
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? cleanMm(total / n) : cleanMm(total - cleanMm(total / n) * (n - 1))));
}

/** Explica cada pieza que quedó sin ubicar y propone cómo dividirla en tramos. No cambia nada: dividir es decisión del usuario (splitPart). */
export function misfits(project: Project, result: NestingResult): MisfitPiece[] {
  return result.unplaced.flatMap((u): MisfitPiece[] => {
    const part = project.parts.find((p) => p.id === u.partId);
    const material = project.materials.find((m) => m.id === u.material);
    if (!part || !material) return [];
    const s = cutSettingsFor(project, material.id);
    const c = cutSize(part, s);
    const base = { partId: part.id, name: part.name, material: material.id, length: c.finishedLength, width: c.finishedWidth, cutLength: c.cutLength, cutWidth: c.cutWidth };
    if (c.cutLength <= 0 || c.cutWidth <= 0) return [{ ...base, reason: 'medida' as const, message: 'Queda sin medida al descontar el tapacanto o la holgura: revisa esos ajustes.', options: [] }];
    const reason = fitReason(project, part);
    if (reason === 'cantidad') return [{ ...base, reason, message: 'Cabe en la plancha, pero no quedan unidades: aumenta la cantidad disponible.', options: [] }];

    // Tramo terminado más largo que cabe en alguna plancha, partiendo a lo largo o a lo ancho.
    const grain = partGrain(part, material, s);
    let maxL = 0, maxW = 0;
    for (const x of stockFor(project, material)) {
      if (x.offcut || x.qty === 0) continue;
      const a = usableArea(x, s), gx = grainAlongX(x);
      const turns = grain === 'ancho' ? [gx] : grain === 'largo' || (!s.allowRotate && part.grain !== 'libre') ? [!gx] : [false, true];
      for (const r of turns) {
        const [along, across] = r ? [a.h, a.w] : [a.w, a.h];
        if (c.cutWidth <= across) maxL = Math.max(maxL, along - s.oversize);
        if (c.cutLength <= along) maxW = Math.max(maxW, across - s.oversize);
      }
    }
    const options: SplitOption[] = [];
    const offer = (along: 'largo' | 'ancho', total: number, max: number) => {
      if (max < 50 || total <= max) return;
      const eq = equalSegments(total, max);
      options.push({ along, segments: eq, label: `${eq.length} tramos iguales a lo ${along}` });
      const top = Math.floor(max), rest = cleanMm(total - top * (eq.length - 1));
      if (rest >= 100 && Math.abs(rest - eq[eq.length - 1]) > 1) options.push({ along, segments: [...Array(eq.length - 1).fill(top), rest], label: `${eq.length - 1} de plancha completa y un resto a lo ${along}` });
    };
    offer('largo', c.finishedLength, maxL);
    offer('ancho', c.finishedWidth, maxW);
    const message = reason === 'veta' ? 'Solo cabe girada: puedes dejarla con veta libre o dividirla.'
      : options.length ? 'Es más grande que la plancha útil: divídela en tramos y prevé cómo se unen.'
      : 'Es más grande que la plancha útil en largo y en ancho: cambia la medida de la pieza o de la plancha.';
    return [{ ...base, reason, message, options }];
  });
}

/**
 * Divide una pieza en tramos a pedido del usuario. El primero conserva el id; cada tramo queda en su sitio del 3D.
 * Los cantos y rebajes de los extremos van solo en el primer y el último tramo; las uniones quedan sin tapacanto.
 */
export function splitPart(project: Project, partId: string, along: 'largo' | 'ancho', segments: number[]): Part[] {
  const index = project.parts.findIndex((p) => p.id === partId);
  const part = project.parts[index];
  if (!part) throw new Error(`No existe la pieza ${partId}.`);
  if (isSolid(part)) throw new Error('Las formas sólidas no se cortan de planchas: no se pueden dividir aquí.');
  if (isRotated(part) || isShaped(part.shape)) throw new Error('Esta pieza está girada o tiene muescas, huecos o esquinas redondeadas: divídela a mano.');
  const { u, v } = panelAxes(part.size);
  const axis = along === 'largo' ? u : v;
  if (segments.length < 2 || segments.some((s) => !(s > 0) || !Number.isFinite(s))) throw new Error('Indica al menos dos tramos mayores que 0.');
  if (Math.abs(segments.reduce((a, b) => a + b, 0) - part.size[axis]) > 0.01) throw new Error(`Los tramos deben sumar ${part.size[axis]} mm.`);
  // Espesores solo para saber qué cantos existen (1 = marca) o cuánto miden si la pieza los trae.
  const sides = bandSides(part, partBands(part, 1));
  let at = part.position[axis];
  const out = segments.map((len, i): Part => {
    const size = [...part.size] as Vec3, position = [...part.position] as Vec3;
    size[axis] = len;
    position[axis] = cleanMm(at);
    at += len;
    const first = i === 0, last = i === segments.length - 1;
    const b = { ...sides };
    if (along === 'largo') { if (!first) b.u0 = 0; if (!last) b.u1 = 0; } else { if (!first) b.v0 = 0; if (!last) b.v1 = 0; }
    let rebates = part.rebates?.filter((r) => (along === 'largo' ? (r.edge !== 3 || first) && (r.edge !== 1 || last) : (r.edge !== 0 || first) && (r.edge !== 2 || last))).map((r) => ({ ...r }));
    // Si el tramo queda más corto que el ancho, su lado largo pasa a ser el otro: se giran cantos, rebajes y veta.
    const flip = panelAxes(size).u !== u;
    const bands = flip ? { l1: b.u0, l2: b.u1, a1: b.v0, a2: b.v1 } : { l1: b.v0, l2: b.v1, a1: b.u0, a2: b.u1 };
    if (flip) rebates = rebates?.map((r) => ({ ...r, edge: ([3, 2, 1, 0] as Rebate['edge'][])[r.edge] }));
    const { edges: _e, edgeBand, rebates: _r, shape, ...rest } = part;
    const p: Part = { ...rest, group: groupOf(part), id: first ? part.id : '', name: `${part.name} (tramo ${i + 1} de ${segments.length})`, size, position };
    const n = (a: number, z: number) => ((a > 0 ? 1 : 0) + (z > 0 ? 1 : 0)) as Edges['largo'];
    if (part.edges) p.edges = { largo: n(bands.l1, bands.l2), ancho: n(bands.a1, bands.a2) };
    if (typeof edgeBand === 'number') p.edgeBand = edgeBand;
    else if (edgeBand) setPartBand(p, bands);
    if (rebates?.length) p.rebates = rebates;
    if (shape && !flip) p.shape = shape;
    if (flip && (p.grain === 'largo' || p.grain === 'ancho')) p.grain = p.grain === 'largo' ? 'ancho' : 'largo';
    else if (flip && !p.grain && project.materials.find((m) => m.id === p.material)?.grain) p.grain = 'ancho';
    return p;
  });
  project.parts.splice(index, 1);
  out.forEach((p, i) => { if (!p.id) p.id = nextId(project); project.parts.splice(index + i, 0, p); });
  return out;
}
