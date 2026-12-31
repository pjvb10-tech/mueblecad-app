import { ShapeUtils, Vector2 } from 'three';
import { groupOf } from '../furniture';
import { decodeMesh, weldMesh } from '../mesh';
import { outline, panelAxes } from '../shapes';
import { formOf, isRotated, localAxes, resolveAxis, rotationMatrix, solidSpec, toWorld } from '../solids';
import type { Part, Project, Pt2, Vec3 } from '../types';

/** Piezas del proyecto como sólidos de caras planas (y cilindros exactos para STEP), en mm y con el eje vertical elegido. */

/** Cara plana: contorno y huecos como índices de vértice; vista desde fuera, el contorno es antihorario. */
export interface PlanarFace { outer: number[]; holes: number[][] }
/** Cilindro o tubo redondo exacto: base en `origin`, a lo largo de `dir`. */
export interface CylinderSpec { origin: Vec3; dir: Vec3; ref: Vec3; r: number; ri: number; h: number }
export interface ExportSolid {
  id: string; name: string; group: string; color: string; material: string;
  verts: Vec3[]; faces: PlanarFace[];
  cylinder?: CylinderSpec;
  /** La malla importada no es cerrada (no se puede escribir como sólido). */
  open?: boolean;
  mesh?: boolean;
}
export interface SolidsOptions { up?: 'y' | 'z'; ids?: string[]; /** Incluye los elementos comprados (lavamanos, barras…). */ purchased?: boolean }
export interface SolidsResult { solids: ExportSolid[]; warnings: string[] }

const signed = (p: Pt2[]): number => p.reduce((s, q, i) => { const n = p[(i + 1) % p.length]; return s + q[0] * n[1] - n[0] * q[1]; }, 0) / 2;
const oriented = (p: Pt2[], ccw: boolean): Pt2[] => (signed(p) > 0 === ccw ? p : [...p].reverse());
const uniq = (p: Pt2[]): Pt2[] => p.filter((q, i) => { const n = p[(i + 1) % p.length]; return Math.hypot(q[0] - n[0], q[1] - n[1]) > 1e-6; });

function extrude(outer: Pt2[], holes: Pt2[][], depth: number, map: (a: number, b: number, c: number) => Vec3, flip: boolean): { verts: Vec3[]; faces: PlanarFace[] } {
  const rings = [oriented(uniq(outer), true), ...holes.map((h) => oriented(uniq(h), false))].filter((r) => r.length >= 3);
  const verts: Vec3[] = [], faces: PlanarFace[] = [], bot: number[][] = [], top: number[][] = [];
  for (const r of rings) {
    const b = r.map(([x, y]) => verts.push(map(x, y, 0)) - 1), t = r.map(([x, y]) => verts.push(map(x, y, depth)) - 1);
    bot.push(b); top.push(t);
    for (let i = 0; i < r.length; i++) { const j = (i + 1) % r.length; faces.push({ outer: [b[i], b[j], t[j], t[i]], holes: [] }); }
  }
  faces.push({ outer: [...bot[0]].reverse(), holes: bot.slice(1).map((h) => [...h].reverse()) }, { outer: top[0], holes: top.slice(1) });
  return { verts, faces: flip ? faces.map((f) => ({ outer: [...f.outer].reverse(), holes: f.holes.map((h) => [...h].reverse()) })) : faces };
}

const isClosed = (faces: PlanarFace[]): boolean => {
  const seen = new Map<string, number>();
  for (const f of faces) for (const ring of [f.outer, ...f.holes]) ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length], k = `${a}_${b}`; seen.set(k, (seen.get(k) ?? 0) + 1); });
  for (const [k, n] of seen) { const [a, b] = k.split('_'); if (n !== 1 || seen.get(`${b}_${a}`) !== 1) return false; }
  return true;
};

export function partToSolid(part: Part, color: string, warnings: string[] = []): ExportSolid {
  const out: ExportSolid = { id: part.id, name: part.name, group: groupOf(part), color, material: part.material, verts: [], faces: [] };
  const form = formOf(part);
  if (form === 'mesh' && part.mesh) {
    const raw = decodeMesh(part.mesh), k = [0, 1, 2].map((i) => part.size[i] / part.mesh!.bbox[i]);
    const w = weldMesh(raw.positions, raw.indices, 1e-3);
    for (let i = 0; i < w.positions.length; i += 3) out.verts.push(toWorld(part, [w.positions[i] * k[0], w.positions[i + 1] * k[1], w.positions[i + 2] * k[2]]));
    for (let i = 0; i < w.indices.length; i += 3) { const [a, b, c] = [w.indices[i], w.indices[i + 1], w.indices[i + 2]]; if (a !== b && b !== c && a !== c) out.faces.push({ outer: [a, b, c], holes: [] }); }
    out.mesh = true;
    out.open = !isClosed(out.faces);
    return out;
  }
  if (form === 'box') {
    const { u, v, t } = panelAxes(part.size), o = outline(part.size, part.shape);
    const map = (a: number, b: number, c: number): Vec3 => { const p: Vec3 = [0, 0, 0]; p[u] = a; p[v] = b; p[t] = c; return toWorld(part, p); };
    const right = (v - u + 3) % 3 === 1; // (u, v, t) es permutación par: conserva la orientación
    Object.assign(out, extrude(o.outer, o.holes, part.size[t], map, !right));
    if (part.shape?.edgeRound) warnings.push(`«${part.name}»: el canto redondeado sale recto.`);
    if (part.rebates?.length) warnings.push(`«${part.name}»: el rebaje no se incluye en el sólido.`);
    return out;
  }
  const spec = solidSpec(part)!;
  const [ia, ib, ic] = localAxes(spec.axis);
  const map = (a: number, b: number, c: number): Vec3 => { const p: Vec3 = [0, 0, 0]; p[ia] = a; p[ib] = b; p[ic] = c; return toWorld(part, p); };
  if (spec.kind === 'extrude') {
    Object.assign(out, extrude(spec.outer, spec.holes, spec.sc, map, false));
    if (form === 'cylinder' && Math.abs(spec.sa - spec.sb) < 1e-6) {
      const unit = (i: number): Vec3 => { const e: Vec3 = [0, 0, 0]; e[i] = 1; if (!isRotated(part)) return e; const m = rotationMatrix(part); return [m[i], m[3 + i], m[6 + i]]; };
      out.cylinder = { origin: map(spec.sa / 2, spec.sb / 2, 0), dir: unit(resolveAxis(part)), ref: unit(ia), r: spec.sa / 2, ri: part.wall ? spec.sa / 2 - part.wall : 0, h: spec.sc };
    }
    return out;
  }
  // revolución: facetas planas
  const pr = spec.profile, N = spec.segments, axis = (p: Pt2): boolean => Math.abs(p[0]) < 1e-9;
  const ring = pr.map((p) => { if (axis(p)) { const i = out.verts.push(map(spec.sa / 2, spec.sb / 2, p[1])) - 1; return Array.from({ length: N }, () => i); } return Array.from({ length: N }, (_, k) => { const a = (2 * Math.PI * k) / N; return out.verts.push(map(spec.sa / 2 + p[0] * Math.cos(a), spec.sb / 2 + p[0] * Math.sin(a), p[1])) - 1; }); });
  for (let i = 0; i < pr.length; i++) {
    const j = (i + 1) % pr.length;
    if (axis(pr[i]) && axis(pr[j])) continue;
    for (let k = 0; k < N; k++) { const l = (k + 1) % N, f = [ring[i][k], ring[i][l], ring[j][l], ring[j][k]].filter((v, q, a) => a.indexOf(v) === q); out.faces.push({ outer: f, holes: [] }); }
  }
  return out;
}

export function projectSolids(project: Project, opts: SolidsOptions = {}): SolidsResult {
  const warnings: string[] = [], want = opts.ids && new Set(opts.ids);
  const mats = new Map(project.materials.map((m) => [m.id, m]));
  const parts = project.parts.filter((p) => (!want || want.has(p.id)) && (opts.purchased !== false || !mats.get(p.material)?.purchased));
  if (!parts.length) throw new Error('No hay piezas que exportar.');
  const solids = parts.map((p) => partToSolid(p, /^#[0-9a-f]{6}$/i.test(mats.get(p.material)?.color ?? '') ? mats.get(p.material)!.color.toLowerCase() : '#c8a878', warnings));
  if (opts.up === 'z') {
    const z = (p: Vec3): Vec3 => [p[0], -p[2], p[1]];
    for (const s of solids) { s.verts = s.verts.map(z); if (s.cylinder) s.cylinder = { ...s.cylinder, origin: z(s.cylinder.origin), dir: z(s.cylinder.dir), ref: z(s.cylinder.ref) }; }
  }
  return { solids, warnings };
}

/** Triángulos (índices de vértice) de las caras de un sólido, con sus huecos. */
export function triangulate(s: Pick<ExportSolid, 'verts' | 'faces'>): number[] {
  const out: number[] = [];
  for (const f of s.faces) {
    if (!f.holes.length && f.outer.length === 3) { out.push(...f.outer); continue; }
    const n = faceNormal(s.verts, f.outer);
    if (!f.holes.length && f.outer.length === 4) { out.push(f.outer[0], f.outer[1], f.outer[2], f.outer[0], f.outer[2], f.outer[3]); continue; }
    const k = [0, 1, 2].reduce((a, b) => (Math.abs(n[b]) > Math.abs(n[a]) ? b : a)), [i, j] = k === 0 ? [1, 2] : k === 1 ? [2, 0] : [0, 1], sg = n[k] < 0 ? -1 : 1;
    const flat = (r: number[]): Vector2[] => r.map((v) => new Vector2(s.verts[v][i] * sg, s.verts[v][j]));
    const all = [...f.outer, ...f.holes.flat()], P = [...flat(f.outer), ...f.holes.flatMap(flat)];
    for (const [a, b, c] of ShapeUtils.triangulateShape(flat(f.outer), f.holes.map(flat))) {
      const cr = (P[b].x - P[a].x) * (P[c].y - P[a].y) - (P[b].y - P[a].y) * (P[c].x - P[a].x);
      if (cr > 0) out.push(all[a], all[b], all[c]); else if (cr < 0) out.push(all[a], all[c], all[b]);
    }
  }
  return out;
}

/** Normal unitaria de un contorno (método de Newell). */
export function faceNormal(v: Vec3[], ring: number[]): Vec3 {
  const n: Vec3 = [0, 0, 0];
  for (let i = 0; i < ring.length; i++) { const a = v[ring[i]], b = v[ring[(i + 1) % ring.length]]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); }
  const l = Math.hypot(...n) || 1;
  return [n[0] / l, n[1] / l, n[2] / l];
}
