import { groupOf, nextId } from '../src/core/furniture';
import type { CabinetSpec, Part, Project, Room } from '../src/core/types';

/**
 * Lo que la edición en la página cambia de un proyecto, sin mandar el proyecto entero: piezas, parámetros de los muebles, espacio y nombre.
 * Lo usan el navegador (que calcula la diferencia) y el servidor (que la aplica sobre lo guardado y valida el resultado). Sin DOM ni red.
 */
export interface Parche {
  nuevas?: Part[];
  /** Por id, solo los campos que cambian; null quita el campo. */
  cambiadas?: Record<string, Record<string, unknown>>;
  quitadas?: string[];
  /** Parámetros del generador por mueble; null los quita. */
  muebles?: Record<string, CabinetSpec | null>;
  espacio?: Room | null;
  nombre?: string;
}

/** Texto que identifica un valor, sin que importe el orden de sus campos ni los que están sin definir. */
export const firma = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).filter(([, y]) => y !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x)) ?? '';
const igual = (a: unknown, b: unknown) => a === b || firma(a) === firma(b);
const simple = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** Copia para editar: cada pieza es otro objeto, pero comparte lo pesado (mallas, perfiles), que las operaciones reemplazan y no modifican por dentro. */
export const copiar = (p: Project): Project => ({ ...p, parts: p.parts.map((x) => ({ ...x })), ...(p.cabinets ? { cabinets: { ...p.cabinets } } : {}) });

export function diferencia(antes: Project, ahora: Project): Parche {
  const out: Parche = {}, viejas = new Map(antes.parts.map((p) => [p.id, p])), ids = new Set(ahora.parts.map((p) => p.id));
  const nuevas: Part[] = [], cambiadas: NonNullable<Parche['cambiadas']> = {};
  for (const p of ahora.parts) {
    const v = viejas.get(p.id);
    if (!v) { nuevas.push(simple(p)); continue; }
    const campos: Record<string, unknown> = {}, a = v as unknown as Record<string, unknown>, b = p as unknown as Record<string, unknown>;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!igual(a[k], b[k])) campos[k] = b[k] === undefined ? null : simple(b[k]);
    if (Object.keys(campos).length) cambiadas[p.id] = campos;
  }
  const quitadas = antes.parts.filter((p) => !ids.has(p.id)).map((p) => p.id);
  if (nuevas.length) out.nuevas = nuevas;
  if (Object.keys(cambiadas).length) out.cambiadas = cambiadas;
  if (quitadas.length) out.quitadas = quitadas;
  const muebles: NonNullable<Parche['muebles']> = {}, c0 = antes.cabinets ?? {}, c1 = ahora.cabinets ?? {};
  for (const k of new Set([...Object.keys(c0), ...Object.keys(c1)])) if (!igual(c0[k], c1[k])) muebles[k] = c1[k] ? simple(c1[k]) : null;
  if (Object.keys(muebles).length) out.muebles = muebles;
  if (!igual(antes.room, ahora.room)) out.espacio = ahora.room ? simple(ahora.room) : null;
  if (antes.name !== ahora.name) out.nombre = ahora.name;
  return out;
}
export const vacio = (p: Parche) => !Object.keys(p).length;

const propio = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
/** Nombres que en un objeto de JavaScript no son un dato. */
const PROHIBIDOS = ['__proto__', 'constructor', 'prototype'];

/** Aplica un parche sobre `p`. Lanza, sin garantías sobre lo ya aplicado, si se refiere a algo que no está: quien llama trabaja sobre una copia. */
export function aplicarParche(p: Project, x: Parche): void {
  const quitar = new Set(x.quitadas ?? []), estan = new Map(p.parts.map((q) => [q.id, q]));
  for (const id of quitar) if (!estan.has(id)) throw new Error('Una de las piezas que se quitan ya no existe.');
  for (const [id, campos] of Object.entries(x.cambiadas ?? {})) {
    const q = estan.get(id) as unknown as Record<string, unknown> | undefined;
    if (!q || quitar.has(id)) throw new Error('Una de las piezas que se cambian ya no existe.');
    for (const [k, v] of Object.entries(campos)) {
      if (k === 'id' || PROHIBIDOS.includes(k)) throw new Error('El cambio no es válido.');
      if (v === null) delete q[k]; else q[k] = v;
    }
  }
  if (quitar.size) p.parts = p.parts.filter((q) => !quitar.has(q.id));
  const ids = new Set(p.parts.map((q) => q.id));
  for (const q of x.nuevas ?? []) {
    if (ids.has(q.id)) throw new Error('Ya hay una pieza con ese identificador.');
    ids.add(q.id); p.parts.push(q);
  }
  for (const [k, v] of Object.entries(x.muebles ?? {})) {
    if (PROHIBIDOS.includes(k)) throw new Error('El cambio no es válido.');
    if (v) (p.cabinets ??= {})[k] = v; else if (p.cabinets) delete p.cabinets[k];
  }
  if (propio(x, 'espacio')) { if (x.espacio) p.room = x.espacio; else delete p.room; }
  if (x.nombre !== undefined) p.name = x.nombre;
}

const ESPACIO = '\u0000espacio', NOMBRE = '\u0000nombre';
/** Un proyecto en unidades que se comparan enteras: cada mueble (piezas y parámetros), el espacio y el nombre. */
function unidades(p: Project): Map<string, string> {
  const g = new Map<string, unknown[]>();
  const de = (k: string) => g.get(k) ?? g.set(k, []).get(k)!;
  // el orden de las piezas no cuenta: solo lo que son
  for (const q of [...p.parts].sort((a, b) => (a.id < b.id ? -1 : 1))) de(groupOf(q)).push(q);
  const m = new Map([...g].map(([k, l]) => [k, firma([l, p.cabinets?.[k]])]));
  m.set(ESPACIO, firma(p.room)); m.set(NOMBRE, p.name);
  return m;
}

export interface Fusion { proyecto: Project; /** Lo que cambió en los dos lados, y distinto, en palabras. */ choques: string[] }
/**
 * Junta lo mío con lo que guardó otro (un agente, otra pestaña), partiendo los dos de `base`. Manda quien cambió cada mueble; lo que cambiaron
 * los dos se devuelve en `choques` y se resuelve con `mio`: nunca se decide en silencio.
 */
export function fusionar(base: Project, mio: Project, otro: Project, elegirMio = false): Fusion {
  const b = unidades(base), m = unidades(mio), o = unidades(otro), mias = new Set<string>(), choques: string[] = [];
  for (const k of new Set([...b.keys(), ...m.keys(), ...o.keys()])) {
    if (m.get(k) === b.get(k) || m.get(k) === o.get(k)) continue;
    if (o.get(k) !== b.get(k)) { choques.push(k === ESPACIO ? 'las medidas del espacio' : k === NOMBRE ? 'el nombre del proyecto' : `«${k}»`); if (!elegirMio) continue; }
    mias.add(k);
  }
  const r = copiar(otro), porId = new Map(mio.parts.map((q) => [q.id, q])), puestas = new Set<string>(), deBase = new Set(base.parts.map((q) => q.id));
  r.parts = r.parts.flatMap((q) => {
    if (!mias.has(groupOf(q))) { puestas.add(q.id); return [q]; }
    const n = porId.get(q.id);
    if (!n || !mias.has(groupOf(n))) return [];
    puestas.add(q.id);
    return [{ ...n }];
  });
  for (const q of mio.parts) {
    if (!mias.has(groupOf(q)) || porId.get(q.id) !== q) continue;
    const ya = puestas.has(q.id);
    if (!ya) { r.parts.push({ ...q }); puestas.add(q.id); continue; }
    if (deBase.has(q.id) || r.parts.some((x) => x.id === q.id && mias.has(groupOf(x)))) continue; // ya está puesta, o cambió de mueble y el otro lado la conservó
    r.parts.push({ ...q, id: nextId(r) }); // los dos agregaron piezas nuevas con el mismo número
  }
  for (const k of mias) {
    if (k === ESPACIO) { if (mio.room) r.room = mio.room; else delete r.room; } else if (k === NOMBRE) r.name = mio.name;
    else if (mio.cabinets?.[k]) (r.cabinets ??= {})[k] = mio.cabinets[k]; else if (r.cabinets) delete r.cabinets[k];
  }
  return { proyecto: r, choques };
}
