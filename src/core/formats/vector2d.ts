import { arcFrom3Points, bulgeArc, bulgeFrom3Points, dist } from '../geom2d';
import { defaultLayer, validateEntity } from '../drawing';
import type { Drawing, DrawingColor, DrawingPlane, Entity, Layer, PolyVertex, Pt2 } from '../types';

/** Base común de los importadores 2D (SVG, PDF, HPGL): trayectorias con rectas, arcos y Bézier -> entidades del dibujo. */

/** x' = a·x + c·y + e, y' = b·x + d·y + f */
export type Mat2 = [number, number, number, number, number, number];
export const ID2: Mat2 = [1, 0, 0, 1, 0, 0];
export const mul2 = (A: Mat2, B: Mat2): Mat2 => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
export const ap2 = (m: Mat2, x: number, y: number): Pt2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export interface Import2DResult { drawing: Drawing; warnings: string[]; entities: number }
export interface Import2DOptions { name?: string; id?: string; plane?: DrawingPlane; /** Tolerancia (mm) al aproximar curvas. */ tolerance?: number; /** Tope de entidades. */ maxEntities?: number }
export interface Style2D { layer: string; color?: DrawingColor }

export const MAX_2D = 200_000;

/** Reúne entidades ya en mm con Y hacia arriba, asigna ids y capas, y descarta lo degenerado. */
export class DrawingBuilder {
  readonly entities: Entity[] = [];
  readonly warnings: string[] = [];
  private layers = new Map<string, Layer>([['0', defaultLayer('0')]]);
  private dropped = 0;
  private capped = false;
  private lastStyle = '';
  readonly tol: number;
  constructor(private opts: Import2DOptions) { this.tol = opts.tolerance ?? 0.1; }
  warnOnce(m: string): void { if (!this.warnings.includes(m)) this.warnings.push(m); }
  layer(name: string, patch: Partial<Layer> = {}): string {
    const n = name.replace(/[<>/\\":;?*|=`,\r\n]/g, '_').trim().slice(0, 120) || '0', k = n.toLowerCase();
    if (!this.layers.has(k)) this.layers.set(k, defaultLayer(n, patch));
    return this.layers.get(k)!.name;
  }
  add(e: Record<string, unknown>, st: Style2D): void {
    if (this.entities.length >= (this.opts.maxEntities ?? MAX_2D)) { if (!this.capped) { this.capped = true; this.warnings.push(`Se alcanzó el tope de ${this.opts.maxEntities ?? MAX_2D} entidades; el resto se omitió.`); } return; }
    const ent = { ...e, id: `e${this.entities.length + 1}`, layer: this.layer(st.layer), ...(st.color !== undefined ? { color: st.color } : {}) } as unknown as Entity;
    if (validateEntity(ent)) { this.dropped++; return; }
    this.entities.push(ent);
  }
  /** Agrega una trayectoria; si empieza donde terminó la anterior (mismo estilo) la continúa, porque muchos programas parten las curvas en tramos. */
  path(pts: PolyVertex[], closed: boolean, st: Style2D, chain = false): void {
    let v = pts.filter((p, i) => i === 0 || dist(p.p, pts[i - 1].p) > 1e-6 || pts[i - 1].bulge);
    if (closed && v.length > 1 && dist(v[0].p, v[v.length - 1].p) < 1e-6) v = v.slice(0, -1);
    else if (!closed && v.length > 3 && dist(v[0].p, v[v.length - 1].p) < 1e-6) { v = v.slice(0, -1); closed = true; }
    v = this.mergeArcs(v);
    if (v.length < 2) { this.dropped++; return; }
    const key = `${st.layer}|${st.color ?? ''}`;
    const last = this.entities[this.entities.length - 1];
    if (chain && !closed && last && key === this.lastStyle && v.every((q) => !q.bulge)) {
      const L: PolyVertex[] | null = last.type === 'line' ? [{ p: last.a }, { p: last.b }] : last.type === 'poly' && !last.closed ? last.pts : null;
      if (L && dist(L[L.length - 1].p, v[0].p) < 1e-3) {
        const joined = [...L, ...v.slice(1)];
        const id = last.id;
        this.entities.pop();
        const shut = joined.length > 3 && dist(joined[0].p, joined[joined.length - 1].p) < 1e-3;
        this.entities.push({ type: 'poly', id, layer: last.layer, ...(last.color !== undefined ? { color: last.color } : {}), pts: shut ? joined.slice(0, -1) : joined, ...(shut ? { closed: true } : {}) });
        return;
      }
    }
    this.lastStyle = key;
    const c = closed ? this.circleOf(v) : null;
    if (c) this.add({ type: 'circle', ...c }, st);
    else if (v.length === 2 && !v[0].bulge) this.add({ type: 'line', a: v[0].p, b: v[1].p }, st);
    else if (v.length === 2 && v[0].bulge && !closed) {
      const g = bulgeArc(v[0].p, v[1].p, v[0].bulge);
      if (g) this.add({ type: 'arc', c: g.c, r: g.r, a0: g.a0, a1: g.a1 }, st); else this.add({ type: 'line', a: v[0].p, b: v[1].p }, st);
    } else this.add({ type: 'poly', pts: v, ...(closed && v.length >= 3 ? { closed: true } : closed && v.length === 2 ? { closed: true } : {}) }, st);
  }
  /** Une tramos seguidos que son arcos del mismo círculo y sentido (hasta 270°): los programas los parten cada 45 o 90°. */
  private mergeArcs(v: PolyVertex[]): PolyVertex[] {
    if (!v.some((q, i) => q.bulge && v[i + 1]?.bulge)) return v;
    const out: PolyVertex[] = [v[0]];
    for (let i = 1; i < v.length; i++) {
      const a = out[out.length - 1], b = v[i], c = v[i + 1];
      if (a.bulge && b.bulge && c && a.bulge * b.bulge > 0) {
        const g = bulgeArc(a.p, b.p, a.bulge), h = bulgeArc(b.p, c.p, b.bulge), sum = Math.atan(a.bulge) + Math.atan(b.bulge);
        if (g && h && dist(g.c, h.c) < Math.max(this.tol / 2, g.r * 1e-3) && Math.abs(g.r - h.r) < Math.max(this.tol / 2, g.r * 1e-3) && Math.abs(sum) * 4 <= 1.5 * Math.PI + 1e-6) { out[out.length - 1] = { p: a.p, bulge: Math.tan(sum) }; continue; }
      }
      out.push(b);
    }
    return out;
  }
  /** Una trayectoria cerrada cuyos tramos son arcos del mismo círculo es un círculo (un taladro, por ejemplo). */
  private circleOf(v: PolyVertex[]): { c: Pt2; r: number } | null {
    if (v.length < 2 || v.some((q) => !q.bulge)) return null;
    let c: Pt2 | null = null, r = 0, sum = 0;
    for (let i = 0; i < v.length; i++) {
      const g = bulgeArc(v[i].p, v[(i + 1) % v.length].p, v[i].bulge!);
      if (!g) return null;
      sum += 4 * Math.atan(v[i].bulge!);
      if (!c) { c = g.c; r = g.r; } else if (dist(c, g.c) > Math.max(this.tol, r * 1e-3) || Math.abs(g.r - r) > Math.max(this.tol, r * 1e-3)) return null;
    }
    return c && Math.abs(Math.abs(sum) - 2 * Math.PI) < 0.02 ? { c, r } : null;
  }
  text(p: Pt2, h: number, s: string, rot: number, st: Style2D, align?: 'left' | 'center' | 'right'): void {
    const t = s.replace(/\s+/g, ' ').trim();
    if (!t || !(h > 0)) return;
    const r = ((rot % 360) + 360) % 360;
    this.add({ type: 'text', p, h, s: t, ...(r > 1e-6 && r < 360 - 1e-6 ? { rot: r } : {}), ...(align && align !== 'left' ? { align } : {}) }, st);
  }
  finish(): Import2DResult {
    if (!this.entities.length) throw new Error('No se encontró ningún trazo vectorial que importar en el archivo.');
    if (this.dropped) this.warnings.push(`Se omitieron ${this.dropped} trazos sin longitud.`);
    return { drawing: { id: this.opts.id ?? 'd1', name: (this.opts.name ?? '').trim() || 'Importado', plane: this.opts.plane ?? 'xy', origin: [0, 0, 0], layers: [...this.layers.values()], entities: this.entities }, warnings: this.warnings, entities: this.entities.length };
  }
}

const bez = (a: Pt2, b: Pt2, c: Pt2, d: Pt2, t: number): Pt2 => { const u = 1 - t, k0 = u * u * u, k1 = 3 * u * u * t, k2 = 3 * u * t * t, k3 = t * t * t; return [k0 * a[0] + k1 * b[0] + k2 * c[0] + k3 * d[0], k0 * a[1] + k1 * b[1] + k2 * c[1] + k3 * d[1]]; };

/** Trazador de trayectorias en coordenadas finales (mm, Y arriba). Las Bézier que son arcos de círculo quedan como arcos exactos. */
export class PathTracer {
  private pts: PolyVertex[] = [];
  private cur: Pt2 = [0, 0];
  private start: Pt2 = [0, 0];
  constructor(private b: DrawingBuilder, private st: Style2D, private chain = false) {}
  move(p: Pt2): void { this.flush(false); this.cur = this.start = p; this.pts = [{ p }]; }
  line(p: Pt2): void { if (!this.pts.length) this.pts = [{ p: this.cur }]; this.pts.push({ p }); this.cur = p; }
  /** Arco por tres puntos (exacto). */
  arc(mid: Pt2, end: Pt2): void {
    const bulge = bulgeFrom3Points(this.cur, mid, end);
    if (!this.pts.length) this.pts = [{ p: this.cur }];
    if (bulge && Number.isFinite(bulge)) this.pts[this.pts.length - 1] = { p: this.cur, bulge };
    this.pts.push({ p: end }); this.cur = end;
  }
  curve(c1: Pt2, c2: Pt2, end: Pt2): void {
    const a = this.cur, tol = this.b.tol;
    const chord = dist(a, end), ctl = Math.max(dist(a, c1), dist(c2, end), dist(c1, c2));
    if (chord < 1e-9 && ctl < 1e-9) return;
    // ¿arco de círculo?
    const m = bez(a, c1, c2, end, 0.5);
    const g = chord > 1e-6 ? arcFrom3Points(a, m, end) : null;
    if (g && g.r < 1e5) {
      const e = Math.min(tol / 2, g.r * 2e-3);
      if ([0.125, 0.25, 0.375, 0.625, 0.75, 0.875].every((t) => Math.abs(dist(bez(a, c1, c2, end, t), g.c) - g.r) <= e)) { this.arc(m, end); return; }
    }
    // número de tramos según la segunda derivada (cota del error de la cuerda)
    const d2 = 6 * Math.max(Math.hypot(a[0] - 2 * c1[0] + c2[0], a[1] - 2 * c1[1] + c2[1]), Math.hypot(c1[0] - 2 * c2[0] + end[0], c1[1] - 2 * c2[1] + end[1]));
    const n = Math.max(1, Math.min(400, Math.ceil(Math.sqrt(d2 / (8 * tol)))));
    for (let i = 1; i <= n; i++) this.line(i === n ? end : bez(a, c1, c2, end, i / n));
  }
  close(): void { if (this.pts.length > 1) this.flush(true); this.pts = []; this.cur = this.start; }
  get at(): Pt2 { return this.cur; }
  flush(closed: boolean): void { if (this.pts.length > 1) this.b.path(this.pts, closed, this.st, this.chain); this.pts = []; }
}
