import type { Nota, Publico } from '../publico';
import { roomWallFaces, facesByWall, type Side, type WallFace } from '../../src/core/finish';
import { rectsArea, roomFloorRects, type FloorRect } from '../../src/core/floor';
import { openingIds, wallAt } from '../../src/core/ids';
import { boundsOf } from '../../src/core/solids';
import { fmtMm } from '../../src/core/units';
import type { FloorPlan, Part, PlanOpening, PlanRoom, Project, Vec3 } from '../../src/core/types';

/** Lecturas del proyecto recibido que comparten el 3D, los planos y las listas. Sin DOM: se prueban solas. */

export interface Mueble { nombre: string; corto: string; piezas: Part[]; min: Vec3; max: Vec3; size: Vec3; hab?: string; /** eje del fondo en planta */ fondo: 0 | 2; /** piezas sueltas (focos, adornos, zócalo): en esa vista su caja no representa nada y se dibujan una a una */ suelto: { planta: boolean; alzado: boolean } }
export interface Vano { id: string; o: PlanOpening; hz: boolean; a0: number; a1: number; /** caras del muro */ c0: number; c1: number }
export interface Habitacion { sala: PlanRoom; piso: FloorRect[]; caras: WallFace[]; area: number }
export interface Casa { pub: Publico; plan?: FloorPlan; habitaciones: Habitacion[]; muebles: Mueble[]; vanos: Vano[] }

export const LADOS: Side[] = ['norte', 'este', 'sur', 'oeste'];
export const mm = (n: number) => fmtMm(Math.round(n));
export const m2 = (n: number) => `${n.toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m²`;
export const nombreHab = (h: Habitacion) => (h.sala.name ? `${h.sala.id} · ${h.sala.name}` : h.sala.id);

/** El visor de escritorio trabaja con un Project completo: lo que no se publica va vacío. */
export const comoProyecto = (p: Publico): Project => ({
  name: p.nombre, kerf: 0, parts: p.piezas, room: p.espacio, plan: p.plano, finishes: p.acabados,
  materials: p.materiales.map((m) => ({ ...m, sheetW: 0, sheetH: 0 })),
});

/** El valor de la lista más próximo a `v` si está a 6 mm o menos; si no, `v`. */
const cerca = (v: number, lista: number[]) => {
  const x = lista.reduce((b, q) => (Math.abs(q - v) < Math.abs(b - v) ? q : b), Infinity);
  return Math.abs(x - v) <= 6 ? x : v;
};

/** Contorno real de una habitación. El piso se calcula en una cuadrícula de 5 mm: sus bordes se llevan a la cara exacta de los muros. */
function habitacion(plan: FloorPlan, sala: PlanRoom): Habitacion | null {
  const caras = roomWallFaces(plan, sala.id);
  if (!caras.length) return null;
  const xs = caras.filter((f) => f.axis === 'x').map((f) => f.c), zs = caras.filter((f) => f.axis === 'z').map((f) => f.c);
  const piso = roomFloorRects(plan, sala.id).map((r) => ({ x0: cerca(r.x0, xs), x1: cerca(r.x1, xs), z0: cerca(r.z0, zs), z1: cerca(r.z1, zs) })).filter((r) => r.x1 - r.x0 > 1 && r.z1 - r.z0 > 1);
  const ajustadas = caras.map((f) => ({ ...f, a0: cerca(f.a0, f.axis === 'z' ? xs : zs), a1: cerca(f.a1, f.axis === 'z' ? xs : zs) })).filter((f) => f.a1 - f.a0 > 1);
  return { sala, piso, caras: ajustadas, area: rectsArea(piso) };
}

const traslape = (r: FloorRect, a: Vec3, b: Vec3) => Math.max(0, Math.min(r.x1, b[0]) - Math.max(r.x0, a[0])) * Math.max(0, Math.min(r.z1, b[2]) - Math.max(r.z0, a[2]));

/** Hacia dónde va el fondo: el espesor de sus frentes y traseras; sin ellos, el lado menor. */
function ejeFondo(piezas: Part[], size: Vec3): 0 | 2 {
  let voto = 0;
  for (const p of piezas) if (/puerta|frente|fondo|trasera/i.test(p.name) && Math.min(p.size[0], p.size[2]) < 40) voto += p.size[2] < p.size[0] ? 1 : -1;
  return voto > 0 || (voto === 0 && size[2] <= size[0]) ? 2 : 0;
}
function sueltas(piezas: Part[], size: Vec3) {
  const llena = (i: number, j: number) => piezas.reduce((s, p) => s + p.size[i] * p.size[j], 0) / Math.max(1, size[i] * size[j]);
  return { planta: piezas.length > 1 && llena(0, 2) < 0.5, alzado: piezas.length > 1 && Math.max(llena(0, 1), llena(2, 1)) < 0.9 };
}

export function leerCasa(pub: Publico): Casa {
  const plan = pub.plano?.walls?.length ? pub.plano : undefined;
  const habitaciones = (plan?.rooms ?? []).flatMap((r) => habitacion(plan!, r) ?? []);
  const grupos = new Map<string, Part[]>();
  for (const p of pub.piezas) (grupos.get(p.group!) ?? grupos.set(p.group!, []).get(p.group!)!).push(p);
  const muebles = [...grupos].map(([nombre, piezas]): Mueble => {
    const b = boundsOf(piezas);
    let hab: string | undefined, mejor = 0;
    for (const h of habitaciones) {
      const s = h.piso.reduce((t, r) => t + traslape(r, b.min, b.max), 0);
      if (s > mejor) { mejor = s; hab = h.sala.id; }
    }
    const resto = nombre.split(' - ').slice(1).join(' - ').trim();
    const corto = resto ? resto[0].toUpperCase() + resto.slice(1) : nombre;
    return { nombre, corto, piezas, ...b, hab, fondo: ejeFondo(piezas, b.size), suelto: sueltas(piezas, b.size) };
  });
  const vanos = plan ? openingIds(plan).map(({ o, id }): Vano => {
    const hz = Math.abs(o.z1 - o.z2) < 1, a0 = hz ? Math.min(o.x1, o.x2) : Math.min(o.z1, o.z2), a1 = hz ? Math.max(o.x1, o.x2) : Math.max(o.z1, o.z2);
    const w = wallAt(plan, hz, hz ? o.z1 : o.x1, a0, a1);
    return { id, o, hz, a0, a1, c0: w.c - w.T / 2, c1: w.c + w.T / 2 };
  }) : [];
  return { pub, plan, habitaciones, muebles, vanos };
}

/** Vanos que cortan una cara. */
export const vanosDe = (casa: Casa, f: WallFace) => casa.vanos.filter((v) => v.hz === (f.axis === 'z') && f.c >= v.c0 - 20 && f.c <= v.c1 + 20 && Math.min(v.a1, f.a1) - Math.max(v.a0, f.a0) > 20);
export const vanosDeHabitacion = (casa: Casa, h: Habitacion) => casa.vanos.filter((v) => h.caras.some((f) => vanosDe(casa, f).includes(v)));
export const tipoVano = (v: Vano) => (v.o.unknown ? 'Por confirmar' : v.o.kind === 'door' ? 'Puerta' : 'Ventana');

export interface NotaUbicada extends Nota { n: number; /** tramos del muro anotado, vistos desde la habitación */ caras: WallFace[]; sala?: PlanRoom }
/** Notas numeradas, con el lugar que señalan. Si el muro o la habitación ya no existen, la nota queda como general. */
export function notasUbicadas(casa: Casa): NotaUbicada[] {
  return casa.pub.notas.map((nota, i) => {
    const sala = casa.habitaciones.find((h) => h.sala.id === nota.hab)?.sala;
    const caras = sala && nota.muro ? facesByWall(casa.plan!, sala.id).filter((f) => f.wall === nota.muro && f.a1 - f.a0 > 20) : [];
    return { ...nota, n: i + 1, sala, caras };
  });
}
/** Muros con acabado por definir, por habitación, para pintarlos lisos. */
export function murosPorDefinir(notas: Nota[]): Record<string, string[]> {
  const r: Record<string, string[]> = {};
  for (const n of notas) if (n.porDefinir && n.hab && n.muro) (r[n.hab] ??= []).push(n.muro);
  return r;
}

export const materialesDe = (casa: Casa, m: Mueble) => {
  const cuenta = new Map<string, number>();
  for (const p of m.piezas) cuenta.set(p.material, (cuenta.get(p.material) ?? 0) + 1);
  return [...cuenta].sort((a, b) => b[1] - a[1]).map(([id]) => casa.pub.materiales.find((x) => x.id === id)?.name ?? 'Sin material');
};
export const medidas = (s: Vec3) => `${mm(s[0])} × ${mm(s[1])} × ${mm(s[2])} mm`;
export const medidasMueble = (m: Mueble) => ({ ancho: m.size[m.fondo === 2 ? 0 : 2], alto: m.size[1], fondo: m.size[m.fondo] });
