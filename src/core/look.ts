import type { Part, Vec3 } from './types';
import { groupOf } from './furniture';
import { boundsOf, isRotated, partBounds, partCenter, rotationMatrix, toWorld } from './solids';

/**
 * Vistas del mueble: abrir cajones y puertas, ver por dentro y despiece. Todo es presentación: aquí solo se leen piezas y se calcula
 * dónde DIBUJARLAS; nunca se cambia el proyecto. Ver docs/vistas-mueble.md.
 */

/** Cómo colocar una pieza al dibujarla: giro (radianes, alrededor del eje vertical que pasa por `pivot` = [x, z]) y después desplazamiento. */
export interface Pose { angle: number; pivot: [number, number]; shift: Vec3 }

/** Un cajón o una puerta que se abre, con todas sus piezas. */
export interface Openable {
  /** Estable entre versiones del proyecto (mueble + rótulo): el visor en vivo conserva lo que estaba abierto. */
  key: string;
  group: string;
  /** «cajón 1», «puerta izq»… */
  label: string;
  kind: 'drawer' | 'door';
  ids: string[];
  /** Piezas que tapan el interior: el frente del cajón o la puerta completa. */
  frontIds: string[];
  /** Hacia dónde mira el frente (horizontal, unitario). */
  dir: Vec3;
  /** Abierto del todo. */
  pose: Pose;
  /** Cuánto se abre con «Abrir todo»: en una cajonera, los de arriba salen menos para que se vean todos. */
  staggered: number;
}

const OPEN_ANGLE = (100 * Math.PI) / 180;
const SIDE = '(?:(?:izq|der|sup|inf|central|medio)[a-záéíóú]*\\.?|corredi[zs]a|corredera|deslizante)';
const KEY = `((?:\\s+(?:n[º°]\\s*)?(?:${SIDE}|[a-z]?\\d+)(?![\\wáéíóúñ]))*)`;
const DRAWER = new RegExp(`(?<![\\wáéíóúñ])caj[oó]n(?![\\wáéíóúñ])${KEY}`, 'i');
const DOOR = new RegExp(`(?<![\\wáéíóúñ])puerta(?![\\wáéíóúñ])${KEY}`, 'i');
/** Lo que está junto a la puerta pero no se mueve con ella. */
const FIXED = /(?<![\wáéíóúñ])(?:marco|jamba|dintel|riel|gu[ií]a|tope|sobre|bajo|corredera de)(?![\wáéíóúñ])/i;
const SLIDING = /corredi[zs]a|deslizante|puerta corredera/i;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const center = (parts: Part[]): Vec3 => { const b = boundsOf(parts); return [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2) as Vec3; };
/** Nombre sin el del mueble: un mueble «Cajón de noche» no convierte en cajón a su lateral. */
const ownName = (p: Part, group: string) => (p.name.toLowerCase().startsWith(group.toLowerCase()) ? p.name.slice(group.length) : p.name).trim();
const flat = (v: Vec3): Vec3 | null => { const n = Math.hypot(v[0], v[2]); return n < 0.7 ? null : [v[0] / n, 0, v[2] / n]; };

/** Normal (horizontal) de la cara grande de un tablero, con su giro; null si está acostado. El sentido se decide aparte. */
function panelNormal(p: Part): Vec3 | null {
  const t = p.size.indexOf(Math.min(...p.size));
  const m = isRotated(p) ? rotationMatrix(p) : null;
  return flat(m ? [m[t], m[3 + t], m[6 + t]] : ([0, 1, 2].map((i) => (i === t ? 1 : 0)) as Vec3));
}
const face = (p: Part) => { const s = [...p.size].sort((a, b) => b - a); return s[0] * s[1]; };
const biggest = (l: Part[]) => l.reduce((a, b) => (face(b) > face(a) ? b : a));
/** Extremos de unas piezas a lo largo de una dirección. */
function span(parts: Part[], d: Vec3): [number, number] {
  let a = Infinity, b = -Infinity;
  for (const p of parts) for (const x of [0, p.size[0]]) for (const y of [0, p.size[1]]) for (const z of [0, p.size[2]]) {
    const v = dot(toWorld(p, [x, y, z]), d);
    a = Math.min(a, v); b = Math.max(b, v);
  }
  return [a, b];
}
/** `n` apuntando desde `from` hacia `to`; null si están a la misma altura y no se puede saber. */
function towards(n: Vec3 | null, from: Vec3 | null, to: Vec3): Vec3 | null {
  if (!n || !from) return null;
  const d = dot(n, sub(to, from));
  return Math.abs(d) < 5 ? null : d > 0 ? n : (n.map((v) => -v || 0) as Vec3);
}

interface Leaf { group: string; label: string; kind: 'drawer' | 'door'; parts: Part[]; front: Part | null }

/** Reúne las piezas de cada cajón y de cada puerta según su nombre. */
function leavesOf(group: string, parts: Part[]): Leaf[] {
  const drawers = new Map<string, Part[]>(), doors = new Map<string, { bare: Part[]; rest: Part[] }>();
  for (const p of parts) {
    const name = ownName(p, group), d = DRAWER.exec(name), q = d ? null : DOOR.exec(name);
    if (d) {
      const k = `cajón${d[1].toLowerCase().replace(/\s+/g, ' ')}`;
      drawers.set(k, [...(drawers.get(k) ?? []), p]);
    } else if (q && !FIXED.test(name)) {
      const k = `puerta${q[1].toLowerCase().replace(/\s+/g, ' ')}`, e = doors.get(k) ?? { bare: [], rest: [] };
      (name.slice(q.index + q[0].length).trim() ? e.rest : e.bare).push(p);
      doors.set(k, e);
    }
  }
  const out: Leaf[] = [];
  for (const [label, l] of drawers) out.push({ group, label, kind: 'drawer', parts: l, front: l.find((p) => /frente/i.test(p.name)) ?? null });
  for (const [label, { bare, rest }] of doors) {
    // varias piezas llamadas igual son varias hojas; una hoja armada con listones y tablas («puerta tabla 1»…) es una sola
    const leaves = bare.length ? bare.map((p) => [p]) : [rest];
    if (bare.length) for (const p of rest) {
      const c = partCenter(p), near = (l: Part[]) => { const q = partCenter(l[0]); return Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]); };
      leaves.reduce((a, b) => (near(b) < near(a) ? b : a)).push(p);
    }
    leaves.forEach((l, i) => out.push({ group, label: leaves.length > 1 ? `${label} (${i + 1})` : label, kind: 'door', parts: l, front: biggest(l) }));
  }
  return out;
}

/** Cajones y puertas del proyecto, con el movimiento que los abre. Lo que no tiene un frente vertical reconocible se deja quieto. */
export function findOpenables(parts: Part[]): Openable[] {
  const groups = new Map<string, Part[]>();
  for (const p of parts) { const g = groupOf(p); const l = groups.get(g); if (l) l.push(p); else groups.set(g, [p]); }
  const out: Openable[] = [];
  for (const [group, all] of groups) {
    const leaves = leavesOf(group, all);
    if (!leaves.length) continue;
    const moving = new Set(leaves.flatMap((l) => l.parts)), still = all.filter((p) => !moving.has(p));
    const body = still.length ? center(still) : null;
    const dirs = new Map<Leaf, Vec3>();
    for (const l of leaves) {
      if (!l.front) continue;
      const n = panelNormal(l.front), rest = l.parts.filter((p) => p !== l.front), c = partCenter(l.front);
      // el frente queda por delante de la caja del cajón (esté pegada o separada de él) y del cuerpo del mueble
      const d = (l.kind === 'drawer' && rest.length ? towards(n, center(rest), c) : null) ?? towards(n, body, c);
      if (d) dirs.set(l, d);
    }
    // sin frente propio, o sin forma de saberlo: como los demás frentes del mueble; si no hay, de espaldas a su fondo
    const back = still.filter((p) => /fondo|trasera|respaldo/i.test(ownName(p, group)) && panelNormal(p) && Math.min(...p.size) < 40);
    const common = [...dirs.values()][0] ?? (back.length && body ? towards(panelNormal(biggest(back)), partCenter(biggest(back)), body) : null);
    const mine: Openable[] = [];
    for (const l of leaves) {
      let dir = dirs.get(l) ?? null;
      if (!dir) {
        const n = l.front && panelNormal(l.front);
        if (l.front && !n) continue; // tapa abatible: ni sale ni gira hacia un lado
        dir = n ? (common && Math.abs(dot(n, common)) > 0.7 ? (dot(n, common) > 0 ? n : (n.map((v) => -v || 0) as Vec3)) : n) : common ?? [0, 0, 1];
      }
      const pose: Pose = { angle: 0, pivot: [0, 0], shift: [0, 0, 0] };
      if (l.kind === 'drawer') {
        const box = l.parts.filter((p) => p !== l.front), [a, b] = span(box.length ? box : all, dir);
        const out = Math.max(100, (b - a) * (box.length ? 0.9 : 0.6));
        pose.shift = dir.map((v) => v * out || 0) as Vec3;
      }
      mine.push({
        key: `${group}|${l.label}`, group, label: l.label, kind: l.kind, ids: l.parts.map((p) => p.id), dir, pose, staggered: 1,
        frontIds: l.kind === 'door' ? l.parts.map((p) => p.id) : l.front ? [l.front.id] : [],
      });
    }
    const byId = new Map(all.map((p) => [p.id, p])), partsOf = (o: Openable) => o.ids.map((id) => byId.get(id)!);
    hinge(mine.filter((o) => o.kind === 'door'), partsOf);
    stagger(mine.filter((o) => o.kind === 'drawer'), partsOf);
    out.push(...mine);
  }
  return out;
}

/** Elige el lado de las bisagras: de a pares se abren hacia afuera; una sola, a la izquierda, salvo que diga «der» o quede en la esquina de un esquinero. */
function hinge(doors: Openable[], partsOf: (o: Openable) => Part[]) {
  const info = doors.map((o) => {
    const across: Vec3 = [o.dir[2], 0, -o.dir[0]]; // hacia la derecha de quien mira el frente
    const parts = partsOf(o), b = boundsOf(parts);
    return { o, across, parts, w: span(parts, across), d: span(parts, o.dir), y: [b.min[1], b.max[1]] };
  }).sort((p, q) => p.w[0] - q.w[0]);
  const left = new Set(info);
  while (left.size) {
    const row = [left.values().next().value!];
    left.delete(row[0]);
    for (const q of left) {
      const last = row[row.length - 1], hy = Math.min(last.y[1], q.y[1]) - Math.max(last.y[0], q.y[0]);
      if (dot(last.o.dir, q.o.dir) < 0.99 || Math.abs(last.d[1] - q.d[1]) > 60 || hy < 0.5 * Math.min(last.y[1] - last.y[0], q.y[1] - q.y[0]) || q.w[0] - last.w[1] > 100 || q.w[0] < last.w[0] + 10) continue;
      row.push(q); left.delete(q);
    }
    row.forEach((r, i) => {
      const { o, across, w, d } = r;
      let right = i % 2 === 1 || (i > 0 && i === row.length - 1);
      const corner = info.filter((q) => Math.abs(dot(q.o.dir, o.dir)) < 0.7);
      if (row.length === 1 && corner.length) { const c = center(corner.flatMap((q) => q.parts)); right = dot(c, across) < (w[0] + w[1]) / 2; }
      if (/\bizq/.test(o.label)) right = false; else if (/\bder/.test(o.label)) right = true;
      if (r.parts.some((p) => SLIDING.test(p.name))) {
        const s = (w[1] - w[0]) * 0.95 * (row.length === 1 || i < row.length / 2 ? 1 : -1);
        o.pose.shift = across.map((v, k) => v * s + o.dir[k] * (d[1] - d[0] + 4) || 0) as Vec3; // pasa por delante de la hoja vecina
        return;
      }
      // gira sobre la arista de su cara exterior: al abrirse no invade el mueble de al lado
      const e = right ? w[1] : w[0];
      o.pose.pivot = [across[0] * e + o.dir[0] * d[1], across[2] * e + o.dir[2] * d[1]];
      o.pose.angle = right ? OPEN_ANGLE : -OPEN_ANGLE;
    });
  }
}

function stagger(drawers: Openable[], partsOf: (o: Openable) => Part[]) {
  const info = drawers.map((o) => { const a: Vec3 = [o.dir[2], 0, -o.dir[0]], parts = partsOf(o); return { o, y: partBounds(parts[0]).min[1], w: span(parts, a) }; });
  for (const r of info) {
    const col = info.filter((q) => dot(q.o.dir, r.o.dir) > 0.99 && Math.min(q.w[1], r.w[1]) - Math.max(q.w[0], r.w[0]) > 0.5 * (r.w[1] - r.w[0]));
    if (col.length > 1) r.o.staggered = 1 - (0.6 * col.filter((q) => q.y < r.y).length) / (col.length - 1);
  }
}

/** La pose a medio abrir. */
export const partway = (p: Pose, f: number): Pose => ({ angle: p.angle * f, pivot: p.pivot, shift: p.shift.map((v) => v * f) as Vec3 });

/** Aplica una pose a un punto (el visor usa la matriz equivalente). */
export function posePoint(p: Pose, v: Vec3): Vec3 {
  const [px, pz] = p.pivot, x = v[0] - px, z = v[2] - pz, c = Math.cos(p.angle), s = Math.sin(p.angle);
  return [px + c * x + s * z + p.shift[0], v[1] + p.shift[1], pz - s * x + c * z + p.shift[2]];
}

/** Separación máxima del despiece respecto de las distancias reales entre piezas. */
export const MAX_SPREAD = 0.9;

/**
 * Desplazamientos del despiece con `k` de 0 a 1: cada pieza se aleja del centro de su mueble en proporción a su distancia, y sube desde la
 * base para no hundirse en el piso. `spreadGroups` aleja además los muebles entre sí, para que los contiguos no se crucen (sin muros alrededor).
 */
export function explodeShifts(parts: Part[], k: number, spreadGroups: boolean): Map<string, Vec3> {
  const s = Math.min(1, Math.max(0, k)) * MAX_SPREAD, out = new Map<string, Vec3>();
  if (!s || !parts.length) return out;
  const groups = new Map<string, Part[]>();
  for (const p of parts) { const g = spreadGroups ? '' : groupOf(p); const l = groups.get(g); if (l) l.push(p); else groups.set(g, [p]); }
  for (const l of groups.values()) {
    const b = boundsOf(l), o: Vec3 = [(b.min[0] + b.max[0]) / 2, b.min[1], (b.min[2] + b.max[2]) / 2];
    for (const p of l) {
      const q = partBounds(p);
      // en altura cuenta la cara de abajo: la base no se levanta del piso
      out.set(p.id, [(partCenter(p)[0] - o[0]) * s, (q.min[1] - o[1]) * s, (partCenter(p)[2] - o[2]) * s]);
    }
  }
  return out;
}

/** Piezas que tapan el interior: frentes de cajón, puertas y otros frentes verticales delgados. */
export function frontIds(parts: Part[], openables: Openable[]): Set<string> {
  const out = new Set(openables.flatMap((o) => o.frontIds));
  for (const p of parts) if (/(?<![\wáéíóúñ])frente(?![\wáéíóúñ])/i.test(ownName(p, groupOf(p))) && Math.min(...p.size) < 40 && panelNormal(p)) out.add(p.id);
  return out;
}
