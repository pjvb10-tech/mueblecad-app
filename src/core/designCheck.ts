import type { Part, Project, Vec3 } from './types';
import { hingeFor, minGapOf, slideFor, slideLength } from './fittings';
import { groupOf } from './furniture';
import { findOpenables, type Openable } from './look';
import { panelAxes } from './shapes';
import { boundsOf, formOf, isRotated, isSolid, partBounds, rotationMatrix, toWorld } from './solids';
import { fmtMm } from './units';

/**
 * Revisión del diseño antes de cortar. Solo lee el proyecto: no lo cambia ni impide nada. Prefiere callar a molestar: lo que se encaja a
 * propósito (fondos delgados, rebajes, fondo del cajón entre sus lados) no se informa. Ver docs/fabricacion.md.
 */
export type Severity = 'error' | 'aviso' | 'dato';
export type CheckCode = 'choque' | 'suelta' | 'cajon-separado' | 'cajon-abierto-atras' | 'cajon-no-sale' | 'puerta-no-abre' | 'puerta-sin-bisagra' | 'cielo' | 'muro' | 'fuera' | 'sin-apoyo' | 'herraje' | 'sin-herraje';
export interface Finding {
  code: CheckCode;
  severity: Severity;
  /** Mueble al que se refiere; '' = varios (están en `groups`). */
  furniture: string;
  /** Muebles que tienen el problema. */
  groups: string[];
  /** Ids de las piezas involucradas; la primera es la principal. */
  parts: string[];
  title: string;
  detail: string;
  /** Qué hacer. */
  fix: string;
}
export interface DesignCheck { findings: Finding[]; errors: number; warnings: number; notes: number; /** Lo que esta revisión no mira en este proyecto. */ limits: string[] }

const TOL = 0.5; // cruces menores son ruido de medidas
const TOUCH = 3; // separación que todavía cuenta como contacto
const THIN = 6; // fondos

interface Cell { min: Vec3; max: Vec3; obb?: { c: Vec3; ax: Vec3[]; h: Vec3 } }
interface Item { p: Part; group: string; name: string; min: Vec3; max: Vec3; cells: Cell[]; thin: boolean; bought: boolean; round: boolean }

const skewed = (o: Openable) => Math.abs(o.dir[0]) <= 0.99 && Math.abs(o.dir[2]) <= 0.99;
const mm = (v: number) => `${fmtMm(Math.round(v * 10) / 10)} mm`;
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

type Rect = [number, number, number, number];
const cutRect = (r: Rect, h: Rect): Rect[] => {
  const x0 = Math.max(r[0], h[0]), y0 = Math.max(r[1], h[1]), x1 = Math.min(r[2], h[2]), y1 = Math.min(r[3], h[3]);
  if (x1 <= x0 || y1 <= y0) return [r];
  return ([[r[0], r[1], r[2], y0], [r[0], y1, r[2], r[3]], [r[0], y0, x0, y1], [x1, y0, r[2], y1]] as Rect[]).filter((q) => q[2] - q[0] > TOL && q[3] - q[1] > TOL);
};

/** Cajas que ocupa de verdad una pieza: sin su muesca ni sus huecos. */
function cellsOf(p: Part): Cell[] {
  const { u, v, t } = panelAxes(p.size), sh = isSolid(p) ? undefined : p.shape, L = p.size[u], W = p.size[v];
  let rects: Rect[] = [[0, 0, L, W]];
  const n = sh?.notch;
  if (n) rects = rects.flatMap((r) => cutRect(r, [n.corner === 1 || n.corner === 2 ? L - n.w : 0, n.corner >= 2 ? W - n.h : 0, n.corner === 1 || n.corner === 2 ? L : n.w, n.corner >= 2 ? W : n.h]));
  for (const h of sh?.holes ?? []) rects = rects.flatMap((r) => cutRect(r, [h.x, h.y, h.x + h.w, h.y + h.h]));
  const m = isRotated(p) ? rotationMatrix(p) : null;
  return rects.map((r) => {
    const lo: Vec3 = [0, 0, 0], hi: Vec3 = [0, 0, 0];
    lo[u] = r[0]; hi[u] = r[2]; lo[v] = r[1]; hi[v] = r[3]; hi[t] = p.size[t];
    if (!m) return { min: lo.map((x, i) => x + p.position[i]) as Vec3, max: hi.map((x, i) => x + p.position[i]) as Vec3 };
    const c = toWorld(p, lo.map((x, i) => (x + hi[i]) / 2) as Vec3), h = lo.map((x, i) => (hi[i] - x) / 2) as Vec3;
    const ax = [0, 1, 2].map((k) => [m[k], m[3 + k], m[6 + k]] as Vec3);
    const e = [0, 1, 2].map((i) => ax.reduce((s, a, k) => s + Math.abs(a[i]) * h[k], 0));
    return { min: c.map((x, i) => x - e[i]) as Vec3, max: c.map((x, i) => x + e[i]) as Vec3, obb: { c, ax, h } };
  });
}
const obbOf = (c: Cell) => c.obb ?? { c: [0, 1, 2].map((i) => (c.min[i] + c.max[i]) / 2) as Vec3, h: [0, 1, 2].map((i) => (c.max[i] - c.min[i]) / 2) as Vec3, ax: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[] };

/** Cuánto se cruzan dos cajas (mm); negativo o cero = separadas. */
function depth(a: Cell, b: Cell): number {
  let d = Infinity;
  for (let i = 0; i < 3; i++) d = Math.min(d, Math.min(a.max[i], b.max[i]) - Math.max(a.min[i], b.min[i]));
  if (d <= 0 || (!a.obb && !b.obb)) return d;
  const p = obbOf(a), q = obbOf(b), to = p.c.map((v, i) => q.c[i] - v) as Vec3;
  for (const raw of [...p.ax, ...q.ax, ...p.ax.flatMap((x) => q.ax.map((y) => cross(x, y)))]) {
    const n = Math.hypot(...raw);
    if (n < 1e-6) continue;
    const x = raw.map((k) => k / n) as Vec3, r = (o: typeof p) => o.ax.reduce((s, y, k) => s + Math.abs(dot(x, y)) * o.h[k], 0);
    d = Math.min(d, r(p) + r(q) - Math.abs(dot(x, to)));
    if (d <= 0) return d;
  }
  return d;
}
const overlap = (a: Item, b: Item) => Math.max(...a.cells.flatMap((x) => b.cells.map((y) => depth(x, y))));
const grown = (it: Item, g: number): Item => ({ ...it, cells: it.cells.map((c) => ({ min: c.min.map((v) => v - g) as Vec3, max: c.max.map((v) => v + g) as Vec3, ...(c.obb ? { obb: { ...c.obb, h: c.obb.h.map((v) => v + g) as Vec3 } } : {}) })) });

/** Recorre los pares de piezas cuyas cajas quedan a menos de `gap`, sin compararlas todas con todas. */
function pairs(items: Item[], gap: number, fn: (a: Item, b: Item) => void) {
  const l = [...items].sort((a, b) => a.min[0] - b.min[0]);
  for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length && l[j].min[0] <= l[i].max[0] + gap; j++) {
    const a = l[i], b = l[j];
    if (a.min[1] <= b.max[1] + gap && b.min[1] <= a.max[1] + gap && a.min[2] <= b.max[2] + gap && b.min[2] <= a.max[2] + gap) fn(a, b);
  }
}

/** Uniones que se cruzan a propósito dentro de un mismo mueble. */
function fitted(a: Item, b: Item, d: number, leaf: Map<string, Openable>): boolean {
  if (a.group !== b.group) return false;
  if ((a.thin || b.thin) && d <= THIN + TOL) return true; // fondo delgado embutido o ranurado
  const rebate = Math.max(0, ...[a, b].flatMap((x) => (x.p.rebates ?? []).flatMap((r) => [r.width, r.depth])));
  if (rebate && d <= rebate + TOL) return true;
  const la = leaf.get(a.p.id);
  return !!la && la.kind === 'drawer' && la === leaf.get(b.p.id) && (/\bfondo\b/.test(a.name) || /\bfondo\b/.test(b.name)); // el fondo del cajón va entre sus lados
}

const listed = (names: string[], max = 3) => (names.length <= max ? names.join('; ') : `${names.slice(0, max).join('; ')} y ${names.length - max} más`);

export function checkDesign(project: Project): DesignCheck {
  const out: Finding[] = [], limits: string[] = [];
  const groupsIn = (ids: string[]) => [...new Set(ids.map((id) => byId.get(id)!.group))];
  const add = (f: Omit<Finding, 'groups'>) => { out.push({ ...f, groups: f.furniture ? [f.furniture] : groupsIn(f.parts) }); };
  const bought = new Set(project.materials.filter((m) => m.purchased).map((m) => m.id));
  const items: Item[] = [];
  let skipped = 0;
  for (const p of project.parts) {
    if (['mesh', 'prism', 'revolve'].includes(formOf(p))) { skipped++; continue; } // su caja envolvente no es su forma
    const b = partBounds(p);
    items.push({ p, group: groupOf(p), name: plain(p.name), min: b.min, max: b.max, cells: cellsOf(p), thin: !isSolid(p) && Math.min(...p.size) <= THIN, bought: bought.has(p.material), round: formOf(p) === 'cylinder' });
  }
  if (skipped) limits.push(`${skipped} ${skipped === 1 ? 'pieza con forma libre no se revisa' : 'piezas con forma libre no se revisan'}: su caja envolvente no es su forma.`);
  const byId = new Map(items.map((i) => [i.p.id, i])), groups = new Map<string, Item[]>();
  for (const i of items) { const l = groups.get(i.group); if (l) l.push(i); else groups.set(i.group, [i]); }
  const short = (i: Item) => (i.p.name.toLowerCase().startsWith(i.group.toLowerCase()) ? i.p.name.slice(i.group.length).trim() || i.p.name : i.p.name);
  const label = (i: Item, from?: string) => (i.group === from ? `«${short(i)}»` : `«${short(i)}» de ${i.group}`);

  const openables = findOpenables(items.filter((i) => !i.bought).map((i) => i.p)), leaf = new Map<string, Openable>();
  for (const o of openables) for (const id of o.ids) leaf.set(id, o);

  // --- choques, uno por par de muebles ---
  const hits = new Map<string, { a: string; b: string; pairs: { a: Item; b: Item; d: number }[] }>(), resting = new Set<string>();
  const key = (a: Item, b: Item) => (a.p.id < b.p.id ? `${a.p.id}|${b.p.id}` : `${b.p.id}|${a.p.id}`);
  const touching = new Map<string, Item[]>();
  const link = (a: Item, b: Item) => { const l = touching.get(a.p.id); if (l) l.push(b); else touching.set(a.p.id, [b]); };
  pairs(items, TOUCH, (a, b) => {
    const d = overlap(a, b);
    if (d > -TOUCH && overlap(grown(a, TOUCH / 2), grown(b, TOUCH / 2)) > 0) { link(a, b); link(b, a); }
    if (d <= TOL) return;
    resting.add(key(a, b));
    if ((a.bought && b.bought) || ((a.bought || b.bought) && a.group === b.group) || fitted(a, b, d, leaf)) return;
    // la caja de un cilindro tiene esquinas vacías: hace falta que entren más que ellas
    if ((a.round || b.round) && d <= 0.15 * Math.min(...[a, b].filter((x) => x.round).map((x) => [...x.p.size].sort((m, n) => m - n)[1]))) return;
    const [x, y] = a.group <= b.group ? [a, b] : [b, a], k = JSON.stringify([x.group, y.group]);
    const h = hits.get(k) ?? { a: x.group, b: y.group, pairs: [] };
    h.pairs.push({ a: x, b: y, d }); hits.set(k, h);
  });
  for (const h of hits.values()) {
    h.pairs.sort((p, q) => q.d - p.d);
    const soft = h.pairs.every((q) => q.a.bought || q.b.bought || isSolid(q.a.p) || isSolid(q.b.p)), n = h.pairs.length;
    add({
      code: 'choque', severity: soft ? 'aviso' : 'error', furniture: h.a, parts: [...new Set(h.pairs.flatMap((q) => [q.a.p.id, q.b.p.id]))],
      title: h.a === h.b ? (n === 1 ? 'Dos piezas ocupan el mismo lugar' : `${n} cruces entre piezas`) : `Se cruza con «${h.b}»`,
      detail: `${listed(h.pairs.map((q) => `${label(q.a, h.a)} y ${label(q.b, h.a)} se cruzan ${mm(q.d)}`))}.`,
      fix: soft ? 'Comprueba si es un encaje previsto; si no, mueve una de las dos.' : h.a === h.b ? 'Acorta o mueve una de las piezas; si va encajada, hazle un rebaje o un hueco.' : 'Separa los muebles o cambia la medida de uno.',
    });
  }

  // --- piezas que no tocan nada ---
  for (const [g, l] of groups) {
    const own = l.filter((i) => !i.bought && leaf.get(i.p.id)?.kind !== 'drawer'), seen = new Set<string>(), comps: Item[][] = [];
    if (own.length < 3) continue;
    for (const i of own) {
      if (seen.has(i.p.id)) continue;
      const comp: Item[] = [], todo = [i]; seen.add(i.p.id);
      while (todo.length) { const x = todo.pop()!; comp.push(x); for (const y of touching.get(x.p.id) ?? []) if (y.group === g && !seen.has(y.p.id) && own.includes(y)) { seen.add(y.p.id); todo.push(y); } }
      comps.push(comp);
    }
    comps.sort((a, b) => b.length - a.length);
    if (comps[0].length < own.length / 2) continue; // un conjunto de cosas separadas, no un mueble armado
    const r = project.room;
    const held = (i: Item) => i.min[1] < TOUCH || (touching.get(i.p.id) ?? []).some((y) => y.group !== g) || (!!r && (i.min[0] < TOUCH || i.max[0] > r.width - TOUCH || i.min[2] < TOUCH || i.max[2] > r.depth - TOUCH));
    const loose = comps.slice(1).filter((c) => !c.some(held)).flat();
    if (loose.length) add({ code: 'suelta', severity: 'error', furniture: g, parts: loose.map((i) => i.p.id), title: loose.length === 1 ? 'Una pieza está suelta' : `${loose.length} piezas están sueltas`, detail: `${listed(loose.map((i) => label(i, g)))}: no ${loose.length === 1 ? 'toca' : 'tocan'} el resto del mueble.`, fix: 'Muévela hasta que se apoye en otra pieza, o corrige su medida.' });
  }

  // con un plano de la casa, el espacio simple es solo una de sus partes: rige para lo que está adentro
  const roomOf = (b: { min: Vec3; max: Vec3 }) => {
    const r = project.room, c = (i: number) => (b.min[i] + b.max[i]) / 2;
    return r && (!project.plan || (c(0) > 0 && c(0) < r.width && c(2) > 0 && c(2) < r.depth)) ? r : undefined;
  };
  /** Moldura, ranura o tirador pegado a la cara de un frente: se mueve con él. */
  const glued = (q: Item, b: { min: Vec3; max: Vec3 }, ax: number, sg: number) => { const w = 2 - ax, d = sg > 0 ? q.min[ax] - b.max[ax] : b.min[ax] - q.max[ax]; return d > -TOL && d <= TOUCH && q.max[ax] - q.min[ax] <= 60 && q.min[w] > b.min[w] - 5 && q.max[w] < b.max[w] + 5; };
  /** Lo que hay cerca de un cajón: basta mirar eso al simular que sale. */
  const around = (b: { min: Vec3; max: Vec3 }, front: Item, reach: number) => items.filter((q) => [0, 1, 2].every((k) => q.max[k] > Math.min(b.min[k], front.min[k]) - (k === 1 ? 0 : reach) && q.min[k] < Math.max(b.max[k], front.max[k]) + (k === 1 ? 0 : reach)));
  // --- cajones ---
  for (const o of openables) if (o.kind === 'drawer') drawer(o);
  function drawer(o: Openable) {
    const parts = o.ids.map((id) => byId.get(id)!), front = parts.find((i) => o.frontIds.includes(i.p.id)), box = parts.filter((i) => i !== front), g = o.group;
    const ax: number = Math.abs(o.dir[0]) > 0.99 ? 0 : 2;
    if (!front || !box.length || skewed(o)) return;
    const sg = Math.sign(o.dir[ax]), w = ax === 0 ? 2 : 0, b = boundsOf(box.map((i) => i.p));
    const near = sg > 0 ? b.max[ax] : -b.min[ax], far = sg > 0 ? b.min[ax] : -b.max[ax]; // la caja a lo largo de la salida
    const inner = sg > 0 ? front.min[ax] : -front.max[ax], gap = inner - near, len = near - far;
    if (gap > TOUCH) add({ code: 'cajon-separado', severity: 'error', furniture: g, parts: parts.map((i) => i.p.id), title: `${o.label}: la caja no toca su frente`, detail: `Entre el frente y la caja quedan ${mm(gap)}.`, fix: 'Acerca la caja hasta el frente, o regenera el mueble.' });
    const across = box.filter((i) => { const s = panelAxes(i.p.size).t; return s === ax && !isRotated(i.p); });
    if (across.length && across.every((i) => (sg > 0 ? (i.min[ax] + i.max[ax]) / 2 : -(i.min[ax] + i.max[ax]) / 2) > (near + far) / 2)) add({ code: 'cajon-abierto-atras', severity: 'error', furniture: g, parts: [across[0].p.id, ...parts.filter((i) => i !== across[0]).map((i) => i.p.id)], title: `${o.label}: no tiene pieza trasera`, detail: `${label(across[0], g)} está del lado del frente, así que la caja queda abierta por atrás.`, fix: 'Lleva esa pieza al otro extremo de la caja, o regenera el mueble.' });

    // recorrido: todo lo que queda en el camino al salir el largo de la caja
    const room = roomOf(b);
    let free = len, by = '';
    const mine = new Set(o.ids);
    const way = around(b, front, len);
    for (const i of parts) for (const q of way) {
      if (mine.has(q.p.id) || q.bought && q.group === g || resting.has(key(i, q)) || (q.group === g && leaf.get(q.p.id)?.kind === 'door')) continue; // la puerta del mismo mueble se abre antes
      if (glued(q, front, ax, sg)) continue;
      const side = [0, 1, 2].every((k) => k === ax || Math.min(i.max[k], q.max[k]) - Math.max(i.min[k], q.min[k]) > TOL);
      if (!side) continue;
      const d = sg > 0 ? q.min[ax] - i.max[ax] : i.min[ax] - q.max[ax];
      if (d > -TOL && d < free && blocks(i, q, ax, sg, d)) { free = Math.max(0, d); by = label(q, g); }
    }
    if (room) {
      const d = (sg > 0 ? (ax === 0 ? room.width : room.depth) - front.max[ax] : front.min[ax]);
      if (d > -TOL && d < free) { free = Math.max(0, d); by = 'el muro'; }
    }
    if (free < len * 0.95) add({ code: 'cajon-no-sale', severity: free < len * 0.6 ? 'error' : 'aviso', furniture: g, parts: [front.p.id, ...o.ids.filter((id) => id !== front.p.id)], title: `${o.label}: ${free < 20 ? 'no se puede abrir' : 'no se abre entero'}`, detail: `Sale ${mm(free)} de ${mm(len)} y choca con ${by}.`, fix: 'Deja libre el recorrido, o usa un cajón menos hondo.' });

    // herraje contra el hueco real
    const s = slideFor(project, project.cabinets?.[g]);
    const still = (groups.get(g) ?? []).filter((i) => !leaf.has(i.p.id) && !i.bought && !i.thin && Math.min(i.max[1], b.max[1]) - Math.max(i.min[1], b.min[1]) > 0.5 * b.size[1] && Math.min(i.max[ax], b.max[ax]) - Math.max(i.min[ax], b.min[ax]) > 0.5 * b.size[ax]);
    const left = Math.min(...still.filter((i) => i.max[w] <= b.min[w] + TOL).map((i) => b.min[w] - i.max[w])), right = Math.min(...still.filter((i) => i.min[w] >= b.max[w] - TOL).map((i) => i.min[w] - b.max[w]));
    if (!Number.isFinite(left) || !Number.isFinite(right)) return;
    const seen = `Quedan ${mm(left)} a la izquierda y ${mm(right)} a la derecha de la caja`, bad: string[] = [];
    if (s) {
      if (Math.abs(left - s.side) > 1 || Math.abs(right - s.side) > 1) bad.push(`${seen}; ${s.name} pide ${mm(s.side)} por lado`);
      if (s.lengths.length && !s.lengths.some((l) => Math.abs(l - len) <= 1)) { const k = slideLength(s, len); bad.push(`la caja mide ${mm(len)} de fondo y esa corredera se vende de ${s.lengths.map((l) => fmtMm(l)).join(', ')} mm${k ? '' : ': ninguna cabe'}`); }
      const wall = (groups.get(g) ?? []).filter((i) => !leaf.has(i.p.id) && Math.min(i.max[w], b.max[w]) - Math.max(i.min[w], b.min[w]) > 0.5 * b.size[w] && Math.min(i.max[1], b.max[1]) - Math.max(i.min[1], b.min[1]) > TOL).map((i) => far - (sg > 0 ? i.max[ax] : -i.min[ax])).filter((d) => d > -TOL);
      const rear = Math.min(...wall);
      if (Number.isFinite(rear) && rear < s.rear - 1) bad.push(`detrás de la caja quedan ${mm(rear)} y pide ${mm(s.rear)}`);
      if (bad.length) add({ code: 'herraje', severity: 'error', furniture: g, parts: o.ids, title: `${o.label}: no calza con su corredera`, detail: `${bad.join('; ').replace(/^./, (c) => c.toUpperCase())}.`, fix: 'Regenera el mueble con esa corredera, o elige una que calce.' });
    } else if (left < 3 || right < 3) add({ code: 'herraje', severity: 'error', furniture: g, parts: o.ids, title: `${o.label}: no hay lugar para correderas`, detail: `${seen}.`, fix: 'Angosta la caja del cajón, o elige la corredera y regenera el mueble.' });
  }
  /** Con piezas giradas o con huecos, la caja envolvente exagera: se comprueba adelantando la pieza hasta el supuesto choque. */
  function blocks(i: Item, q: Item, ax: number, sg: number, d: number): boolean {
    if (q.cells.length === 1 && i.cells.length === 1 && !q.cells[0].obb && !i.cells[0].obb) return true;
    const at = (c: Cell): Cell => { const m = (v: Vec3) => v.map((x, k) => (k === ax ? x + sg * (d + 5) : x)) as Vec3; return { min: m(c.min), max: m(c.max), ...(c.obb ? { obb: { ...c.obb, c: m(c.obb.c) } } : {}) }; };
    return overlap({ ...i, cells: i.cells.map(at) }, q) > TOL;
  }

  // --- puertas ---
  for (const o of openables) if (o.kind === 'door') door(o);
  function door(o: Openable) {
    const parts = o.ids.map((id) => byId.get(id)!), b = boundsOf(parts.map((i) => i.p)), g = o.group;
    const ax: number = Math.abs(o.dir[0]) > 0.99 ? 0 : 2;
    if (skewed(o) || !o.pose.angle) return; // corrediza o en ángulo
    const w = ax === 0 ? 2 : 0, sg = Math.sign(o.dir[ax]), wide = b.size[w], back = sg > 0 ? b.min[ax] : b.max[ax], face = sg > 0 ? b.max[ax] : b.min[ax];
    if (wide > 2500) return;
    // de qué puede colgar: un lateral, propio o vecino, pegado detrás de cada borde
    const post = (edge: number) => items.some((i) => !leaf.has(i.p.id) && !i.thin && i.max[1] - i.min[1] > 0.6 * b.size[1] && Math.min(i.max[1], b.max[1]) - Math.max(i.min[1], b.min[1]) > 0.6 * b.size[1] && i.min[w] - 25 < edge && i.max[w] + 25 > edge && Math.abs((sg > 0 ? i.max[ax] : i.min[ax]) - back) < 60);
    const lo = post(b.min[w]), hi = post(b.max[w]);
    const spec = project.cabinets?.[g], h = hingeFor(project, spec);
    if (!lo && !hi && spec) add({ code: 'puerta-sin-bisagra', severity: 'error', furniture: g, parts: o.ids, title: `${o.label}: no tiene de dónde colgar`, detail: 'Ninguno de sus dos bordes queda frente a un lateral o división donde atornillar las bisagras.', fix: 'Usa dos puertas, o agrega una división vertical detrás de su borde.' });
    const flush = (edge: number, out: number): number => { // cuánto tapa la puerta el canto de su lateral
      const p = (groups.get(g) ?? []).filter((i) => !leaf.has(i.p.id) && !i.thin && panelAxes(i.p.size).t === w && !isRotated(i.p) && i.max[1] - i.min[1] > 0.6 * b.size[1] && i.min[w] - 1 < edge && i.max[w] + 1 > edge)[0];
      return p ? (out < 0 ? p.max[w] - edge : edge - p.min[w]) : NaN;
    };
    if (h && spec) {
      const bad = [flush(b.min[w], -1), flush(b.max[w], 1)].filter((v) => !Number.isNaN(v) && Math.abs(v - h.overlay) > 1);
      if (bad.length) add({ code: 'herraje', severity: 'error', furniture: g, parts: o.ids, title: `${o.label}: no calza con su bisagra`, detail: `La puerta tapa ${mm(bad[0])} del lateral y ${h.name} pide ${mm(h.overlay)}.`, fix: 'Regenera el mueble con esa bisagra, o elige una con ese recubrimiento.' });
    }
    // giro: con las bisagras en el lado previsto; una sola puerta puede ir al otro lado si ahí sí abre
    const alone = openables.filter((q) => q.group === g && q.kind === 'door').length === 1;
    const rightward: Vec3 = [o.dir[2], 0, -o.dir[0]], atMin = (o.pose.angle < 0) === (rightward[w] > 0);
    const want = Math.min(h?.angle ?? 90, 90);
    const room = roomOf(b);
    const obstacles = items.filter((q) => q.group !== g && !glued(q, b, ax, sg) && !(q.max[1] < b.min[1] + TOL || q.min[1] > b.max[1] - TOL));
    const swing = (min: boolean): { deg: number; by: string } => {
      const e = min ? b.min[w] : b.max[w], s = min ? 1 : -1;
      for (let deg = 5; deg <= want; deg += 5) {
        const a = (deg * Math.PI) / 180;
        for (let k = 1; k <= 12; k++) { // puntos de la cara a lo largo de la hoja
          const r = (wide * k) / 12, x = e + s * r * Math.cos(a), z = face + sg * r * Math.sin(a);
          if (room && (x < -TOL || x > (w === 0 ? room.width : room.depth) + TOL || z < -TOL || z > (ax === 0 ? room.width : room.depth) + TOL)) return { deg: deg - 5, by: 'el muro' };
          const q = obstacles.find((i) => i.cells.some((c) => !c.obb && x > c.min[w] + 1 && x < c.max[w] - 1 && z > c.min[ax] + 1 && z < c.max[ax] - 1 && c.max[1] > b.min[1] + TOL && c.min[1] < b.max[1] - TOL));
          if (q) return { deg: deg - 5, by: label(q, g) };
        }
      }
      return { deg: want, by: '' };
    };
    let r = swing(atMin);
    if (r.deg < want && alone) { const other = swing(!atMin); if (other.deg > r.deg) r = other; }
    if (r.deg < Math.min(want, 85)) add({ code: 'puerta-no-abre', severity: r.deg < 60 ? 'error' : 'aviso', furniture: g, parts: o.ids, title: `${o.label}: ${r.deg < 10 ? 'no se puede abrir' : 'no se abre entera'}`, detail: `Gira unos ${r.deg}° y choca con ${r.by}.`, fix: 'Deja libre el giro, cambia el lado de las bisagras o usa puertas más angostas.' });
  }

  // --- espacio: cielo, muros y piso ---
  const ceilingOf = (b: { min: Vec3; max: Vec3 }) => roomOf(b)?.height ?? project.plan?.panelH, gap = minGapOf(project);
  const solidGroups = [...groups].map(([g, l]) => ({ g, l: l.filter((i) => !i.bought) })).filter((x) => x.l.length).map((x) => ({ ...x, ...boundsOf(x.l.map((i) => i.p)) }));
  for (const x of solidGroups) {
    const outside: string[] = [], room = roomOf(x), ceiling = ceilingOf(x);
    if (x.min[1] < -TOUCH) outside.push(`${mm(-x.min[1])} bajo el piso`);
    if (ceiling && x.max[1] > ceiling + TOUCH) outside.push(`${mm(x.max[1] - ceiling)} sobre el cielo`);
    if (room) {
      if (x.min[0] < -TOUCH) outside.push(`${mm(-x.min[0])} dentro del muro izquierdo`);
      if (x.max[0] > room.width + TOUCH) outside.push(`${mm(x.max[0] - room.width)} dentro del muro derecho`);
      if (x.min[2] < -TOUCH) outside.push(`${mm(-x.min[2])} dentro del muro del fondo`);
      if (x.max[2] > room.depth + TOUCH) outside.push(`${mm(x.max[2] - room.depth)} más allá del espacio por el frente`);
    }
    if (outside.length) add({ code: 'fuera', severity: 'error', furniture: x.g, parts: x.l.filter((i) => i.min[1] < -TOUCH || (ceiling && i.max[1] > ceiling + TOUCH) || (room && (i.min[0] < -TOUCH || i.max[0] > room.width + TOUCH || i.min[2] < -TOUCH || i.max[2] > room.depth + TOUCH))).map((i) => i.p.id), title: 'Se sale del espacio', detail: `Queda ${outside.join(' y ')}.`, fix: 'Muévelo o cambia su medida; revisa también las medidas del espacio.' });
    const up = ceiling ? ceiling - x.max[1] : Infinity;
    if (up >= -TOUCH && up < gap.ceiling) add({ code: 'cielo', severity: 'aviso', furniture: x.g, parts: x.l.filter((i) => i.max[1] > x.max[1] - TOL).map((i) => i.p.id), title: 'Sin holgura al cielo', detail: `Queda${up < 1 ? ' justo contra el cielo' : `n ${mm(up)} hasta el cielo`}; se piden ${mm(gap.ceiling)}. Un cielo desnivelado no lo dejaría entrar.`, fix: `Baja el alto del mueble o dale holgura arriba (clearance), y tapa la luz con una moldura.` });
  }
  const room = project.room;
  if (room) {
    // encajado entre dos muros: los muebles que se tocan de lado forman una sola corrida
    const left = new Set(solidGroups.filter((x) => roomOf(x))), wide = 0;
    while (left.size) {
      const first = left.values().next().value!, run = [first]; left.delete(first);
      for (let k = 0; k < run.length; k++) for (const y of [...left]) if (run[k].min[wide] <= y.max[wide] + 10 && y.min[wide] <= run[k].max[wide] + 10 && Math.min(run[k].max[1], y.max[1]) - Math.max(run[k].min[1], y.min[1]) > TOL && Math.min(run[k].max[2], y.max[2]) - Math.max(run[k].min[2], y.min[2]) > TOL) { run.push(y); left.delete(y); }
      const a = Math.min(...run.map((x) => x.min[wide])), b = Math.max(...run.map((x) => x.max[wide])), slack = room.width - (b - a);
      if (slack < gap.wall && slack > -TOUCH && a > -TOUCH && b < room.width + TOUCH) add({ code: 'muro', severity: 'aviso', furniture: run.length === 1 ? first.g : '', parts: run.flatMap((x) => x.l.map((i) => i.p.id)), title: 'Encajado justo entre dos muros', detail: `${run.length === 1 ? 'Ocupa' : `${listed(run.map((x) => x.g))} ocupan`} ${mm(b - a)} de un espacio de ${mm(room.width)}; se piden al menos ${mm(gap.wall)} de holgura.`, fix: 'Reduce el ancho o dale holgura a los lados: los muros casi nunca están a plomo.' });
    }
  }

  // --- apoyo ---
  const floating: typeof solidGroups = [];
  for (const x of solidGroups) {
    const room = roomOf(x);
    if (x.min[1] <= TOUCH || x.l.every((i) => isSolid(i.p)) || x.l.length < 3) continue;
    const under = x.l.some((i) => (touching.get(i.p.id) ?? []).some((y) => y.group !== x.g && Math.abs(y.max[1] - i.min[1]) <= TOUCH && [0, 2].every((k) => Math.min(i.max[k], y.max[k]) - Math.max(i.min[k], y.min[k]) > 5))) || (groups.get(x.g) ?? []).some((i) => i.bought && i.min[1] <= TOUCH);
    if (under) continue;
    const wall = room && (x.min[2] <= 20 || x.min[0] <= 20 || x.max[0] >= room.width - 20 || x.max[2] >= room.depth - 20);
    if (x.min[1] < 400) floating.push(x);
    else if (room && !wall && !x.l.some((i) => (touching.get(i.p.id) ?? []).some((y) => y.group !== x.g))) add({ code: 'sin-apoyo', severity: 'error', furniture: x.g, parts: x.l.map((i) => i.p.id), title: 'Está en el aire', detail: `Parte a ${mm(x.min[1])} del piso y no toca ningún muro ni otro mueble.`, fix: 'Pégalo a un muro donde colgarlo, o apóyalo.' });
  }
  for (const x of floating) add({ code: 'sin-apoyo', severity: 'aviso', furniture: x.g, parts: x.l.filter((i) => i.min[1] < x.min[1] + TOL).map((i) => i.p.id), title: 'Elevado y sin apoyo', detail: `Parte a ${mm(x.min[1])} del piso y no tiene nada debajo.`, fix: `Agrégale un zócalo o patas de ${mm(x.min[1])}; si va colgado del muro, puedes ignorarlo.` });

  // --- herrajes sin elegir ---
  const pending = (kind: 'drawer' | 'door') => [...new Set(openables.filter((o) => o.kind === kind && project.cabinets?.[o.group] && !(kind === 'drawer' ? slideFor : hingeFor)(project, project.cabinets[o.group])).map((o) => o.group))];
  for (const [kind, what, text] of [['drawer', 'corredera', '13 mm por lado y cajas de hasta 500 mm de fondo'], ['door', 'bisagra', '2 mm entre puertas y en los bordes']] as const) {
    const l = pending(kind);
    if (l.length) add({ code: 'sin-herraje', severity: 'dato', furniture: l.length === 1 ? l[0] : '', parts: openables.filter((o) => o.kind === kind && l.includes(o.group)).flatMap((o) => o.frontIds), title: `Falta elegir la ${what}`, detail: `${listed(l)}: se ${l.length === 1 ? 'dibujó' : 'dibujaron'} con ${text}.`, fix: `Elige la ${what} que vas a comprar y regenera, para que las medidas de corte salgan con sus holguras.` });
  }
  if (project.plan) limits.push('Con un plano de CAD no se revisan los choques contra sus muros, puertas ni ventanas.');
  if (!room && !project.plan?.panelH) limits.push('Sin las medidas del espacio no se revisan el cielo ni los muros.');
  if (openables.some(skewed)) limits.push('Los cajones y puertas de muebles girados en ángulo no se revisan al abrir.');

  const rank: Record<Severity, number> = { error: 0, aviso: 1, dato: 2 }, order = [...groups.keys()];
  const worst = new Map<string, number>();
  for (const f of out) worst.set(f.furniture, Math.min(worst.get(f.furniture) ?? 9, rank[f.severity]));
  const merged = acrossGroups(same(out));
  merged.sort((a, b) => worst.get(a.furniture)! - worst.get(b.furniture)! || order.indexOf(a.furniture) - order.indexOf(b.furniture) || rank[a.severity] - rank[b.severity]);
  const count = (s: Severity) => merged.filter((f) => f.severity === s).length;
  return { findings: merged, errors: count('error'), warnings: count('aviso'), notes: count('dato'), limits };
}

/** El mismo problema en varios cajones o puertas de un mueble se dice una vez. */
function same(l: Finding[]): Finding[] {
  const out: Finding[] = [], by = new Map<string, { f: Finding; labels: string[] }>();
  for (const f of l) {
    const m = /^((?:cajón|puerta)[^:]*): (.+)$/.exec(f.title);
    if (!m) { out.push(f); continue; }
    const k = JSON.stringify([f.code, f.severity, f.furniture, m[2], f.detail.replace(/«[^»]*»/g, '')]), h = by.get(k);
    if (h) { h.labels.push(m[1]); h.f.parts = [...h.f.parts, ...f.parts]; h.f.title = `${group(h.labels)}: ${m[2]}`; } else { const c = { ...f }; by.set(k, { f: c, labels: [m[1]] }); out.push(c); }
  }
  return out;
}
/** El mismo problema en tres o más muebles (una fila entera que se sale del espacio) también se dice una vez. */
function acrossGroups(l: Finding[]): Finding[] {
  const by = new Map<string, Finding[]>(), id = (f: Finding) => JSON.stringify([f.code, f.title, f.detail]);
  for (const f of l) if (f.furniture) by.set(id(f), [...(by.get(id(f)) ?? []), f]);
  return l.flatMap((f) => {
    const all = f.furniture ? by.get(id(f))! : [];
    if (all.length < 3) return [f];
    return all[0] === f ? [{ ...f, furniture: '', groups: all.flatMap((x) => x.groups), parts: all.flatMap((x) => x.parts), detail: `En ${all.length} muebles (${listed(all.map((x) => x.furniture))}). ${f.detail}` }] : [];
  });
}
function group(labels: string[]): string {
  const word = labels[0].split(' ')[0], tails = labels.map((l) => l.slice(word.length).trim());
  if (labels.some((l) => !l.startsWith(word)) || tails.some((t) => !t)) return labels.join(', ');
  return `${word === 'cajón' ? 'cajones' : 'puertas'} ${tails.slice(0, -1).join(', ')} y ${tails[tails.length - 1]}`;
}

/** Texto breve para un agente o una línea de estado. */
export const checkSummary = (c: DesignCheck) => (c.findings.length === 0 ? 'Sin problemas a la vista.' : [c.errors && `${c.errors} ${c.errors === 1 ? 'problema' : 'problemas'}`, c.warnings && `${c.warnings} ${c.warnings === 1 ? 'aviso' : 'avisos'}`, c.notes && `${c.notes} por definir`].filter(Boolean).join(' · '));
