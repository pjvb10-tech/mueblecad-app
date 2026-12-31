import { flattenEntities } from '../blocks';
import { dimGeometry, tessellateArc, tessellateCircle, tessellatePoly } from '../geom2d';
import { hatchGeometry } from '../hatch';
import type { Drawing, Entity, Pt2 } from '../types';
import { DrawingBuilder, PathTracer, type Import2DOptions, type Import2DResult, type Style2D } from './vector2d';

/** HPGL / HP-GL/2 (.plt): el idioma de plotters y cortadoras. 1 unidad = 0,025 mm. Cada pluma pasa a una capa. */

const PLU = 0.025;

export function pltToDrawing(text: string, opts: Import2DOptions & { mmPerUnit?: number; escala?: number } = {}): Import2DResult {
  const b = new DrawingBuilder(opts);
  const k = (opts.mmPerUnit ?? PLU) * (opts.escala ?? 1);
  // fuera los escapes de PCL / HP-GL/2 (ESC % -1 B…, ESC E, ESC . x)
  const src = text.replace(/\x1b%-?\d*[A-Z]/g, '').replace(/\x1b\.[A-Z@()][^:;\x1b]*:?/g, '').replace(/\x1b&[^A-Z]*[A-Z]/g, '').replace(/\x1b[E9=]/g, '');
  let i = 0, x = 0, y = 0, down = false, rel = false, pen = 1, term = '\x03', ch = 0.27, dir = 0, rot = 0;
  let sc: number[] | null = null, ip = [0, 0, 10000, 10000], polyMode = false;
  const ignored = new Set<string>();
  /** Unidades de usuario -> mm. */
  const map = (ux: number, uy: number): Pt2 => {
    let px = ux, py = uy;
    if (sc) { px = ip[0] + ((ux - sc[0]) * (ip[2] - ip[0])) / (sc[1] - sc[0]); py = ip[1] + ((uy - sc[2]) * (ip[3] - ip[1])) / (sc[3] - sc[2]); }
    if (rot) { const r = (rot * Math.PI) / 180, c = Math.round(Math.cos(r)), s = Math.round(Math.sin(r)); [px, py] = [c * px - s * py, s * px + c * py]; }
    return [px * k, py * k];
  };
  const style = (): Style2D => ({ layer: `Pluma ${pen}` });
  let t = new PathTracer(b, style());
  const PEN_ACI = [7, 7, 1, 3, 2, 5, 6, 4, 8];
  const newTracer = (): void => { t.flush(false); b.layer(`Pluma ${pen}`, { color: PEN_ACI[pen] ?? 7 }); t = new PathTracer(b, style()); t.move(map(x, y)); };
  b.layer('Pluma 1', { color: 7 });
  const go = (nx: number, ny: number): void => { x = nx; y = ny; if (down) t.line(map(x, y)); else t.move(map(x, y)); };
  const arcTo = (cx: number, cy: number, deg: number): void => {
    const r = Math.hypot(x - cx, y - cy), a0 = Math.atan2(y - cy, x - cx), n = Math.max(1, Math.ceil(Math.abs(deg) / 90));
    for (let q = 1; q <= n; q++) {
      const am = a0 + ((deg * Math.PI) / 180) * ((q - 0.5) / n), ae = a0 + ((deg * Math.PI) / 180) * (q / n);
      const e: [number, number] = [cx + r * Math.cos(ae), cy + r * Math.sin(ae)];
      if (down) t.arc(map(cx + r * Math.cos(am), cy + r * Math.sin(am)), map(e[0], e[1]));
      [x, y] = e;
    }
    if (!down) t.move(map(x, y));
  };
  const rect = (x1: number, y1: number): void => { const u = new PathTracer(b, style()); u.move(map(x, y)); u.line(map(x1, y)); u.line(map(x1, y1)); u.line(map(x, y1)); u.close(); };
  const nums = (): number[] => {
    const m = /^[\s,]*((?:[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?[\s,]*)*)/.exec(src.slice(i, i + 1_000_000))!;
    i += m[0].length;
    return m[1].match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? [];
  };
  while (i < src.length) {
    const c = src[i];
    if (!/[A-Za-z]/.test(c)) { i++; continue; }
    const op = src.slice(i, i + 2).toUpperCase();
    i += 2;
    if (op === 'LB') {
      let e = src.indexOf(term, i);
      if (e < 0) e = src.length;
      const s = src.slice(i, e).replace(/[\x00-\x1f]/g, ' ');
      i = e + 1;
      b.text(map(x, y), ch * 10 * (opts.escala ?? 1), s, dir, style());
      continue;
    }
    if (op === 'DT') { const c1 = src[i]; if (c1 && c1 !== ';') { term = c1; i++; if (src[i] === ',') { i += 2; } } else term = '\x03'; continue; }
    if (op === 'CO') { const m = /^\s*"[^"]*"/.exec(src.slice(i, i + 5000)); if (m) i += m[0].length; continue; }
    if (op === 'PE') { // polilínea codificada
      const e = src.indexOf(';', i), s = src.slice(i, e < 0 ? src.length : e);
      i = e < 0 ? src.length : e + 1;
      decodePe(s, (dx, dy, abs, up) => { down = !up; go(abs ? dx : x + dx, abs ? dy : y + dy); down = true; }, (p) => { pen = p; newTracer(); });
      continue;
    }
    const v = nums();
    switch (op) {
      case 'IN': case 'DF': rel = false; sc = null; rot = op === 'IN' ? 0 : rot; dir = 0; if (op === 'IN') { down = false; ip = [0, 0, 10000, 10000]; } break;
      case 'SP': pen = Math.max(0, Math.round(v[0] ?? 0)) || pen; newTracer(); break;
      case 'PU': case 'PD': case 'PA': case 'PR':
        if (op === 'PU') down = false; else if (op === 'PD') down = true; else rel = op === 'PR';
        for (let q = 0; q + 1 < v.length; q += 2) go(rel ? x + v[q] : v[q], rel ? y + v[q + 1] : v[q + 1]);
        break;
      case 'AA': case 'AR': if (v.length >= 3) arcTo(op === 'AR' ? x + v[0] : v[0], op === 'AR' ? y + v[1] : v[1], v[2]); break;
      case 'AT': case 'RT': if (v.length >= 4) { const o = op === 'RT' ? [x, y] : [0, 0]; const e: [number, number] = [o[0] + v[2], o[1] + v[3]]; if (down) t.arc(map(o[0] + v[0], o[1] + v[1]), map(e[0], e[1])); else t.move(map(e[0], e[1])); [x, y] = e; } break;
      case 'BZ': case 'BR':
        for (let q = 0; q + 5 < v.length; q += 6) { const o = op === 'BR' ? [x, y] : [0, 0]; const e: [number, number] = [o[0] + v[q + 4], o[1] + v[q + 5]]; if (down) t.curve(map(o[0] + v[q], o[1] + v[q + 1]), map(o[0] + v[q + 2], o[1] + v[q + 3]), map(e[0], e[1])); else t.move(map(e[0], e[1])); [x, y] = e; }
        break;
      case 'CI': if (v[0]) { const r = Math.abs(v[0]); const u = new PathTracer(b, style()); u.move(map(x + r, y)); u.arc(map(x, y + r), map(x - r, y)); u.arc(map(x, y - r), map(x + r, y)); u.close(); } break;
      case 'EA': case 'RA': if (v.length >= 2) rect(v[0], v[1]); break;
      case 'ER': case 'RR': if (v.length >= 2) rect(x + v[0], y + v[1]); break;
      case 'IP': ip = v.length >= 4 ? v.slice(0, 4) : v.length === 2 ? [v[0], v[1], v[0] + ip[2] - ip[0], v[1] + ip[3] - ip[1]] : [0, 0, 10000, 10000]; break;
      case 'SC':
        if (v.length >= 4 && v[0] !== v[1] && v[2] !== v[3]) { sc = v[4] === 2 ? [v[0], v[0] + v[1] * (ip[2] - ip[0] || 1), v[2], v[2] + v[3] * (ip[3] - ip[1] || 1)] : v.slice(0, 4); if (v[4] === 2) sc = [v[0], v[0] + (ip[2] - ip[0]) / v[1], v[2], v[2] + (ip[3] - ip[1]) / v[3]]; b.warnOnce('El archivo usa escala propia del plotter (SC): comprueba una medida conocida.'); }
        else sc = null;
        break;
      case 'RO': rot = v[0] ?? 0; break;
      case 'SI': if (v[1]) ch = Math.abs(v[1]); break;
      case 'DI': dir = v.length >= 2 ? (Math.atan2(v[1], v[0]) * 180) / Math.PI : 0; break;
      case 'PM': polyMode = (v[0] ?? 0) === 0; if (!polyMode) t.flush(true); break;
      case 'LT': case 'PW': case 'WU': case 'VS': case 'FS': case 'AS': case 'NP': case 'PG': case 'EP': case 'FP': case 'FT': case 'SS': case 'SA': case 'SD': case 'AD': case 'CS': case 'CA': case 'SR': case 'SL': case 'LO': case 'QL': case 'PS': case 'BP': case 'MC': case 'PP': case 'TR': case 'LA': case 'CT': case 'CR': case 'PC': case 'OE': case 'OI': case 'OS': case 'VN': case 'VA': case 'IW': case 'EC': case 'MG': case 'AF': case 'AH': case 'RP': case 'WG': case 'EW': case 'DR': case 'UL': case 'AC': case 'NR': break;
      default: ignored.add(op);
    }
  }
  t.flush(false);
  if (ignored.size) b.warnings.push(`Órdenes HPGL no reconocidas (ignoradas): ${[...ignored].slice(0, 12).join(', ')}.`);
  return b.finish();
}

/** Decodifica una orden PE (base 64 por omisión, base 32 con «7»). */
function decodePe(s: string, move: (x: number, y: number, abs: boolean, up: boolean) => void, pen: (n: number) => void): void {
  let i = 0, seven = false, frac = 0, abs = false, up = false;
  const val = (): number | null => {
    let v = 0, m = 1;
    const base = seven ? 32 : 64;
    while (i < s.length) {
      const c = s.charCodeAt(i++) & (seven ? 0x7f : 0xff);
      const last = seven ? c >= 95 : c >= 191, d = c - (seven ? (last ? 95 : 63) : last ? 191 : 63);
      if (d < 0) continue;
      v += d * m; m *= base;
      if (last) return ((v & 1 ? -1 : 1) * Math.floor(v / 2)) / 2 ** frac;
    }
    return null;
  };
  while (i < s.length) {
    const c = s[i];
    if (c === '7') { seven = true; i++; } else if (c === ':') { i++; const p = val(); if (p !== null) pen(Math.max(1, Math.round(p))); }
    else if (c === '<') { up = true; i++; } else if (c === '=') { abs = true; i++; } else if (c === '>') { i++; const f = val(); frac = f ?? 0; }
    else if (s.charCodeAt(i) < 63) i++;
    else { const X = val(), Y = val(); if (X === null || Y === null) return; move(X, Y, abs, up); up = false; abs = false; }
  }
}

/** Entidades visibles como polilíneas simples por capa (para plotters y otros formatos sin curvas). */
export function flattenToPaths(d: Drawing, tol = 0.05): { layer: string; pts: Pt2[]; closed: boolean }[] {
  const out: { layer: string; pts: Pt2[]; closed: boolean }[] = [];
  for (const e of flattenEntities(d, { visibleOnly: true }) as Entity[]) {
    const add = (pts: Pt2[], closed = false): void => { if (pts.length > 1) out.push({ layer: e.layer, pts, closed }); };
    if (e.type === 'line') add([e.a, e.b]);
    else if (e.type === 'poly') add(tessellatePoly(e, tol), !!e.closed);
    else if (e.type === 'circle') add(tessellateCircle(e.c, e.r, tol), true);
    else if (e.type === 'arc') add(tessellateArc(e.c, e.r, e.a0, e.a1, tol));
    else if (e.type === 'dim') for (const [a, b] of dimGeometry(e).lines) add([a, b]);
    else if (e.type === 'hatch') for (const [a, b] of hatchGeometry(e).segments) add([a, b]);
  }
  return out;
}

/** Dibujo -> HPGL a escala 1:1. Una pluma por capa. Los textos salen con LB (letra del plotter). */
export function drawingToPlt(d: Drawing): string {
  const paths = flattenToPaths(d);
  let x0 = Infinity, y0 = Infinity;
  for (const p of paths) for (const q of p.pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); }
  if (!Number.isFinite(x0)) throw new Error('El dibujo no tiene trazos visibles que exportar.');
  const X = (p: Pt2): string => `${Math.round((p[0] - x0) / PLU)},${Math.round((p[1] - y0) / PLU)}`;
  const out = ['IN;', 'PA;'];
  const layers = [...new Set([...paths.map((p) => p.layer), ...d.entities.map((e) => e.layer)])];
  layers.forEach((l, i) => {
    out.push(`SP${(i % 8) + 1};`);
    for (const p of paths) if (p.layer === l) out.push(`PU${X(p.pts[0])};PD${[...p.pts.slice(1), ...(p.closed ? [p.pts[0]] : [])].map(X).join(',')};`);
    for (const e of flattenEntities(d, { visibleOnly: true })) if (e.type === 'text' && e.layer === l) {
      const r = ((e.rot ?? 0) * Math.PI) / 180;
      out.push(`PU${X(e.p)};SI${(e.h * 0.07).toFixed(3)},${(e.h / 10).toFixed(3)};DI${Math.cos(r).toFixed(4)},${Math.sin(r).toFixed(4)};LB${e.s.normalize('NFD').replace(/[^\x20-\x7e]/g, '')}\x03`);
    }
  });
  out.push('PU;', 'SP0;');
  return out.join('\n') + '\n';
}
