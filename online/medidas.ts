import { claddingRects, facesByWall, faceOpenings, roomWallFaces, type Side } from '../src/core/finish';
import { rectsArea, roomFloorRects, type FloorRect } from '../src/core/floor';
import { groupOf } from '../src/core/furniture';
import { openingIds, wallRuns } from '../src/core/ids';
import { boundsOf, partBounds } from '../src/core/solids';
import type { FloorPlan, Part, Project, Vec3 } from '../src/core/types';

/** Mediciones de solo lectura para los agentes. Todo en mm (áreas en m²), con la caja envolvente de cada pieza ya girada. */
const r1 = (n: number) => Math.round(n * 10) / 10, m2 = (n: number) => Math.round(n / 1e4) / 100;
type Caja = { min: Vec3; max: Vec3 };

const planDe = (p: Project): FloorPlan => { if (!p.plan?.rooms?.length) throw new Error('El proyecto no tiene plano con habitaciones.'); return p.plan; };
function salaDe(p: Project, id: string) {
  const plan = planDe(p), sala = plan.rooms!.find((r) => r.id === id);
  if (!sala) throw new Error(`No existe la habitación ${id}. Habitaciones: ${plan.rooms!.map((r) => r.id).join(', ')}.`);
  return { plan, sala };
}
const enPiso = (piso: FloorRect[], c: Caja) => piso.reduce((s, r) => s + Math.max(0, Math.min(r.x1, c.max[0]) - Math.max(r.x0, c.min[0])) * Math.max(0, Math.min(r.z1, c.max[2]) - Math.max(r.z0, c.min[2])), 0);
const mueblesDe = (p: Project) => {
  const g = new Map<string, Part[]>();
  for (const q of p.parts) { const n = groupOf(q); (g.get(n) ?? g.set(n, []).get(n)!).push(q); }
  return g;
};
/** Habitación donde está la mayor parte de una caja. */
export function habitacionDe(p: Project, c: Caja): string | undefined {
  let mejor = 0, id: string | undefined;
  for (const r of p.plan?.rooms ?? []) {
    if (c.max[0] < r.x0 || c.min[0] > r.x1 || c.max[2] < r.z0 || c.min[2] > r.z1) continue;
    const a = enPiso(roomFloorRects(p.plan!, r.id), c);
    if (a > mejor) { mejor = a; id = r.id; }
  }
  return id;
}

/** Piso, perímetro y superficie de cada muro de una habitación, con y sin vanos. */
export function medirHabitacion(p: Project, id: string, soloMuro?: string) {
  const { plan, sala } = salaDe(p, id);
  const H = plan.panelH ?? 2440, piso = roomFloorRects(plan, id), todas = facesByWall(plan, id);
  const caras = soloMuro ? todas.filter((f) => f.wall === soloMuro) : todas;
  if (soloMuro && !caras.length) throw new Error(`El muro ${soloMuro} no rodea ${id}. Muros: ${[...new Set(todas.map((f) => f.wall).filter(Boolean))].join(', ')}.`);
  const ids = openingIds(plan);
  const muros = caras.map((f) => {
    const largo = f.a1 - f.a0, vanos = faceOpenings(plan, f), neta = claddingRects(f.a0, f.a1, H, vanos).reduce((s, q) => s + (q.u1 - q.u0) * (q.y1 - q.y0), 0);
    return {
      muro: f.wall, lado: f.side as Side, largo: r1(largo), alto: H, m2: m2(largo * H), m2SinVanos: m2(neta),
      vanos: ids.filter(({ o }) => faceOpenings({ ...plan, openings: [o] }, f).length).map(({ o, id: v }) => ({ clave: v, ancho: r1(Math.hypot(o.x2 - o.x1, o.z2 - o.z1)), alto: r1(o.h), antepecho: r1(o.y) })),
    };
  });
  const suma = (k: 'm2' | 'm2SinVanos') => Math.round(muros.reduce((s, m) => s + m[k], 0) * 100) / 100;
  const area = rectsArea(piso);
  return {
    habitacion: id, nombre: sala.name, alto: H,
    ...(soloMuro ? {} : { pisoM2: Math.round(area * 100) / 100, volumenM3: Math.round(area * H / 10) / 100, perimetro: r1(muros.reduce((s, m) => s + m.largo, 0)) }),
    muros, totalMurosM2: suma('m2'), totalMurosSinVanosM2: suma('m2SinVanos'),
    nota: 'Medidas de cara a cara de panel, sin revestimientos. Verificar en obra.',
  };
}

export interface Referencia { mueble?: string; pieza?: string; muro?: string; vano?: string; punto?: number[] }
function cajaDe(p: Project, r: Referencia): Caja & { que: string } {
  const dadas = Object.entries(r).filter(([, v]) => v !== undefined);
  if (dadas.length !== 1) throw new Error('Cada extremo se indica con uno solo de: mueble, pieza, muro, vano o punto.');
  if (r.punto) return { min: r.punto as Vec3, max: r.punto as Vec3, que: `punto ${r.punto.join(', ')}` };
  if (r.pieza) { const q = p.parts.find((x) => x.id === r.pieza); if (!q) throw new Error(`No existe la pieza ${r.pieza}.`); return { ...partBounds(q), que: q.name }; }
  if (r.mueble) { const g = mueblesDe(p).get(r.mueble); if (!g) throw new Error(`No existe el mueble «${r.mueble}».`); return { ...boundsOf(g), que: r.mueble }; }
  const plan = planDe(p), H = plan.panelH ?? 2440;
  if (r.muro) { const w = wallRuns(plan).find((x) => x.id === r.muro); if (!w) throw new Error(`No existe el muro ${r.muro}.`); return { min: [w.x0, 0, w.z0], max: [w.x1, H, w.z1], que: `muro ${w.id}` }; }
  const v = openingIds(plan).find((x) => x.id === r.vano);
  if (!v) throw new Error(`No existe el vano ${r.vano}.`);
  const o = v.o;
  return { min: [Math.min(o.x1, o.x2), o.y, Math.min(o.z1, o.z2)], max: [Math.max(o.x1, o.x2), o.y + o.h, Math.max(o.z1, o.z2)], que: v.id };
}
/** Distancia entre dos cosas: el hueco libre entre sus cajas por eje, la distancia más corta y la de centro a centro. */
export function medirDistancia(p: Project, desde: Referencia, hasta: Referencia) {
  const a = cajaDe(p, desde), b = cajaDe(p, hasta);
  const hueco = [0, 1, 2].map((i) => r1(Math.max(0, b.min[i] - a.max[i], a.min[i] - b.max[i])));
  const c = [0, 1, 2].map((i) => r1((b.min[i] + b.max[i] - a.min[i] - a.max[i]) / 2));
  return {
    desde: a.que, hasta: b.que, distanciaMinima: r1(Math.hypot(...hueco)), huecoPorEje: { x: hueco[0], y: hueco[1], z: hueco[2] },
    seSolapan: hueco.every((h) => h === 0) && [0, 1, 2].every((i) => Math.min(a.max[i], b.max[i]) - Math.max(a.min[i], b.min[i]) > 0.5),
    centroACentro: { x: c[0], y: c[1], z: c[2], total: r1(Math.hypot(...c)) },
  };
}

/** Un mueble con lo que tiene alrededor: distancia a cada muro de su habitación, a los vecinos, al piso y al cielo. */
export function medirMueble(p: Project, nombre: string) {
  const grupos = mueblesDe(p), g = grupos.get(nombre);
  if (!g) throw new Error(`No existe el mueble «${nombre}». Usa list_furniture.`);
  const b = boundsOf(g), sala = habitacionDe(p, b), H = p.plan?.panelH ?? p.room?.height;
  const cruza = (i: number, q: Caja) => Math.min(q.max[i], b.max[i]) - Math.max(q.min[i], b.min[i]) > 1;
  const libres: Record<string, { mm: number; hasta: string }> = {};
  const anotar = (dir: string, mm: number, hasta: string) => { if (mm >= -1 && (!libres[dir] || mm < libres[dir].mm)) libres[dir] = { mm: r1(Math.max(0, mm)), hasta }; };
  if (sala) for (const f of roomWallFaces(p.plan!, sala)) {
    const e = f.axis === 'z' ? 2 : 0, a = f.axis === 'z' ? 0 : 2;
    if (Math.min(f.a1, b.max[a]) - Math.max(f.a0, b.min[a]) <= 1) continue;
    anotar(f.side, f.n === 1 ? b.min[e] - f.c : f.c - b.max[e], 'muro');
  }
  for (const [otro, piezas] of grupos) {
    if (otro === nombre) continue;
    const q = boundsOf(piezas);
    if (!cruza(1, q)) continue;
    if (cruza(2, q)) { anotar('oeste', b.min[0] - q.max[0], otro); anotar('este', q.min[0] - b.max[0], otro); }
    if (cruza(0, q)) { anotar('norte', b.min[2] - q.max[2], otro); anotar('sur', q.min[2] - b.max[2], otro); }
  }
  return {
    mueble: nombre, piezas: g.length, medidas: { x: r1(b.size[0]), alto: r1(b.size[1]), z: r1(b.size[2]) }, posicion: b.min.map(r1), habitacion: sala,
    alturaDesdePiso: r1(b.min[1]), ...(H ? { hastaCielo: r1(H - b.max[1]) } : {}), espacioLibre: libres,
  };
}

const CELDA = 50;
/** Espacio libre de una habitación a cierta altura: superficie, mayor rectángulo despejado y si cabe algo de un tamaño dado. */
export function espacioLibre(p: Project, id: string, o: { hastaAltura?: number; ancho?: number; fondo?: number } = {}) {
  const { plan, sala } = salaDe(p, id), piso = roomFloorRects(plan, id), alto = o.hastaAltura ?? 2000;
  if ((sala.x1 - sala.x0) * (sala.z1 - sala.z0) > 4e9) throw new Error('La habitación es demasiado grande para calcular el espacio libre.');
  const X0 = Math.min(...piso.map((r) => r.x0)), Z0 = Math.min(...piso.map((r) => r.z0));
  const nx = Math.ceil((Math.max(...piso.map((r) => r.x1)) - X0) / CELDA), nz = Math.ceil((Math.max(...piso.map((r) => r.z1)) - Z0) / CELDA);
  // celda libre: su centro está sobre el piso y ninguna pieza la ocupa por debajo de la altura
  const g = new Uint8Array(nx * nz);
  const marcar = (x0: number, z0: number, x1: number, z1: number, v: number, entera: boolean) => {
    const a = (n: number, c0: number) => (entera ? Math.floor((n - c0) / CELDA) : Math.ceil((n - c0) / CELDA - 0.5)), b = (n: number, c0: number) => (entera ? Math.ceil((n - c0) / CELDA) : Math.floor((n - c0) / CELDA + 0.5));
    for (let j = Math.max(0, a(z0, Z0)); j < Math.min(nz, b(z1, Z0)); j++) for (let i = Math.max(0, a(x0, X0)); i < Math.min(nx, b(x1, X0)); i++) g[j * nx + i] = v;
  };
  for (const r of piso) marcar(r.x0, r.z0, r.x1, r.z1, 1, false);
  for (const q of p.parts) {
    const b = partBounds(q);
    if (b.min[1] < alto && b.max[1] > 20) marcar(b.min[0] + 1, b.min[2] + 1, b.max[0] - 1, b.max[2] - 1, 0, true); // lo plano (alfombras) no estorba
  }
  const libres = g.reduce((s, v) => s + v, 0);
  // mayor rectángulo de celdas libres, por columnas de altura acumulada
  let mejor = { area: 0, x: 0, z: 0, w: 0, h: 0 }, cabe: { x: number; z: number; girado: boolean } | null = null;
  const col = new Int32Array(nx), W = Math.ceil((o.ancho ?? 0) / CELDA), F = Math.ceil((o.fondo ?? 0) / CELDA);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) col[i] = g[j * nx + i] ? col[i] + 1 : 0;
    const pila: number[] = [];
    for (let i = 0; i <= nx; i++) {
      while (pila.length && (i === nx || col[pila[pila.length - 1]] >= col[i])) {
        const h = col[pila.pop()!], desde = pila.length ? pila[pila.length - 1] + 1 : 0, w = i - desde;
        if (w * h > mejor.area) mejor = { area: w * h, x: desde, z: j - h + 1, w, h };
        if (!cabe && W && F) for (const [a, b, girado] of [[W, F, false], [F, W, true]] as const) if (!cabe && w >= a && h >= b) cabe = { x: r1(X0 + desde * CELDA), z: r1(Z0 + (j - h + 1) * CELDA), girado };
      }
      pila.push(i);
    }
  }
  return {
    habitacion: id, nombre: sala.name, hastaAltura: alto, pisoM2: Math.round(rectsArea(piso) * 100) / 100, libreM2: m2(libres * CELDA * CELDA),
    mayorRectangulo: { x: r1(X0 + mejor.x * CELDA), z: r1(Z0 + mejor.z * CELDA), ancho: mejor.w * CELDA, fondo: mejor.h * CELDA },
    ...(W && F ? { cabe: cabe ? { si: true, posicion: { x: cabe.x, z: cabe.z }, girado90: cabe.girado } : { si: false } } : {}),
    nota: `Cálculo con celdas de ${CELDA} mm. No descuenta el giro de las puertas ni el paso para circular.`,
  };
}
