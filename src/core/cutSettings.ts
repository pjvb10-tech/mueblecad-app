import type { CutGrain, CutSettings, CutSettingsPatch, EdgeBand, Material, Part, PartShape, Project, Rebate, SheetSide, StockSheet } from './types';
import { cleanMm, fmtMm } from './units';

/**
 * Ajustes de corte: valores por omisión, herencia (proyecto -> material -> pieza) y medida TERMINADA / DE CORTE de cada pieza.
 * Convención: Part.size es la medida terminada, con el tapacanto incluido; la de corte es la que se pide a la sierra.
 * Sin Project.cut los valores por omisión no cambian nada: solo se aplica Project.kerf.
 */
export const SIDES: SheetSide[] = ['left', 'right', 'top', 'bottom'];
export const SIDE_NAMES: Record<SheetSide, string> = { left: 'izquierda', right: 'derecha', top: 'arriba', bottom: 'abajo' };
/** Espesores habituales de tapacanto (mm). */
export const EDGE_THICKNESSES = [0.45, 1, 2] as const;

export function defaultCutSettings(): CutSettings {
  return {
    kerf: 3,
    trim: { left: 0, right: 0, top: 0, bottom: 0 },
    trimKerf: { left: true, right: true, top: true, bottom: true },
    oversize: 0,
    discountEdge: false,
    edgeThickness: 0.45,
    respectGrain: true,
    allowRotate: true,
    firstCut: 'auto',
    maxStages: 0,
    minOffcut: { length: 400, width: 150 },
    objective: 'planchas',
  };
}

export function mergeCutSettings(base: CutSettings, patch?: CutSettingsPatch): CutSettings {
  if (!patch) return base;
  const defined = <T extends object>(o?: T) => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== null));
  return {
    ...base, ...defined(patch),
    trim: { ...base.trim, ...defined(patch.trim) }, trimKerf: { ...base.trimKerf, ...defined(patch.trimKerf) }, minOffcut: { ...base.minOffcut, ...defined(patch.minOffcut) },
  } as CutSettings;
}

/** Ajustes que rigen para un material (o los generales del proyecto si no se indica). */
export function cutSettingsFor(project: Project, materialId?: string): CutSettings {
  const base = mergeCutSettings({ ...defaultCutSettings(), kerf: project.kerf }, { ...project.cut?.settings, kerf: project.kerf });
  return mergeCutSettings(base, materialId === undefined ? undefined : project.cut?.materials?.[materialId]?.settings);
}

const LABELS: Record<string, string> = { kerf: 'el grosor de la sierra', oversize: 'la sobremedida', edgeThickness: 'el espesor del tapacanto', maxStages: 'las etapas de corte' };
const LIMITS = { kerf: [0, 50], oversize: [-20, 50], edgeThickness: [0, 10], maxStages: [0, 20] } as const;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Valida unos ajustes completos o parciales. Devuelve el mensaje de error o null. */
export function validateCutSettings(p: unknown): string | null {
  if (!isObj(p)) return 'Los ajustes de corte deben ser un objeto.';
  const known = Object.keys(defaultCutSettings());
  const bad = Object.keys(p).find((k) => !known.includes(k));
  if (bad) return `Ajuste de corte desconocido: "${bad}". Disponibles: ${known.join(', ')}.`;
  const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) if (p[k] !== undefined && !num(p[k], lo, hi)) return `${k} (${LABELS[k]}) debe ser un número entre ${lo} y ${hi}.`;
  if (p.maxStages !== undefined && (!Number.isInteger(p.maxStages) || p.maxStages === 1)) return 'maxStages debe ser 0 (sin límite) o un entero desde 2.';
  for (const k of ['discountEdge', 'respectGrain', 'allowRotate']) if (p[k] !== undefined && typeof p[k] !== 'boolean') return `${k} debe ser verdadero o falso.`;
  if (p.firstCut !== undefined && !['auto', 'largo', 'ancho'].includes(p.firstCut as string)) return 'firstCut debe ser auto, largo o ancho.';
  if (p.objective !== undefined && !['planchas', 'sobrante', 'cortes'].includes(p.objective as string)) return 'objective debe ser planchas, sobrante o cortes.';
  for (const k of ['trim', 'trimKerf'] as const) {
    if (p[k] === undefined) continue;
    if (!isObj(p[k])) return `${k} debe indicar left, right, top y bottom.`;
    for (const [side, v] of Object.entries(p[k])) {
      if (!SIDES.includes(side as SheetSide)) return `${k}: lado desconocido "${side}" (left, right, top, bottom).`;
      if (k === 'trim' ? !num(v, 0, 500) : typeof v !== 'boolean') return `${k}.${side} (refilado) ${k === 'trim' ? 'debe ser un número entre 0 y 500' : 'debe ser verdadero o falso'}.`;
    }
  }
  if (p.minOffcut !== undefined) {
    if (!isObj(p.minOffcut)) return 'minOffcut debe indicar length y width.';
    for (const [k, v] of Object.entries(p.minOffcut)) if (!['length', 'width'].includes(k) || !num(v, 0, 10000)) return 'minOffcut debe indicar length y width entre 0 y 10000.';
  }
  return null;
}

export function validateStock(sheets: unknown): string | null {
  if (!Array.isArray(sheets)) return 'Las planchas deben ser una lista.';
  const ids = new Set<string>();
  for (const s of sheets) {
    if (!isObj(s) || typeof s.id !== 'string' || !s.id) return 'Cada plancha necesita un id.';
    if (ids.has(s.id)) return `Id de plancha repetido: ${s.id}.`;
    ids.add(s.id);
    for (const k of ['w', 'h']) if (typeof s[k] !== 'number' || !(s[k] as number > 0) || !Number.isFinite(s[k])) return 'Las medidas de la plancha deben ser números mayores que 0.';
    if (s.qty !== undefined && (!Number.isInteger(s.qty) || (s.qty as number) < 0)) return 'La cantidad de planchas debe ser un entero desde 0.';
    if (s.price !== undefined && (typeof s.price !== 'number' || !(s.price >= 0))) return 'El precio de la plancha debe ser un número desde 0.';
  }
  return null;
}

/** Valida Project.cut completo (o su ausencia). */
export function validateProjectCut(cut: unknown): string | null {
  if (cut === undefined) return null;
  if (!isObj(cut)) return 'cut debe ser un objeto con los ajustes de corte.';
  if (cut.settings !== undefined) { const e = validateCutSettings(cut.settings); if (e) return e; }
  if (cut.materials !== undefined) {
    if (!isObj(cut.materials)) return 'cut.materials debe ser un objeto por id de material.';
    for (const [id, m] of Object.entries(cut.materials)) {
      if (!isObj(m)) return `cut.materials.${id} no es válido.`;
      const e = (m.settings === undefined ? null : validateCutSettings(m.settings)) ?? (m.sheets === undefined ? null : validateStock(m.sheets));
      if (e) return `${id}: ${e}`;
    }
  }
  return null;
}

// ---------------------------------------------------------------- escritura en el proyecto

/** Quita las ramas vacías para que un proyecto sin ajustes quede sin el campo `cut`. */
function prune(project: Project) {
  const c = project.cut;
  if (!c) return;
  for (const [id, m] of Object.entries(c.materials ?? {})) {
    if (m.settings && !Object.keys(m.settings).length) delete m.settings;
    if (m.sheets && !m.sheets.length) delete m.sheets;
    if (!Object.keys(m).length) delete c.materials![id];
  }
  if (c.materials && !Object.keys(c.materials).length) delete c.materials;
  if (c.settings && !Object.keys(c.settings).length) delete c.settings;
  if (!Object.keys(c).length) delete project.cut;
}

const mergePatch = (a: CutSettingsPatch = {}, b: CutSettingsPatch): CutSettingsPatch => {
  const out = { ...a, ...b };
  for (const k of ['trim', 'trimKerf', 'minOffcut'] as const) if (a[k] && b[k]) (out as Record<string, unknown>)[k] = { ...a[k], ...b[k] };
  return out;
};

/** Cambia ajustes generales o de un material. Lanza si no son válidos. */
export function setCutSettings(project: Project, patch: CutSettingsPatch, materialId?: string): void {
  const err = validateCutSettings(patch);
  if (err) throw new Error(err);
  if (materialId !== undefined) {
    if (!project.materials.some((m) => m.id === materialId)) throw new Error(`No existe el material "${materialId}".`);
    const mats = ((project.cut ??= {}).materials ??= {});
    const m = (mats[materialId] ??= {});
    m.settings = mergePatch(m.settings, patch);
  } else {
    const { kerf, ...rest } = patch;
    if (kerf !== undefined) project.kerf = kerf;
    if (Object.keys(rest).length) { const c = (project.cut ??= {}); c.settings = mergePatch(c.settings, rest); }
  }
  prune(project);
}

/** Vuelve a los valores por omisión (proyecto) o a los generales (material). No toca el grosor de sierra del proyecto ni las planchas. */
export function clearCutSettings(project: Project, materialId?: string): void {
  if (materialId === undefined) { delete project.cut?.settings; delete project.cut?.profile; } else delete project.cut?.materials?.[materialId]?.settings;
  prune(project);
}

/** Define las planchas y retazos de un material; lista vacía o null = solo la medida de la ficha del material. */
export function setStock(project: Project, materialId: string, sheets: StockSheet[] | null): void {
  if (!project.materials.some((m) => m.id === materialId)) throw new Error(`No existe el material "${materialId}".`);
  const err = validateStock(sheets ?? []);
  if (err) throw new Error(err);
  const mats = ((project.cut ??= {}).materials ??= {});
  (mats[materialId] ??= {}).sheets = sheets ?? [];
  prune(project);
}

/** Planchas y retazos de un material. Si no hay ninguna plancha entera definida, se usa la medida de la ficha del material, sin límite. */
export function stockFor(project: Project, material: Material): StockSheet[] {
  const list = project.cut?.materials?.[material.id]?.sheets ?? [];
  return list.some((s) => !s.offcut) ? list : [...list, { id: '', w: material.sheetW, h: material.sheetH }];
}

/** Dirección de la veta en la plancha: true = a lo largo de X (el lado `w`). La plancha de la ficha del material siempre la lleva en X. */
export const grainAlongX = (s: StockSheet): boolean => (s.id === '' ? true : (s.w >= s.h) !== !!s.grainShort);

// ---------------------------------------------------------------- piezas

export type Bands = Required<EdgeBand>;
const KEYS = { largo: ['l1', 'l2'], ancho: ['a1', 'a2'] } as const;

/** Espesor del tapacanto de cada canto (0 = sin canto). `edges` manda en cuántos cantos llevan; `edgeBand` dice el espesor y, si va por canto y coincide en número, cuáles. */
export function partBands(part: Pick<Part, 'edges' | 'edgeBand'>, edgeThickness: number): Bands {
  const out: Bands = { l1: 0, l2: 0, a1: 0, a2: 0 };
  const eb = part.edgeBand;
  for (const dir of ['largo', 'ancho'] as const) {
    const n = part.edges?.[dir] ?? 0;
    if (!n) continue;
    const [k1, k2] = KEYS[dir];
    if (typeof eb === 'object') {
      const v = [eb[k1] ?? 0, eb[k2] ?? 0];
      if (v.filter((x) => x > 0).length === n) { out[k1] = v[0]; out[k2] = v[1]; continue; }
    }
    const t = typeof eb === 'number' ? eb : (typeof eb === 'object' && Math.max(eb[k1] ?? 0, eb[k2] ?? 0)) || edgeThickness;
    out[k1] = t;
    if (n === 2) out[k2] = t;
  }
  return out;
}

/**
 * Lado de la pieza en que va cada canto (u a lo largo, v a lo ancho). Con un solo canto sin decir cuál, se supone el del frente
 * (el lado máximo, +Z) salvo que justo ahí haya un rebaje. Solo influye en dónde quedan muescas, huecos y rebajes.
 */
export function bandSides(part: Pick<Part, 'edgeBand' | 'rebates'>, b: Bands): CutDelta {
  const has = (e: number) => !!part.rebates?.some((r) => r.edge === e);
  const front = (first: number, second: number, hi: number, lo: number) => typeof part.edgeBand !== 'object' && first > 0 && second === 0 && !(has(hi) && !has(lo));
  const [v0, v1] = front(b.l1, b.l2, 2, 0) ? [0, b.l1] : [b.l1, b.l2];
  const [u0, u1] = front(b.a1, b.a2, 1, 3) ? [0, b.a1] : [b.a1, b.a2];
  return { u0, u1, v0, v1 };
}

/** Fija el espesor del tapacanto de una pieza: un número (los cantos que ya lleva), por canto (también actualiza `edges`) o null (el de los ajustes). */
export function setPartBand(part: Part, band: number | EdgeBand | null): void {
  const ok = (v: unknown) => typeof v === 'number' && v >= 0 && v <= 10;
  if (band === null) { delete part.edgeBand; return; }
  if (typeof band === 'number') { if (!ok(band) || band === 0) throw new Error('El espesor del canto debe estar entre 0 y 10 mm.'); part.edgeBand = band; return; }
  const b: Bands = { l1: band.l1 ?? 0, l2: band.l2 ?? 0, a1: band.a1 ?? 0, a2: band.a2 ?? 0 };
  if (!Object.values(b).every(ok)) throw new Error('El espesor del canto debe estar entre 0 y 10 mm.');
  const count = (x: number, y: number) => ((x > 0 ? 1 : 0) + (y > 0 ? 1 : 0)) as 0 | 1 | 2;
  part.edges = { largo: count(b.l1, b.l2), ancho: count(b.a1, b.a2) };
  if (part.edges.largo || part.edges.ancho) part.edgeBand = b; else delete part.edgeBand;
}

/** Lo que se quita (o se agrega, si es negativo) en cada lado de la pieza terminada para llegar a la de corte: u a lo largo, v a lo ancho. */
export interface CutDelta { u0: number; u1: number; v0: number; v1: number }

export interface CutSize {
  finishedLength: number; finishedWidth: number; cutLength: number; cutWidth: number; thickness: number;
  bands: Bands;
  delta: CutDelta;
}

/**
 * Medida terminada y medida de corte de una pieza. Función pura. `cutLength` corresponde siempre al largo terminado
 * (aunque al descontar cantos pueda quedar menor que `cutWidth`).
 */
export function cutSize(part: Pick<Part, 'size' | 'edges' | 'edgeBand' | 'rebates'>, s: CutSettings): CutSize {
  const [length, width, thickness] = [...part.size].sort((a, b) => b - a);
  const bands = partBands(part, s.edgeThickness);
  const o = s.oversize / 2;
  const e = s.discountEdge ? bandSides(part, bands) : { u0: 0, u1: 0, v0: 0, v1: 0 };
  const d: CutDelta = { u0: e.u0 - o, u1: e.u1 - o, v0: e.v0 - o, v1: e.v1 - o };
  const same = !d.u0 && !d.u1 && !d.v0 && !d.v1;
  return {
    finishedLength: length, finishedWidth: width, thickness, bands,
    cutLength: same ? length : cleanMm(length - d.u0 - d.u1),
    cutWidth: same ? width : cleanMm(width - d.v0 - d.v1),
    delta: same ? { u0: 0, u1: 0, v0: 0, v1: 0 } : d,
  };
}

/** Medida de corte para etiquetas y listas («599 × 397,55»); vacía si es la misma que la terminada. */
export function cutText(project: Project, part: Part): string {
  const c = cutSize(part, cutSettingsFor(project, part.material));
  return c.cutLength === c.finishedLength && c.cutWidth === c.finishedWidth ? '' : `${fmtMm(c.cutLength)} × ${fmtMm(c.cutWidth)}`;
}

/** Forma plana llevada a la pieza de corte: muescas y huecos quedan en el mismo sitio de la pieza terminada. */
export function cutShape(shape: PartShape | undefined, d: CutDelta): PartShape | undefined {
  if (!shape) return shape;
  const out: PartShape = { ...shape };
  if (shape.notch) {
    const { w, h, corner } = shape.notch;
    const nw = w - (corner === 0 || corner === 3 ? d.u0 : d.u1), nh = h - (corner < 2 ? d.v0 : d.v1);
    if (nw > 0 && nh > 0) out.notch = { w: nw, h: nh, corner }; else delete out.notch;
  }
  if (shape.holes) out.holes = shape.holes.map((h) => ({ ...h, x: h.x - d.u0, y: h.y - d.v0 }));
  return out;
}

export function cutRebates(rebates: Rebate[] | undefined, d: CutDelta): Rebate[] {
  const by = [d.v0, d.u1, d.v1, d.u0];
  return (rebates ?? []).map((r) => ({ ...r, width: r.width - by[r.edge] })).filter((r) => r.width > 0);
}

/** Veta efectiva de una pieza. */
export function partGrain(part: Pick<Part, 'grain'>, material: Material | undefined, s: CutSettings): CutGrain {
  if (!s.respectGrain) return 'libre';
  return part.grain ?? (material?.grain ? 'largo' : 'libre');
}
