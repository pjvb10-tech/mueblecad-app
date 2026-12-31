import { DrawingBuilder, PathTracer, ap2, mul2, type Import2DOptions, type Import2DResult, type Mat2, type Style2D } from './vector2d';
import { kids, parseXml, walkXml, type XmlNode } from './xml';
import type { Pt2 } from '../types';

/** SVG -> dibujo 2D: trayectorias, formas, texto, transformaciones, <use>, estilos y capas de Inkscape. Medidas en mm. */

const PX = 25.4 / 96;
const UNIT: Record<string, number> = { '': PX, px: PX, mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, m: 1000 };
const len = (s: string | undefined): number | null => { const m = /^\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*(px|mm|cm|in|pt|pc|m)?\s*$/i.exec(s ?? ''); return m ? Number(m[1]) * UNIT[(m[2] ?? '').toLowerCase()] : null; };
const n0 = (s: string | undefined, d = 0): number => { const v = parseFloat(s ?? ''); return Number.isFinite(v) ? v : d; };

export function parseTransform(s: string | undefined): Mat2 {
  let m: Mat2 = [1, 0, 0, 1, 0, 0];
  for (const t of (s ?? '').matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const v = t[2].trim().split(/[\s,]+/).map(Number);
    let k: Mat2 = [1, 0, 0, 1, 0, 0];
    const rad = ((v[0] ?? 0) * Math.PI) / 180;
    if (t[1] === 'matrix' && v.length === 6) k = v as Mat2;
    else if (t[1] === 'translate') k = [1, 0, 0, 1, v[0] || 0, v[1] || 0];
    else if (t[1] === 'scale') k = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
    else if (t[1] === 'rotate') { const c = Math.cos(rad), s1 = Math.sin(rad), [x, y] = [v[1] || 0, v[2] || 0]; k = [c, s1, -s1, c, x - c * x + s1 * y, y - s1 * x - c * y]; }
    else if (t[1] === 'skewX') k = [1, 0, Math.tan(rad), 1, 0, 0];
    else if (t[1] === 'skewY') k = [1, Math.tan(rad), 0, 1, 0, 0];
    m = mul2(m, k);
  }
  return m;
}

const NAMED: Record<string, string> = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff', gray: '#808080', grey: '#808080', lime: '#00ff00', orange: '#ffa500', brown: '#a52a2a', navy: '#000080', purple: '#800080', silver: '#c0c0c0', maroon: '#800000', olive: '#808000', teal: '#008080' };
function color(s: string | undefined): string | undefined {
  const t = (s ?? '').trim().toLowerCase();
  if (/^#[0-9a-f]{6}/.test(t)) return t.slice(0, 7);
  if (/^#[0-9a-f]{3}$/.test(t)) return '#' + [...t.slice(1)].map((c) => c + c).join('');
  const m = /^rgb\(\s*([\d.]+)(%?)[\s,]+([\d.]+)%?[\s,]+([\d.]+)%?\s*\)/.exec(t);
  if (m) { const k = m[2] ? 2.55 : 1; return '#' + [m[1], m[3], m[4]].map((v) => Math.max(0, Math.min(255, Math.round(Number(v) * k))).toString(16).padStart(2, '0')).join(''); }
  return NAMED[t];
}

/** Recorre los datos de un <path>. */
export function tracePath(d: string, t: PathTracer, map: (x: number, y: number) => Pt2): void {
  const re = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/gi;
  const tok = d.match(re) ?? [];
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0, prev = '';
  // las banderas de los arcos pueden venir pegadas («a1 1 0 01 5 5»): se separan al leerlas
  const num = (): number => { const v = Number(tok[i++]); if (!Number.isFinite(v)) throw new Error('SVG: trayectoria con datos incompletos.'); return v; };
  const flag = (): number => { const s = tok[i]; if (s === undefined) throw new Error('SVG: arco incompleto.'); if (s.length > 1 && /^[01]/.test(s)) { tok[i] = s.slice(1); return Number(s[0]); } i++; return Number(s); };
  const cubic = (x1: number, y1: number, x2: number, y2: number, ex: number, ey: number): void => { t.curve(map(x1, y1), map(x2, y2), map(ex, ey)); px = x2; py = y2; x = ex; y = ey; };
  while (i < tok.length) {
    if (/^[a-z]$/i.test(tok[i])) cmd = tok[i++];
    else if (cmd === 'M') cmd = 'L'; else if (cmd === 'm') cmd = 'l';
    else if (!cmd || /z/i.test(cmd)) break;
    const r = cmd === cmd.toLowerCase(), bx = r ? x : 0, by = r ? y : 0, C = cmd.toUpperCase();
    if (C === 'Z') { t.close(); x = sx; y = sy; }
    else if (C === 'M') { x = bx + num(); y = by + num(); sx = x; sy = y; t.move(map(x, y)); }
    else if (C === 'L') { x = bx + num(); y = by + num(); t.line(map(x, y)); }
    else if (C === 'H') { x = bx + num(); t.line(map(x, y)); }
    else if (C === 'V') { y = by + num(); t.line(map(x, y)); }
    else if (C === 'C') { const a = [num(), num(), num(), num(), num(), num()]; cubic(bx + a[0], by + a[1], bx + a[2], by + a[3], bx + a[4], by + a[5]); }
    else if (C === 'S') { const c = /[CS]/.test(prev), x1 = c ? 2 * x - px : x, y1 = c ? 2 * y - py : y, a = [num(), num(), num(), num()]; cubic(x1, y1, bx + a[0], by + a[1], bx + a[2], by + a[3]); }
    else if (C === 'Q' || C === 'T') {
      let qx: number, qy: number;
      if (C === 'Q') { qx = bx + num(); qy = by + num(); } else { const c = /[QT]/.test(prev); qx = c ? 2 * x - px : x; qy = c ? 2 * y - py : y; }
      const ex = bx + num(), ey = by + num(), ox = x, oy = y;
      cubic(ox + (2 / 3) * (qx - ox), oy + (2 / 3) * (qy - oy), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey);
      px = qx; py = qy;
    } else if (C === 'A') {
      const rx = Math.abs(num()), ry = Math.abs(num()), phi = (num() * Math.PI) / 180, fa = flag(), fs = flag(), ex = bx + num(), ey = by + num();
      svgArc(x, y, rx, ry, phi, fa, fs, ex, ey, t, map);
      x = ex; y = ey;
    }
    prev = C;
  }
  t.flush(false);
}

/** Arco elíptico de SVG (forma de extremos -> centro) en Bézier de 45° como mucho; los circulares acaban siendo arcos exactos. */
function svgArc(x1: number, y1: number, rx: number, ry: number, phi: number, fa: number, fs: number, x2: number, y2: number, t: PathTracer, map: (x: number, y: number) => Pt2): void {
  if (!rx || !ry) { t.line(map(x2, y2)); return; }
  const c = Math.cos(phi), s = Math.sin(phi), dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const xp = c * dx + s * dy, yp = -s * dx + c * dy;
  if (Math.abs(xp) < 1e-12 && Math.abs(yp) < 1e-12) return;
  const L = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (L > 1) { rx *= Math.sqrt(L); ry *= Math.sqrt(L); }
  const den = rx * rx * yp * yp + ry * ry * xp * xp;
  const k = (fa === fs ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - den) / den));
  const cxp = (k * rx * yp) / ry, cyp = (-k * ry * xp) / rx;
  const cx = c * cxp - s * cyp + (x1 + x2) / 2, cy = s * cxp + c * cyp + (y1 + y2) / 2;
  const a0 = Math.atan2((yp - cyp) / ry, (xp - cxp) / rx);
  let da = Math.atan2((-yp - cyp) / ry, (-xp - cxp) / rx) - a0;
  if (fs && da < 0) da += 2 * Math.PI; if (!fs && da > 0) da -= 2 * Math.PI;
  ellipse(cx, cy, rx, ry, phi, a0, da, t, map);
}
function ellipse(cx: number, cy: number, rx: number, ry: number, phi: number, a0: number, da: number, t: PathTracer, map: (x: number, y: number) => Pt2): void {
  const c = Math.cos(phi), s = Math.sin(phi), n = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 4) - 1e-9)), h = da / n, k = (4 / 3) * Math.tan(h / 4);
  const P = (u: number, v: number): Pt2 => map(cx + c * rx * u - s * ry * v, cy + s * rx * u + c * ry * v);
  for (let i = 0; i < n; i++) {
    const a = a0 + i * h, b = a + h, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    t.curve(P(ca - k * sa, sa + k * ca), P(cb + k * sb, sb - k * cb), P(cb, sb));
  }
}

export function svgToDrawing(text: string, opts: Import2DOptions & { /** Fuerza cuántos mm mide una unidad del SVG. */ mmPerUnit?: number; escala?: number } = {}): Import2DResult & { mmPerUnit: number } {
  const svg = [...walkXml(parseXml(text))].find((n) => n.tag === 'svg');
  if (!svg) throw new Error('El archivo no es un SVG válido.');
  const b = new DrawingBuilder(opts);
  const vb = (svg.attrs.viewBox ?? '').trim().split(/[\s,]+/).map(Number);
  const hasVb = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0;
  const w = len(svg.attrs.width), h = len(svg.attrs.height);
  let k = PX;
  if (opts.mmPerUnit) k = opts.mmPerUnit;
  else if (hasVb && w) k = w / vb[2];
  else if (hasVb && h) k = h / vb[3];
  if (!opts.mmPerUnit && !/(mm|cm|in|pt|pc|m)\s*$/i.test(svg.attrs.width ?? svg.attrs.height ?? '')) b.warnings.push('El SVG no declara una medida real (mm, cm, pulgadas): se tomó 1 unidad = 1/96 de pulgada. Comprueba una medida conocida y corrige la escala si hace falta.');
  k *= opts.escala ?? 1;
  const y0 = hasVb ? vb[1] + vb[3] : (h ?? 0) / PX, x0 = hasVb ? vb[0] : 0;
  const base: Mat2 = [k, 0, 0, -k, -x0 * k, y0 * k];

  const ids = new Map<string, XmlNode>(), css = new Map<string, Record<string, string>>();
  const decl = (s: string): Record<string, string> => Object.fromEntries(s.split(';').map((p) => { const i = p.indexOf(':'); return i < 0 ? ['', ''] : [p.slice(0, i).trim(), p.slice(i + 1).replace(/!important/, '').trim()]; }).filter(([a]) => a));
  for (const n of walkXml(svg)) {
    if (n.attrs.id) ids.set(n.attrs.id, n);
    if (n.tag === 'style') for (const m of n.text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g)) for (const sel of m[1].split(',')) css.set(sel.trim(), { ...css.get(sel.trim()), ...decl(m[2]) });
  }
  const styleOf = (n: XmlNode): Record<string, string> => ({ ...n.attrs, ...css.get(n.tag), ...Object.assign({}, ...(n.attrs.class ?? '').split(/\s+/).filter(Boolean).map((c) => css.get(`.${c}`) ?? {})), ...(n.attrs.id ? css.get(`#${n.attrs.id}`) : {}), ...decl(n.attrs.style ?? '') }) as Record<string, string>;

  interface Ctx { m: Mat2; layer: string; stroke?: string; fill?: string; font: number; anchor?: string; depth: number }
  const visit = (n: XmlNode, c: Ctx): void => {
    if (c.depth > 64) { b.warnOnce('Hay elementos <use> anidados sin fin; se cortaron.'); return; }
    if (/^(defs|symbol|clipPath|mask|pattern|marker|linearGradient|radialGradient|filter|metadata|style|script|title|desc|namedview|foreignObject)$/.test(n.tag)) return;
    if (n.tag === 'image') { b.warnOnce('Las imágenes incrustadas del SVG no se importan (solo trazos).'); return; }
    const s = styleOf(n);
    if (s.display === 'none' || s.visibility === 'hidden') return;
    const m = n.attrs.transform ? mul2(c.m, parseTransform(n.attrs.transform)) : c.m;
    const x: Ctx = { ...c, m, stroke: s.stroke ?? c.stroke, fill: s.fill ?? c.fill, anchor: s['text-anchor'] ?? c.anchor, font: s['font-size'] ? (/%|em/.test(s['font-size']) ? c.font : (len(s['font-size']) ?? c.font * PX) / PX) : c.font };
    if (n.tag === 'g' && (n.attrs.groupmode === 'layer' || (c.depth === 0 && n.attrs.id))) x.layer = b.layer(n.attrs.label ?? n.attrs['data-name'] ?? n.attrs.id ?? c.layer);
    const paint = x.stroke && x.stroke !== 'none' ? x.stroke : x.fill && x.fill !== 'none' ? x.fill : undefined;
    const st: Style2D = { layer: x.layer, color: color(paint === 'currentColor' ? undefined : paint) };
    if (st.color === '#000000' || st.color === '#ffffff') delete st.color; // negro del papel = color de la capa
    const map = (px: number, py: number): Pt2 => ap2(m, px, py);
    const t = new PathTracer(b, st), a = n.attrs;
    const drawable = !(x.stroke === 'none' || !x.stroke) || x.fill !== 'none';
    if (n.tag === 'path') { if (drawable && a.d) { try { tracePath(a.d, t, map); } catch (e) { b.warnOnce(`${(e as Error).message} Se omitió la trayectoria.`); } } }
    else if (n.tag === 'line') { t.move(map(n0(a.x1), n0(a.y1))); t.line(map(n0(a.x2), n0(a.y2))); t.flush(false); }
    else if (n.tag === 'polyline' || n.tag === 'polygon') {
      const v = (a.points ?? '').trim().split(/[\s,]+/).map(Number);
      for (let i = 0; i + 1 < v.length; i += 2) { const p = map(v[i], v[i + 1]); if (i) t.line(p); else t.move(p); }
      if (n.tag === 'polygon') t.close(); else t.flush(false);
    } else if (n.tag === 'rect') {
      const [rx0, ry0] = [parseFloat(a.rx), parseFloat(a.ry)], X = n0(a.x), Y = n0(a.y), W = n0(a.width), H = n0(a.height);
      const rx = Math.min(W / 2, Number.isFinite(rx0) ? rx0 : Number.isFinite(ry0) ? ry0 : 0), ry = Math.min(H / 2, Number.isFinite(ry0) ? ry0 : rx);
      if (W > 0 && H > 0) {
        if (rx > 0 && ry > 0) {
          t.move(map(X + rx, Y)); t.line(map(X + W - rx, Y)); ellipse(X + W - rx, Y + ry, rx, ry, 0, -Math.PI / 2, Math.PI / 2, t, map);
          t.line(map(X + W, Y + H - ry)); ellipse(X + W - rx, Y + H - ry, rx, ry, 0, 0, Math.PI / 2, t, map);
          t.line(map(X + rx, Y + H)); ellipse(X + rx, Y + H - ry, rx, ry, 0, Math.PI / 2, Math.PI / 2, t, map);
          t.line(map(X, Y + ry)); ellipse(X + rx, Y + ry, rx, ry, 0, Math.PI, Math.PI / 2, t, map);
        } else { t.move(map(X, Y)); t.line(map(X + W, Y)); t.line(map(X + W, Y + H)); t.line(map(X, Y + H)); }
        t.close();
      }
    } else if (n.tag === 'circle' || n.tag === 'ellipse') {
      const rx = n0(a.r ?? a.rx), ry = n0(a.r ?? a.ry, rx);
      if (rx > 0 && ry > 0) { t.move(map(n0(a.cx) + rx, n0(a.cy))); ellipse(n0(a.cx), n0(a.cy), rx, ry, 0, 0, 2 * Math.PI, t, map); t.close(); }
    } else if (n.tag === 'use') {
      const r = ids.get((a.href ?? a['xlink:href'] ?? '').replace(/^#/, ''));
      if (r) { const mu = mul2(m, [1, 0, 0, 1, n0(a.x), n0(a.y)]); for (const q of r.tag === 'symbol' || r.tag === 'svg' ? r.children : [r]) visit(q, { ...x, m: mu, depth: x.depth + 1 }); }
      return;
    } else if (n.tag === 'text') {
      const run = (q: XmlNode, px: number, py: number, cx: Ctx): void => {
        const qs = styleOf(q), fx = q.attrs.x !== undefined ? n0(q.attrs.x) : px, fy = q.attrs.y !== undefined ? n0(q.attrs.y) : py;
        const f = qs['font-size'] && !/%|em/.test(qs['font-size']) ? (len(qs['font-size']) ?? cx.font * PX) / PX : cx.font;
        const anchor = qs['text-anchor'] ?? cx.anchor;
        if (q.text.trim()) b.text(map(fx, fy), f * 0.72 * Math.hypot(m[2], m[3]), q.text, (Math.atan2(m[1], m[0]) * 180) / Math.PI, st, anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left');
        for (const ch of kids(q, 'tspan')) run(ch, fx, fy, { ...cx, font: f, anchor });
      };
      run(n, 0, 0, x);
      return;
    }
    for (const ch of n.children) visit(ch, { ...x, depth: x.depth + 1 });
  };
  const s0 = styleOf(svg);
  for (const n of svg.children) visit(n, { m: base, layer: '0', stroke: s0.stroke, fill: s0.fill, font: 16, depth: 0 });
  return { ...b.finish(), mmPerUnit: k };
}
