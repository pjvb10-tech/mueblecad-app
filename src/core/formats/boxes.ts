import { groupOf, nextId } from '../furniture';
import { cleanMesh, decodeMesh, encodeMesh, weldMesh } from '../mesh';
import { rotationMatrix, toWorld } from '../solids';
import type { Material, Part, Project, Vec3 } from '../types';

/**
 * Reconoce tableros (paralelepípedos rectos) dentro de las mallas importadas y los convierte en piezas de verdad, que entran en la lista
 * de cortes y en las planchas. La detección solo propone: nada cambia hasta llamar a `convertBoxes` con lo que eligió el usuario.
 */

/** 'caja': las seis caras completas. 'recortes': cabe en una caja pero le faltan zonas o tiene huecos, muescas o ranuras. */
export type BoxKind = 'caja' | 'recortes';
export interface BoxCandidate {
  /** Clave estable: id de la malla + número de cuerpo dentro de ella. */
  key: string;
  partId: string;
  body: number;
  name: string;
  group: string;
  kind: BoxKind;
  size: Vec3; position: Vec3; rot: Vec3;
  /** Lado menor (mm). */
  thickness: number;
  /** Volumen del cuerpo respecto de su caja (1 = maciza). */
  fill: number;
  /** Material sugerido del proyecto con ese espesor, si lo hay. */
  material?: string;
  /** Motivo por el que conviene revisarla. */
  note?: string;
}
export interface BoxScan { candidates: BoxCandidate[]; /** Cuerpos que no son cajas, por malla. */ rejected: { partId: string; name: string; bodies: number }[] }

/** Diferencia máxima (mm) entre el espesor medido y el del material para sugerirlo. */
const THICK_TOL = 0.6;
/** Por encima de este espesor no parece un tablero. */
const MAX_BOARD = 60;
type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

interface Body { pos: number[]; idx: number[] }

/** Cuerpos conexos de la malla de una pieza, en mm del marco de la caja (sin el giro de la pieza). */
export function meshBodies(part: Part): Body[] {
  const raw = decodeMesh(part.mesh!), k = [0, 1, 2].map((i) => part.size[i] / part.mesh!.bbox[i]);
  const pos = Array.from(raw.positions, (v, i) => v * k[i % 3]);
  const w = weldMesh(pos, raw.indices, 0.02), m = cleanMesh(w.positions, w.indices);
  const parent = Array.from({ length: m.positions.length / 3 }, (_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  for (let i = 0; i < m.indices.length; i += 3) { const a = find(m.indices[i]); parent[find(m.indices[i + 1])] = a; parent[find(m.indices[i + 2])] = a; }
  const by = new Map<number, number[]>();
  for (let i = 0; i < m.indices.length; i += 3) { const r = find(m.indices[i]); (by.get(r) ?? by.set(r, []).get(r)!).push(m.indices[i], m.indices[i + 1], m.indices[i + 2]); }
  return [...by.values()].flatMap(splitTouching).map((idx) => { const c = cleanMesh(m.positions, idx); return { pos: c.positions, idx: c.indices }; });
}

/**
 * Dos tableros que se tocan comparten vértices al soldar (típico de un STL, que no separa objetos). Si uniendo solo los triángulos que
 * comparten una arista entre exactamente dos salen cuerpos cerrados, son piezas distintas; si no, se deja el conjunto entero.
 */
function splitTouching(idx: number[]): number[][] {
  const edges = new Map<string, number[]>(), n = idx.length / 3;
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) { const a = idx[t * 3 + k], b = idx[t * 3 + ((k + 1) % 3)], e = a < b ? `${a}_${b}` : `${b}_${a}`; (edges.get(e) ?? edges.set(e, []).get(e)!).push(t); }
  const up = Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (const l of edges.values()) if (l.length === 2) up[root(l[1])] = root(l[0]);
  const parts = new Map<number, number[]>();
  for (let t = 0; t < n; t++) { const r = root(t); (parts.get(r) ?? parts.set(r, []).get(r)!).push(t); }
  if (parts.size < 2) return [idx];
  for (const l of edges.values()) { const c = new Map<number, number>(); for (const t of l) c.set(root(t), (c.get(root(t)) ?? 0) + 1); for (const v of c.values()) if (v !== 2) return [idx]; }
  return [...parts.values()].map((ts) => ts.flatMap((t) => [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]]));
}

interface Fit { axes: [V, V, V]; min: V; max: V; kind: BoxKind; fill: number }

/** Ajusta una caja a un cuerpo, o null si alguna cara importante no es paralela a tres direcciones perpendiculares. */
export function fitBox(b: Body): Fit | null {
  const P = (i: number): V => [b.pos[i * 3], b.pos[i * 3 + 1], b.pos[i * 3 + 2]];
  // direcciones de cara por área
  const buckets = new Map<string, { n: V; area: number }>();
  let total = 0;
  const seen = new Set<string>();
  const tris: { a: V; n: V; area: number }[] = [];
  let vol = 0;
  const ref = P(b.idx[0]);
  for (let i = 0; i < b.idx.length; i += 3) {
    const key = [b.idx[i], b.idx[i + 1], b.idx[i + 2]].sort((x, y) => x - y).join('_');
    if (seen.has(key)) continue; // cara doble (delante y detrás)
    seen.add(key);
    const p = P(b.idx[i]), q = P(b.idx[i + 1]), r = P(b.idx[i + 2]), c = cross(sub(q, p), sub(r, p)), l = Math.hypot(...c);
    if (l < 1e-9) continue;
    vol += dot(sub(p, ref), c) / 6;
    const n: V = [c[0] / l, c[1] / l, c[2] / l], area = l / 2;
    tris.push({ a: p, n, area }); total += area;
    const g = n[0] < -1e-4 || (Math.abs(n[0]) <= 1e-4 && (n[1] < -1e-4 || (Math.abs(n[1]) <= 1e-4 && n[2] < 0))) ? -1 : 1;
    const bk = `${Math.round(n[0] * g * 1e3)}_${Math.round(n[1] * g * 1e3)}_${Math.round(n[2] * g * 1e3)}`, d = buckets.get(bk);
    if (d) d.area += area; else buckets.set(bk, { n, area });
  }
  if (tris.length < 12) return null; // una caja cerrada tiene al menos 12 triángulos
  const dirs = [...buckets.values()].sort((x, y) => y.area - x.area);
  if (dirs[0].area < 0.2 * total) return null; // sin cara dominante: no es un tablero
  const e1 = dirs[0].n, d2 = dirs.find((d) => Math.abs(dot(d.n, e1)) < 1e-3);
  if (!d2) return null;
  let e2 = d2.n;
  { const k = dot(e2, e1), v: V = [e2[0] - k * e1[0], e2[1] - k * e1[1], e2[2] - k * e1[2]], l = Math.hypot(...v); e2 = [v[0] / l, v[1] / l, v[2] / l]; }
  const e3 = cross(e1, e2), axes: [V, V, V] = [e1, e2, e3];
  const min: V = [Infinity, Infinity, Infinity], max: V = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < b.pos.length / 3; i++) for (let k = 0; k < 3; k++) { const t = dot(P(i), axes[k]); min[k] = Math.min(min[k], t); max[k] = Math.max(max[k], t); }
  const s = [0, 1, 2].map((k) => max[k] - min[k]);
  if (s.some((v) => v < 0.1)) return null;
  // área sobre cada uno de los seis planos exteriores y resto
  const side = [0, 0, 0, 0, 0, 0], tol = 0.05;
  let other = 0;
  for (const t of tris) {
    const k = axes.findIndex((e) => Math.abs(dot(t.n, e)) > 0.99999);
    const h = k < 0 ? NaN : dot(t.a, axes[k]);
    if (k >= 0 && Math.abs(h - min[k]) < tol) side[k * 2] += t.area; else if (k >= 0 && Math.abs(h - max[k]) < tol) side[k * 2 + 1] += t.area; else other += t.area;
  }
  const want = [s[1] * s[2], s[1] * s[2], s[0] * s[2], s[0] * s[2], s[0] * s[1], s[0] * s[1]];
  const cover = side.map((v, i) => v / want[i]);
  const full = (dup: number): boolean => cover.every((c) => Math.abs(c - dup) < 0.005 * dup) && other < 0.002 * total;
  if (full(1) || full(2)) return { axes, min, max, kind: 'caja', fill: 1 };
  // tablero con recortes: las dos caras grandes ocupan buena parte de su plano y el cuerpo llena casi toda la caja
  const fill = Math.abs(vol) / (s[0] * s[1] * s[2]);
  const thin = s.indexOf(Math.min(...s));
  if (cover[thin * 2] > 0.5 && cover[thin * 2 + 1] > 0.5 && fill > 0.5 && fill <= 1.001) return { axes, min, max, kind: 'recortes', fill };
  return null;
}

/** Tamaño, posición y giros (R = Rz·Ry·Rx) de una caja, eligiendo la orientación con menos giro. */
export function boxPlacement(part: Pick<Part, 'position' | 'size' | 'rotX' | 'rotY' | 'rotZ'>, f: Pick<Fit, 'axes' | 'min' | 'max'>): { size: Vec3; position: Vec3; rot: Vec3 } {
  const m = rotationMatrix(part);
  const W = f.axes.map((e): V => [0, 1, 2].map((r) => m[r * 3] * e[0] + m[r * 3 + 1] * e[1] + m[r * 3 + 2] * e[2]) as V);
  const local = [0, 1, 2].map((r) => f.axes.reduce((s, e, k) => s + (e[r] * (f.min[k] + f.max[k])) / 2, 0)) as Vec3;
  const c = toWorld(part, local);
  let best: { order: number[]; score: number } = { order: [0, 1, 2], score: -Infinity };
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) { const score = order.reduce((s, k, i) => s + Math.abs(W[k][i]), 0); if (score > best.score + 1e-9) best = { order, score }; }
  const col = best.order.map((k, i): V => (W[k][i] < 0 ? [-W[k][0], -W[k][1], -W[k][2]] : W[k]));
  if (dot(cross(col[0], col[1]), col[2]) < 0) { // una caja es simétrica: basta con invertir el eje menos alineado
    let j = 0;
    for (let i = 1; i < 3; i++) if (Math.abs(col[i][i]) < Math.abs(col[j][j])) j = i;
    col[j] = [-col[j][0], -col[j][1], -col[j][2]];
  }
  const R = (r: number, k: number): number => col[k][r], deg = 180 / Math.PI;
  const ry = Math.asin(Math.max(-1, Math.min(1, -R(2, 0))));
  const gimbal = Math.abs(R(2, 0)) > 1 - 1e-9;
  const rx = gimbal ? Math.atan2(-R(1, 2), R(1, 1)) : Math.atan2(R(2, 1), R(2, 2)), rz = gimbal ? 0 : Math.atan2(R(1, 0), R(0, 0));
  const tidy = (a: number): number => { const v = Math.round(a * deg * 1e4) / 1e4, n = Math.round(v / 90) * 90; return Math.abs(v - n) < 0.02 ? n : v; };
  let rot = [rx, ry, rz].map(tidy) as Vec3;
  if (rot.every((v) => Math.abs(v) % 180 === 0)) rot = [0, 0, 0]; // media vuelta de una caja = la misma caja
  const r2 = (v: number): number => Math.round(v * 100) / 100;
  const size = best.order.map((k) => r2(f.max[k] - f.min[k])) as Vec3;
  return { size, rot, position: [0, 1, 2].map((i) => r2(c[i] - size[i] / 2)) as Vec3 };
}

export function suggestMaterial(materials: Material[], thickness: number): string | undefined {
  return materials.filter((m) => !m.purchased && Math.abs(m.thickness - thickness) <= THICK_TOL).sort((a, b) => Math.abs(a.thickness - thickness) - Math.abs(b.thickness - thickness))[0]?.id;
}

const MAX_SCAN = 60_000;
/** Busca tableros en las mallas del proyecto (todas, o las de `ids`). No modifica nada. */
export function scanBoxes(project: Pick<Project, 'parts' | 'materials'>, ids?: string[]): BoxScan {
  const want = ids && new Set(ids), out: BoxScan = { candidates: [], rejected: [] };
  for (const part of project.parts) {
    if (part.form !== 'mesh' || !part.mesh || (want && !want.has(part.id))) continue;
    if (part.mesh.triangles > MAX_SCAN) { out.rejected.push({ partId: part.id, name: part.name, bodies: 1 }); continue; }
    const bodies = meshBodies(part);
    let bad = 0;
    bodies.forEach((b, i) => {
      const f = fitBox(b);
      if (!f) { bad++; return; }
      const p = boxPlacement(part, f), thickness = Math.min(...p.size);
      const material = suggestMaterial(project.materials, thickness);
      const notes = [
        ...(f.kind === 'recortes' ? [`tiene recortes, huecos o ranuras (llena el ${Math.round(f.fill * 100)} % de su caja): se convertiría en un tablero completo, sin ellos`] : []),
        ...(thickness > MAX_BOARD ? [`mide ${thickness} mm de grueso: no parece un tablero`] : material ? [] : [`no hay ningún material de ${thickness} mm`]),
      ];
      out.candidates.push({ key: `${part.id}#${i}`, partId: part.id, body: i, name: bodies.length > 1 ? `${part.name} ${i + 1}` : part.name, group: groupOf(part), kind: f.kind, ...p, thickness, fill: f.fill, ...(material ? { material } : {}), ...(notes.length ? { note: notes.join('; ') } : {}) });
    });
    if (bad) out.rejected.push({ partId: part.id, name: part.name, bodies: bad });
  }
  return out;
}

export interface BoxChoice { key: string; material: string; name?: string }
/** Convierte los tableros elegidos en piezas. Lo que no se eligió de cada malla sigue siendo malla. Modifica `project`. */
export function convertBoxes(project: Project, choices: BoxChoice[]): { added: string[]; removed: string[]; kept: string[] } {
  const byPart = new Map<string, Map<number, BoxChoice>>();
  for (const c of choices) {
    const [id, n] = c.key.split('#');
    if (!project.materials.some((m) => m.id === c.material && !m.purchased)) throw new Error(`El material "${c.material}" no existe o es un elemento comprado: elige una plancha.`);
    (byPart.get(id) ?? byPart.set(id, new Map()).get(id)!).set(Number(n), c);
  }
  const added: string[] = [], removed: string[] = [], kept: string[] = [];
  for (const [id, picks] of byPart) {
    const part = project.parts.find((p) => p.id === id);
    if (!part?.mesh) throw new Error(`La malla "${id}" ya no existe: vuelve a buscar los tableros.`);
    const bodies = meshBodies(part), rest: Body[] = [], group = groupOf(part), fresh: Part[] = [];
    bodies.forEach((b, i) => {
      const c = picks.get(i), f = c && fitBox(b);
      if (!c) { rest.push(b); return; }
      if (!f) throw new Error(`El cuerpo ${i + 1} de «${part.name}» ya no es una caja: vuelve a buscar los tableros.`);
      const { size, position, rot } = boxPlacement(part, f);
      fresh.push({ id: '', name: c.name ?? (bodies.length > 1 ? `${part.name} ${i + 1}` : part.name), size, position, ...(rot[0] ? { rotX: rot[0] } : {}), ...(rot[1] ? { rotY: rot[1] } : {}), ...(rot[2] ? { rotZ: rot[2] } : {}), material: c.material, group, ...(part.layer ? { layer: part.layer } : {}) });
    });
    if (rest.length) {
      const pos: number[] = [], idx: number[] = [];
      for (const b of rest) { const base = pos.length / 3; for (const v of b.pos) pos.push(v); for (const v of b.idx) idx.push(base + v); }
      const { mesh, min } = encodeMesh(pos, idx);
      // el centro (punto de giro) cambia con la caja: se recoloca para que nada se mueva
      const c = toWorld(part, [0, 1, 2].map((k) => min[k] + mesh.bbox[k] / 2) as Vec3);
      part.mesh = mesh; part.size = [...mesh.bbox] as Vec3; part.position = [0, 1, 2].map((k) => c[k] - mesh.bbox[k] / 2) as Vec3;
      kept.push(id);
    } else { project.parts.splice(project.parts.indexOf(part), 1); removed.push(id); }
    for (const p of fresh) { p.id = nextId(project); project.parts.push(p); added.push(p.id); }
  }
  return { added, removed, kept };
}
