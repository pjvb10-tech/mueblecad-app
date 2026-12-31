import type { WallFace } from '../../src/core/finish';
import { partBounds } from '../../src/core/solids';
import { PLAN_KEYS, PLAN_TITLES, planParts, planShapes } from '../../src/core/viewShapes';
import type { Part } from '../../src/core/types';
import { comoProyecto, LADOS, m2, mm, vanosDe, vanosDeHabitacion, type Casa, type Habitacion, type Mueble, type NotaUbicada, type Vano } from './datos';

/**
 * Planos acotados como dibujo neutro, en mm y con el eje y hacia abajo. Los rótulos tienen tamaño fijo en pantalla (los coloca lienzo.ts
 * según el zoom) y se ocultan mientras no caben en `ancho`; por eso llevan alternativas, de la más completa a la más corta.
 */
export type Elem =
  | { k: 'rect'; x: number; y: number; w: number; h: number; c: string; color?: string; mueble?: string }
  | { k: 'linea'; x1: number; y1: number; x2: number; y2: number; c: string }
  | { k: 'texto'; x: number; y: number; c: string; op: string[][]; ancho: number; alto?: number; vertical?: boolean; /** px de separación respecto del punto (positivo = abajo / derecha) */ dy?: number }
  | { k: 'marca'; x: number; y: number; n: number };
export interface Plano { titulo: string; elems: Elem[]; caja: { x: number; y: number; w: number; h: number } }

const PASO = 30; // px entre cadenas de cotas

/** Una cadena de cotas: `puntos` a lo largo del eje, sobre la línea `pos`; `desde` es donde nacen las líneas auxiliares. */
function cadena(out: Elem[], puntos: number[], pos: number, vertical: boolean, desde: number, esc: number) {
  const ps = [...puntos].sort((a, b) => a - b).filter((p, i, l) => i === 0 || p - l[i - 1] > 2);
  if (ps.length < 2) return;
  const L = (a: number, p: number, b: number, q: number, c: string) => out.push(vertical ? { k: 'linea', x1: p, y1: a, x2: q, y2: b, c } : { k: 'linea', x1: a, y1: p, x2: b, y2: q, c });
  const t = 4 * esc;
  L(ps[0], pos, ps[ps.length - 1], pos, 'cota');
  ps.forEach((p, i) => {
    L(p, desde, p, pos + Math.sign(pos - desde) * t, 'aux');
    L(p - t, pos + (vertical ? -t : t), p + t, pos + (vertical ? t : -t), 'cota');
    if (i === 0) return;
    const m = (p + ps[i - 1]) / 2;
    out.push({ k: 'texto', x: vertical ? pos : m, y: vertical ? m : pos, c: 'cota', op: [[mm(p - ps[i - 1])]], ancho: p - ps[i - 1], vertical, dy: -4 });
  });
}

function caja(elems: Elem[], esc: number): Plano['caja'] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const pon = (x: number, y: number) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
  for (const e of elems) {
    if (e.k === 'rect') { pon(e.x, e.y); pon(e.x + e.w, e.y + e.h); } else if (e.k === 'linea') { pon(e.x1, e.y1); pon(e.x2, e.y2); } else pon(e.x, e.y);
  }
  const m = 16 * esc;
  return { x: x0 - m, y: y0 - m, w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m };
}

const colorDe = (casa: Casa, p: Part) => casa.pub.materiales.find((m) => m.id === p.material)?.color ?? '#cccccc';
const rect = (x0: number, y0: number, x1: number, y1: number, c: string, extra: { color?: string; mueble?: string } = {}): Elem => ({ k: 'rect', x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0), c, ...extra });
/** Lo que se puede tocar de un mueble: su caja, o cada pieza si son sueltas. */
const contornos = (m: Mueble, vista: 'planta' | 'alzado') => (m.suelto[vista] ? m.piezas.map(partBounds) : [m]);
/** Muebles altos (colgantes): en planta van solo como contorno de trazos. */
const colgado = (m: Mueble) => m.min[1] >= 1300;

function muebles(casa: Casa, lista: Mueble[], out: Elem[], rotulos: boolean) {
  const bajos = lista.filter((m) => !colgado(m));
  const piezas = bajos.flatMap((m) => m.piezas.map((p) => ({ p, m, b: partBounds(p) }))).sort((a, b) => a.b.max[1] - b.b.max[1]);
  for (const { p, b } of piezas) out.push(rect(b.min[0], b.min[2], b.max[0], b.max[2], 'pieza', { color: colorDe(casa, p) }));
  for (const m of lista) for (const b of contornos(m, 'planta')) out.push(rect(b.min[0], b.min[2], b.max[0], b.max[2], colgado(m) ? 'colgado' : 'mueble', { mueble: m.nombre }));
  if (rotulos) for (const m of [...bajos].sort((a, b) => b.size[0] * b.size[2] - a.size[0] * a.size[2])) if (!m.suelto.planta) out.push({ k: 'texto', x: (m.min[0] + m.max[0]) / 2, y: (m.min[2] + m.max[2]) / 2, c: 'nombre', op: [[m.corto]], ancho: m.size[0], alto: m.size[2] });
}

const vanoRect = (v: Vano) => (v.hz ? rect(v.a0, v.c0, v.a1, v.c1, claseVano(v)) : rect(v.c0, v.a0, v.c1, v.a1, claseVano(v)));
const claseVano = (v: Vano) => (v.o.unknown ? 'duda' : v.o.kind === 'door' ? 'puerta' : 'ventana');
const textoVano = (v: Vano) => `${v.id} ${mm(v.a1 - v.a0)}×${mm(v.o.h)}`;

function marcas(notas: NotaUbicada[], out: Elem[], sala?: string) {
  for (const n of notas) {
    if (sala ? n.hab !== sala : !n.sala) continue;
    for (const f of n.caras) out.push(f.axis === 'z' ? { k: 'linea', x1: f.a0, y1: f.c, x2: f.a1, y2: f.c, c: n.porDefinir ? 'pendiente' : 'anotado' } : { k: 'linea', x1: f.c, y1: f.a0, x2: f.c, y2: f.a1, c: n.porDefinir ? 'pendiente' : 'anotado' });
    const f = [...n.caras].sort((a, b) => b.a1 - b.a0 - (a.a1 - a.a0))[0];
    // a un cuarto del muro, para no tapar los vanos centrados
    if (f) { const a = f.a0 + (f.a1 - f.a0) * 0.3; out.push(f.axis === 'z' ? { k: 'marca', x: a, y: f.c, n: n.n } : { k: 'marca', x: f.c, y: a, n: n.n }); }
    else if (n.sala) out.push({ k: 'marca', x: n.sala.cx, y: n.sala.z0 + (n.sala.z1 - n.sala.z0) * 0.2, n: n.n });
  }
}

function muros(casa: Casa, out: Elem[], dentro: (x0: number, z0: number, x1: number, z1: number) => boolean = () => true) {
  for (const w of casa.plan!.walls!) if (dentro(w.x0, w.z0, w.x1, w.z1)) out.push(rect(w.x0, w.z0, w.x1, w.z1, 'muro'));
}

/** Planta de toda la casa. `esc` = mm por píxel con el plano entero a la vista. */
export function plantaGeneral(casa: Casa, notas: NotaUbicada[], esc: number): Plano {
  const out: Elem[] = [], plan = casa.plan!, hs = plan.house ?? extension(plan.walls!);
  for (const h of casa.habitaciones) for (const r of h.piso) out.push(rect(r.x0, r.z0, r.x1, r.z1, casa.muebles.some((m) => m.hab === h.sala.id) ? 'piso conmuebles' : 'piso'));
  muebles(casa, casa.muebles, out, false);
  muros(casa, out);
  for (const v of casa.vanos) {
    out.push(vanoRect(v));
    // en los muros verticales, del lado de adentro: fuera van las cotas
    const x = v.c0 > (hs.x0 + hs.x1) / 2 ? v.c0 - 14 * esc : v.c1 + 14 * esc;
    out.push({ k: 'texto', x: v.hz ? (v.a0 + v.a1) / 2 : x, y: v.hz ? v.c1 : (v.a0 + v.a1) / 2, c: claseVano(v), op: [[v.id]], ancho: v.a1 - v.a0, dy: v.hz ? 13 : 4 });
  }
  marcas(notas, out);
  for (const h of casa.habitaciones) {
    const g = [...h.piso].sort((a, b) => Math.min(b.x1 - b.x0, b.z1 - b.z0) - Math.min(a.x1 - a.x0, a.z1 - a.z0))[0];
    out.push({ k: 'texto', x: (g.x0 + g.x1) / 2, y: (g.z0 + g.z1) / 2, c: 'sala', op: [[h.sala.id, ...partir(h.sala.name), m2(h.area)], [h.sala.id, m2(h.area)], [h.sala.id]], ancho: g.x1 - g.x0, alto: g.z1 - g.z0 });
  }
  // cotas interiores junto a cada fachada: la cara más exterior manda y las que quedan detrás no se repiten
  for (const lado of LADOS) {
    const hz = lado === 'norte' || lado === 'sur', menos = lado === 'norte' || lado === 'oeste';
    const borde = lado === 'norte' ? hs.z0 : lado === 'sur' ? hs.z1 : lado === 'oeste' ? hs.x0 : hs.x1;
    const usadas: WallFace[] = [];
    const caras = casa.habitaciones.flatMap((h) => h.caras).filter((f) => f.side === lado && f.a1 - f.a0 > 300 && perimetral(casa, f)).sort((a, b) => (menos ? a.c - b.c : b.c - a.c));
    for (const f of caras) if (!usadas.some((u) => Math.min(u.a1, f.a1) - Math.max(u.a0, f.a0) > 50)) usadas.push(f);
    const pos = borde + (menos ? -1 : 1) * PASO * esc;
    for (const f of usadas) cadena(out, [f.a0, f.a1], pos, !hz, f.c, esc);
    if (menos) cadena(out, hz ? [hs.x0, hs.x1] : [hs.z0, hs.z1], borde - 2 * PASO * esc, !hz, borde, esc);
  }
  return { titulo: 'Planta general', elems: out, caja: caja(out, esc) };
}
const extension = (w: { x0: number; z0: number; x1: number; z1: number }[]) => ({ x0: Math.min(...w.map((q) => q.x0)), z0: Math.min(...w.map((q) => q.z0)), x1: Math.max(...w.map((q) => q.x1)), z1: Math.max(...w.map((q) => q.z1)) });
const perimetral = (casa: Casa, f: WallFace) => casa.plan!.walls!.some((w) => w.kind === 'MP' && (f.axis === 'z'
  ? Math.abs((f.n === 1 ? w.z1 : w.z0) - f.c) < 15 && Math.min(w.x1, f.a1) - Math.max(w.x0, f.a0) > 100
  : Math.abs((f.n === 1 ? w.x1 : w.x0) - f.c) < 15 && Math.min(w.z1, f.a1) - Math.max(w.z0, f.a0) > 100));
/** Nombre en una o dos líneas. */
function partir(s: string): string[] {
  if (s.length < 11) return s ? [s] : [];
  const i = [...s.matchAll(/[ /]/g)].map((q) => q.index).sort((a, b) => Math.abs(a - s.length / 2) - Math.abs(b - s.length / 2))[0];
  return i === undefined ? [s] : [s.slice(0, i + 1).trim(), s.slice(i + 1)];
}

/** Planta de una habitación con sus muros, vanos, muebles y cotas interiores. */
export function plantaHabitacion(casa: Casa, h: Habitacion, notas: NotaUbicada[], esc: number): Plano {
  const out: Elem[] = [];
  const x0 = Math.min(...h.piso.map((r) => r.x0)), x1 = Math.max(...h.piso.map((r) => r.x1)), z0 = Math.min(...h.piso.map((r) => r.z0)), z1 = Math.max(...h.piso.map((r) => r.z1));
  for (const r of h.piso) out.push(rect(r.x0, r.z0, r.x1, r.z1, 'piso'));
  const suyos = casa.muebles.filter((m) => m.hab === h.sala.id);
  // muros recortados a la ventana de la habitación
  const g = 200;
  for (const w of casa.plan!.walls!) {
    const a = Math.max(w.x0, x0 - g), b = Math.min(w.x1, x1 + g), c = Math.max(w.z0, z0 - g), d = Math.min(w.z1, z1 + g);
    if (b - a > 1 && d - c > 1) out.push(rect(a, c, b, d, 'muro'));
  }
  muebles(casa, suyos, out, true);
  const vanos = vanosDeHabitacion(casa, h);
  for (const v of vanos) {
    out.push(vanoRect(v), { k: 'texto', x: v.hz ? (v.a0 + v.a1) / 2 : (v.c0 + v.c1) / 2, y: v.hz ? (v.c0 + v.c1) / 2 : (v.a0 + v.a1) / 2, c: claseVano(v), op: [[textoVano(v)], [v.id]], ancho: v.a1 - v.a0, vertical: !v.hz, dy: 4 });
  }
  marcas(notas, out, h.sala.id);
  if (!suyos.length) out.push({ k: 'texto', x: h.sala.cx, y: h.sala.cz, c: 'sala', op: [[...partir(h.sala.name || h.sala.id), m2(h.area)]], ancho: x1 - x0, alto: z1 - z0 });
  for (const lado of LADOS) {
    const hz = lado === 'norte' || lado === 'sur', menos = lado === 'norte' || lado === 'oeste';
    const borde = (lado === 'norte' ? z0 : lado === 'sur' ? z1 : lado === 'oeste' ? x0 : x1) + (menos ? -1 : 1) * g;
    const caras = h.caras.filter((f) => f.side === lado);
    const puntos = caras.flatMap((f) => [f.a0, f.a1, ...vanosDe(casa, f).flatMap((v) => [Math.max(v.a0, f.a0), Math.min(v.a1, f.a1)])]);
    const s = menos ? -1 : 1;
    cadena(out, puntos, borde + s * 22 * esc, !hz, borde, esc);
    if (new Set(puntos.map(Math.round)).size > 2) cadena(out, hz ? [x0, x1] : [z0, z1], borde + s * (22 + PASO) * esc, !hz, borde, esc);
  }
  return { titulo: `${h.sala.name || h.sala.id}: planta`, elems: out, caja: caja(out, esc) };
}

/** Muros de una habitación que merecen alzado: con vanos o con muebles apoyados. */
export function murosConAlzado(casa: Casa, h: Habitacion): { cara: WallFace; lado: string }[] {
  const caras = h.caras.filter((f) => f.a1 - f.a0 >= 600 && (vanosDe(casa, f).length || apoyados(casa, h, f).length)).sort((a, b) => LADOS.indexOf(a.side) - LADOS.indexOf(b.side) || a.a0 - b.a0);
  return caras.map((cara) => {
    const iguales = caras.filter((f) => f.side === cara.side), ids = vanosDe(casa, cara).map((v) => v.id).join(', ');
    return { cara, lado: `${cara.side}${iguales.length > 1 ? ` ${iguales.indexOf(cara) + 1}` : ''}${ids ? ` · ${ids}` : ''}` };
  });
}
/** Muebles pegados a un muro (a 150 mm o menos). */
function apoyados(casa: Casa, h: Habitacion, f: WallFace): Mueble[] {
  const e = f.axis === 'z' ? 2 : 0, a = f.axis === 'z' ? 0 : 2;
  return casa.muebles.filter((m) => m.hab === h.sala.id && (f.n === 1 ? m.min[e] - f.c : f.c - m.max[e]) <= 150 && (f.n === 1 ? m.max[e] > f.c : m.min[e] < f.c) && Math.min(m.max[a], f.a1) - Math.max(m.min[a], f.a0) > 20 && m.max[1] > 60);
}

/** Alzado de un muro visto desde dentro de la habitación, con lo que tiene apoyado. */
export function alzado(casa: Casa, h: Habitacion, f: WallFace, lado: string, notas: NotaUbicada[], esc: number): Plano {
  const out: Elem[] = [], H = casa.plan!.panelH ?? 2440, e = f.axis === 'z' ? 2 : 0, a = f.axis === 'z' ? 0 : 2;
  // de pie en la habitación: mirando al norte x crece a la derecha; al este, z; al sur y al oeste, al revés
  const inv = f.side === 'sur' || f.side === 'oeste';
  const U = (v: number) => (inv ? f.a1 - v : v - f.a0), L = f.a1 - f.a0;
  const pendiente = notas.filter((n) => n.hab === h.sala.id && n.caras.some((c) => c.side === f.side && Math.abs(c.c - f.c) < 1 && Math.min(c.a1, f.a1) - Math.max(c.a0, f.a0) > 20));
  out.push(rect(0, -H, L, 0, pendiente.some((n) => n.porDefinir) ? 'pared porDefinir' : 'pared'));
  const vanos = vanosDe(casa, f), lista = apoyados(casa, h, f);
  for (const v of vanos) out.push(rect(U(Math.max(v.a0, f.a0)), -v.o.y - v.o.h, U(Math.min(v.a1, f.a1)), -v.o.y, claseVano(v)));
  const piezas = lista.flatMap((m) => m.piezas.map((p) => ({ p, b: partBounds(p) }))).filter(({ b }) => b.max[a] > f.a0 - 1 && b.min[a] < f.a1 + 1).sort((p, q) => (f.n === 1 ? p.b.max[e] - q.b.max[e] : q.b.min[e] - p.b.min[e]));
  for (const { p, b } of piezas) out.push(rect(U(Math.max(b.min[a], f.a0)), -b.max[1], U(Math.min(b.max[a], f.a1)), -b.min[1], p.material === 'vidrio' ? 'pieza cristal' : 'pieza', { color: colorDe(casa, p) }));
  const grandes = lista.filter((m) => !m.suelto.alzado && m.size[a] >= 200 && m.size[1] >= 100);
  for (const m of lista) for (const b of contornos(m, 'alzado')) if (b.max[a] > f.a0 && b.min[a] < f.a1) out.push(rect(U(Math.max(b.min[a], f.a0)), -b.max[1], U(Math.min(b.max[a], f.a1)), -b.min[1], 'mueble', { mueble: m.nombre }));
  for (const m of grandes) out.push({ k: 'texto', x: (U(m.min[a]) + U(m.max[a])) / 2, y: -(m.min[1] + m.max[1]) / 2, c: 'nombre', op: [[m.corto], partir(m.corto)], ancho: m.size[a], alto: m.size[1] });
  for (const v of vanos) out.push({ k: 'texto', x: (U(v.a0) + U(v.a1)) / 2, y: -v.o.y - v.o.h / 2, c: claseVano(v), op: [[v.id, `${mm(v.a1 - v.a0)}×${mm(v.o.h)}`], [v.id]], ancho: v.a1 - v.a0, alto: v.o.h });
  for (const n of pendiente) out.push({ k: 'marca', x: L * 0.06, y: -H * 0.93, n: n.n });
  const tope = (v: number) => Math.max(0, Math.min(L, v));
  const xs = (ms: Mueble[]) => ms.flatMap((m) => [tope(U(m.min[a])), tope(U(m.max[a]))]);
  const altos = grandes.filter(colgado), bajos = grandes.filter((m) => !colgado(m));
  const juntar = (p: number[]) => [...p].sort((q, r) => q - r).filter((v, i, l) => i === 0 || v - l[i - 1] > 8);
  if (bajos.length) cadena(out, juntar([0, L, ...xs(bajos)]), 22 * esc, false, 0, esc);
  cadena(out, [0, L], (bajos.length ? 22 + PASO : 22) * esc, false, 0, esc);
  const arriba = juntar([0, L, ...xs(altos), ...vanos.flatMap((v) => [tope(U(v.a0)), tope(U(v.a1))])]);
  if (arriba.length > 2) cadena(out, arriba, -H - 22 * esc, false, -H, esc);
  const ys = juntar([0, H, ...grandes.filter((m) => m.size[1] >= 300 || m.size[a] >= L * 0.6).flatMap((m) => [m.min[1], Math.min(H, m.max[1])])]);
  if (ys.length > 2) cadena(out, ys.map((y) => -y), -22 * esc, true, 0, esc);
  cadena(out, [-H, 0], -(ys.length > 2 ? 22 + PASO : 22) * esc, true, 0, esc);
  const vy = juntar([0, H, ...vanos.flatMap((v) => [v.o.y, v.o.y + v.o.h])]);
  if (vy.length > 2) cadena(out, vy.map((y) => -y), L + 22 * esc, true, L, esc);
  return { titulo: `${h.sala.name || h.sala.id}: muro ${lado}`, elems: out, caja: caja(out, esc) };
}

/** Proyectos sin plano de casa: las tres vistas acotadas de la pestaña Planos de la aplicación. */
export function vistasMueble(casa: Casa, esc: number): (Plano & { clave: string })[] {
  const pr = comoProyecto(casa.pub);
  // esas vistas omiten lo comprado; si todo lo es (un portón de perfiles, por ejemplo), aquí se dibuja igual
  if (!planParts(pr).length) pr.materials = pr.materials.map((m) => ({ ...m, purchased: false }));
  return PLAN_KEYS.flatMap((clave) => {
    const formas = planShapes(pr, clave);
    if (!formas.length) return [];
    const out: Elem[] = [];
    for (const s of formas) {
      if (s.t === 'rect') out.push({ k: 'rect', x: s.x, y: s.y, w: s.w, h: s.h, c: s.fill ? 'pieza' : 'colgado', color: s.fill });
      else if (s.t === 'line') out.push({ k: 'linea', x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, c: 'cota' });
      else if (s.t === 'text') out.push({ k: 'texto', x: s.x, y: s.y, c: s.color === '#1d4ed8' ? 'nombre' : 'cota', op: [[s.s]], ancho: s.color === '#1d4ed8' ? s.s.length * s.size : Infinity, vertical: !!s.rot, dy: 0 });
    }
    return [{ clave, titulo: PLAN_TITLES[clave], elems: out, caja: caja(out, esc) }];
  });
}
