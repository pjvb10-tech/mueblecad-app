import type { CabinetClearance, CabinetSpec, HingeModel, HingeOptions, Project, ProjectFittings, SlideModel, SlideOptions } from './types';

/**
 * Correderas y bisagras. La biblioteca de un proyecto son los modelos incluidos más los suyos (project.fittings), así que viaja en su .mcad.
 * Los incluidos son puntos de partida genéricos, sin marca: las holguras que valen son las de la ficha del herraje que se compre.
 */
export const CONFIRM = 'Valores genéricos: confírmalos con la ficha del fabricante antes de cortar.';

const LENGTHS = [250, 300, 350, 400, 450, 500, 550, 600];
export const BUILTIN_SLIDES: SlideModel[] = [
  { id: 'lateral', name: 'Corredera lateral genérica', type: 'lateral', lengths: LENGTHS, side: 13, top: 20, bottom: 10, rear: 10, note: CONFIRM },
  { id: 'oculta', name: 'Corredera oculta genérica', type: 'oculta', lengths: LENGTHS, side: 5, top: 20, bottom: 15, rear: 10, note: CONFIRM },
];
const COUNTS = [{ upTo: 900, qty: 2 }, { upTo: 1600, qty: 3 }, { qty: 4 }];
export const BUILTIN_HINGES: HingeModel[] = [
  { id: 'recta', name: 'Bisagra recta genérica (tapa el lateral)', overlay: 16, angle: 110, between: 3, margin: 2, counts: COUNTS, note: CONFIRM },
  { id: 'media', name: 'Bisagra de medio recubrimiento genérica (lateral compartido)', overlay: 8, angle: 110, between: 3, margin: 2, counts: COUNTS, note: CONFIRM },
];

const merge = <T extends { id: string }>(base: T[], own: T[] | undefined): T[] => [...base.map((b) => own?.find((o) => o.id === b.id) ?? b), ...(own ?? []).filter((o) => !base.some((b) => b.id === o.id))];
export const slideLibrary = (p: Pick<Project, 'fittings'>): SlideModel[] => merge(BUILTIN_SLIDES, p.fittings?.slides);
export const hingeLibrary = (p: Pick<Project, 'fittings'>): HingeModel[] => merge(BUILTIN_HINGES, p.fittings?.hinges);

type Choice = Pick<CabinetSpec, 'slide' | 'slideOptions' | 'hinge' | 'hingeOptions'>;
const some = (o: object | undefined) => !!o && Object.values(o).some((v) => v !== undefined);
const defined = <T extends object>(o: T | undefined): Partial<T> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;

function resolve<T extends { id: string; name: string }>(lib: T[], own: string | undefined, general: string | undefined, options: object | undefined, custom: string): T | null {
  const id = own ?? general;
  if (!id && !some(options)) return null;
  const base = id ? lib.find((m) => m.id === id) : lib[0];
  if (!base) return null;
  return some(options) ? { ...base, ...defined(options), id: `${id || 'propia'}*`, name: id ? `${base.name} (ajustada)` : custom } as T : base;
}
/** Corredera que rige en un mueble; null = medidas de siempre (13 mm por lado, caja de hasta 500 mm). */
export const slideFor = (p: Pick<Project, 'fittings'>, c?: Choice): SlideModel | null => resolve(slideLibrary(p), c?.slide, p.fittings?.slide, c?.slideOptions, 'Corredera personalizada');
/** Bisagra que rige en un mueble; null = medidas de siempre (2 mm entre puertas y en los bordes). */
export const hingeFor = (p: Pick<Project, 'fittings'>, c?: Choice): HingeModel | null => resolve(hingeLibrary(p), c?.hinge, p.fittings?.hinge, c?.hingeOptions, 'Bisagra personalizada');

/** Corredera más larga que cabe en `space` (mm); null si no cabe ninguna. */
export function slideLength(s: SlideModel, space: number): number | null {
  if (!s.lengths.length) return space >= 100 ? Math.floor(space) : null;
  const fit = s.lengths.filter((l) => l <= space + 1e-6);
  return fit.length ? Math.max(...fit) : null;
}
export const hingeCount = (h: Pick<HingeModel, 'counts'>, height: number): number => (h.counts.find((c) => c.upTo === undefined || height <= c.upTo) ?? h.counts[h.counts.length - 1]).qty;

export const baseHeight = (c: Pick<CabinetSpec, 'base'> | undefined): number => c?.base?.height ?? 0;
export const clearanceOf = (c: Pick<CabinetSpec, 'clearance'> | undefined): Required<CabinetClearance> => ({ left: c?.clearance?.left ?? 0, right: c?.clearance?.right ?? 0, top: c?.clearance?.top ?? 0, back: c?.clearance?.back ?? 0 });

export const DEFAULT_SETBACK = 50, DEFAULT_LEG = 50;
export const MIN_GAP = { ceiling: 10, wall: 5 };
export const minGapOf = (p: Pick<Project, 'fittings'>) => ({ ...MIN_GAP, ...defined(p.fittings?.minGap) });

// ---------------------------------------------------------------- validación (también de lo que llega en un archivo)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const inRange = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

function fields(o: Record<string, unknown>, name: string, ranges: Record<string, [number, number]>, required: boolean): string | null {
  for (const [k, [lo, hi]] of Object.entries(ranges)) {
    if (o[k] === undefined && (!required || k === 'load')) continue;
    if (!inRange(o[k], lo, hi)) return `${name}: ${k} debe ser un número entre ${lo} y ${hi}.`;
  }
  return null;
}
const SLIDE_RANGES: Record<string, [number, number]> = { side: [0, 100], top: [0, 500], bottom: [0, 500], rear: [0, 500], load: [0, 1000] };
const HINGE_RANGES: Record<string, [number, number]> = { overlay: [0, 50], angle: [30, 270], between: [0, 50], margin: [0, 50] };

function slideError(o: Record<string, unknown>, name: string, full: boolean): string | null {
  if (o.type === undefined ? full : !['lateral', 'oculta', 'otra'].includes(o.type as string)) return `${name}: type debe ser lateral, oculta u otra.`;
  if (o.lengths === undefined ? full : !Array.isArray(o.lengths) || o.lengths.length > 40 || o.lengths.some((l) => !inRange(l, 100, 2000))) return `${name}: lengths debe ser una lista de largos entre 100 y 2000 mm.`;
  if (o.note !== undefined && typeof o.note !== 'string') return `${name}: note debe ser un texto.`;
  return fields(o, name, SLIDE_RANGES, full);
}
/** Tramos por alto creciente; solo el último puede no tener límite. */
function countsOk(c: unknown): boolean {
  if (!Array.isArray(c) || !c.length || c.length > 10) return false;
  let prev = 0;
  return c.every((r, i) => {
    if (!isObj(r) || !Number.isInteger(r.qty) || !inRange(r.qty, 1, 20)) return false;
    if (r.upTo === undefined) return i === c.length - 1;
    if (!inRange(r.upTo, 1, 10000) || r.upTo <= prev) return false;
    prev = r.upTo;
    return true;
  });
}
function hingeError(o: Record<string, unknown>, name: string, full: boolean): string | null {
  if (o.counts === undefined ? full : !countsOk(o.counts)) return `${name}: counts debe ser una lista de tramos por alto creciente, como [{"upTo":900,"qty":2},{"qty":3}].`;
  if (o.note !== undefined && typeof o.note !== 'string') return `${name}: note debe ser un texto.`;
  return fields(o, name, HINGE_RANGES, full);
}
function modelError(v: unknown, kind: 'slide' | 'hinge'): string | null {
  const what = kind === 'slide' ? 'Corredera' : 'Bisagra';
  if (!isObj(v)) return `${what} no válida.`;
  if (typeof v.id !== 'string' || !/^[\w-]{1,40}$/.test(v.id)) return `${what}: el id admite hasta 40 letras sin acento, números, _ y -.`;
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.length > 80) return `${what} ${v.id}: falta el nombre (hasta 80 caracteres).`;
  return (kind === 'slide' ? slideError : hingeError)(v, `${what} «${v.name}»`, true);
}

export function validateFittings(f: unknown): string | null {
  if (f === undefined) return null;
  if (!isObj(f)) return 'los herrajes del proyecto deben ser un objeto.';
  for (const [k, kind] of [['slides', 'slide'], ['hinges', 'hinge']] as const) {
    const l = f[k];
    if (l === undefined) continue;
    if (!Array.isArray(l) || l.length > 100) return `${k} debe ser una lista de hasta 100 modelos.`;
    for (const m of l) { const e = modelError(m, kind); if (e) return e; }
    if (new Set(l.map((m) => m.id)).size < l.length) return `${k}: hay dos modelos con el mismo id.`;
  }
  for (const k of ['slide', 'hinge'] as const) if (f[k] !== undefined && typeof f[k] !== 'string') return `${k} debe ser el id de un modelo.`;
  if (f.minGap !== undefined) return isObj(f.minGap) ? fields(f.minGap, 'Holgura mínima', { ceiling: [0, 1000], wall: [0, 1000] }, false) : 'minGap debe ser un objeto.';
  return null;
}

/** Forma de los campos nuevos de un mueble (base, holguras y herrajes). No comprueba que los modelos existan: eso depende del proyecto. */
export function validateCabinetExtras(c: Partial<CabinetSpec>): string | null {
  const b: unknown = c.base, g: unknown = c.clearance;
  if (b !== undefined) {
    if (!isObj(b) || !['zocalo', 'patas'].includes(b.kind as string)) return 'base.kind debe ser zocalo o patas.';
    if (!inRange(b.height, 20, 1000)) return 'base.height debe estar entre 20 y 1000 mm.';
    if (b.returns !== undefined && !['ambos', 'izq', 'der', 'ninguno'].includes(b.returns as string)) return 'base.returns debe ser ambos, izq, der o ninguno.';
    for (const k of ['front', 'back']) if (b[k] !== undefined && typeof b[k] !== 'boolean') return `base.${k} debe ser true o false.`;
    for (const k of ['material', 'legMaterial']) if (b[k] !== undefined && typeof b[k] !== 'string') return `base.${k} debe ser el id de un material.`;
    const e = fields(b, 'base', { setback: [0, 500], legSize: [10, 200] }, false);
    if (e) return e;
  }
  if (g !== undefined) {
    if (!isObj(g)) return 'clearance debe ser un objeto.';
    const e = fields(g, 'clearance', { left: [0, 500], right: [0, 500], top: [0, 1000], back: [0, 500] }, false);
    if (e) return e;
  }
  for (const k of ['slide', 'hinge'] as const) if (c[k] !== undefined && typeof c[k] !== 'string') return `${k} debe ser el id de un modelo.`;
  for (const [k, f] of [['slideOptions', slideError], ['hingeOptions', hingeError]] as const) {
    const o: unknown = c[k];
    if (o === undefined) continue;
    if (!isObj(o)) return `${k} debe ser un objeto.`;
    const e = f(o, k, false);
    if (e) return e;
  }
  return null;
}

/** Lo nuevo de un proyecto que viene de un archivo. */
export function validateProjectFittings(p: { fittings?: unknown; cabinets?: unknown }): string | null {
  const e = validateFittings(p.fittings);
  if (e) return e;
  for (const [name, c] of Object.entries(isObj(p.cabinets) ? p.cabinets : {})) {
    const x = isObj(c) ? validateCabinetExtras(c as Partial<CabinetSpec>) : null;
    if (x) return `mueble «${name}»: ${x}`;
  }
  return null;
}

// ---------------------------------------------------------------- edición

export interface FittingsPatch {
  /** Modelo elegido para el proyecto; '' vuelve a las medidas de siempre. */
  slide?: string; hinge?: string;
  minGap?: ProjectFittings['minGap'];
  /** Crea un modelo o cambia los valores que se indiquen de uno existente (de uno incluido se guarda una versión propia). */
  saveSlide?: SlideOptions & { id: string; name?: string };
  saveHinge?: HingeOptions & { id: string; name?: string };
  /** Quita un modelo propio; si reemplazaba a uno incluido, vuelve el incluido. */
  removeSlide?: string; removeHinge?: string;
}
/** Aplica cambios a los herrajes del proyecto. Lanza si algo no es válido, sin cambiar nada. No regenera los muebles. */
export function patchFittings(p: Project, a: FittingsPatch): void {
  const f: ProjectFittings = structuredClone(p.fittings ?? {});
  const put = <T extends { id: string }>(own: T[] | undefined, lib: T[], base: T, m: { id: string }): T[] => {
    const next = { ...structuredClone(lib.find((x) => x.id === m.id) ?? base), ...defined(m) } as T;
    return own?.some((x) => x.id === m.id) ? own.map((x) => (x.id === m.id ? next : x)) : [...(own ?? []), next];
  };
  if (a.saveSlide) f.slides = put(f.slides, slideLibrary(p), { ...BUILTIN_SLIDES[0], name: '' }, a.saveSlide);
  if (a.saveHinge) f.hinges = put(f.hinges, hingeLibrary(p), { ...BUILTIN_HINGES[0], name: '' }, a.saveHinge);
  for (const [k, id] of [['slides', a.removeSlide], ['hinges', a.removeHinge]] as const) {
    if (!id) continue;
    const l = f[k] as { id: string }[] | undefined;
    if (!l?.some((m) => m.id === id)) throw new Error(`No hay un modelo propio con el id ${id}. Los incluidos no se quitan.`);
    (f as Record<string, unknown>)[k] = l.filter((m) => m.id !== id);
  }
  if (!f.slides?.length) delete f.slides;
  if (!f.hinges?.length) delete f.hinges;
  for (const [k, gone] of [['slide', a.removeSlide], ['hinge', a.removeHinge]] as const) {
    const ids = (k === 'slide' ? slideLibrary({ fittings: f }) : hingeLibrary({ fittings: f })).map((m) => m.id), v = a[k];
    if (v && !ids.includes(v)) throw new Error(`Modelo desconocido: ${v}. Hay: ${ids.join(', ')}.`);
    if (v) f[k] = v; else if (v === '') delete f[k];
    if (gone && !ids.includes(gone)) {
      const users = [...(f[k] === gone ? ['el proyecto'] : []), ...Object.entries(p.cabinets ?? {}).filter(([, c]) => c[k] === gone).map(([n]) => `«${n}»`)];
      if (users.length) throw new Error(`Ese modelo lo usa ${users.join(', ')}. Elige otro ahí antes de quitarlo.`);
    }
  }
  if (a.minGap) f.minGap = { ...f.minGap, ...defined(a.minGap) };
  const e = validateFittings(f);
  if (e) throw new Error(e);
  if (Object.keys(f).length) p.fittings = f; else delete p.fittings;
}
