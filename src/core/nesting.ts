import type { CutGrain, CutSettings, Edges, Material, Part, PartShape, Project, StockSheet } from './types';
import { cutSettingsFor, cutSize, grainAlongX, partGrain, stockFor, type CutDelta } from './cutSettings';
import { edgeMeters } from './edges';
import { isSolid } from './solids';
import { cleanMm, fmtMm } from './units';

export interface CutPiece {
  partId: string;
  name: string;
  length: number;
  width: number;
  thickness: number;
  material: string;
}

export interface Placement {
  partId: string;
  name: string;
  x: number;
  y: number;
  /** Tamaño ocupado en la plancha (ya rotado si corresponde). */
  w: number;
  h: number;
  rotated: boolean;
  /** Solo si la medida de corte difiere de la terminada (tapacanto, sobremedida): lo que se quitó en cada lado de la pieza. */
  delta?: CutDelta;
}

/** Un corte de sierra de lado a lado (guillotina), numerado en el orden en que debe hacerse. */
export interface Cut {
  n: number;
  orientation: 'h' | 'v';
  /** Posición del corte: y si es horizontal, x si es vertical. */
  pos: number;
  from: number;
  to: number;
  /** Corte de refilado (limpia un lado de la plancha). */
  trim?: boolean;
}

/** Trozo de plancha que sobra al terminar los cortes, con su medida real (ya descontada la sierra). */
export interface Offcut { x: number; y: number; w: number; h: number; useful: boolean }

/** En qué se va la superficie de una plancha (m²): board = pieces + trim + saw + useful + waste. */
export interface SheetLoss { board: number; pieces: number; trim: number; saw: number; useful: number; waste: number; cuts: number; cutMeters: number }

export interface Sheet {
  /** Material de la plancha; sheetW/sheetH son las medidas de ESTA plancha (pueden diferir de la ficha si hay varias medidas o retazos). */
  material: Material;
  index: number;
  placements: Placement[];
  cuts: Cut[];
  efficiency: number;
  /** Plancha o retazo de los disponibles del material; falta = la medida de la ficha. */
  stock?: StockSheet;
  kerf: number;
  /** Zona aprovechable tras el refilado. */
  usable: { x: number; y: number; w: number; h: number };
  offcuts: Offcut[];
  loss: SheetLoss;
}

export interface NestingResult {
  sheets: Sheet[];
  unplaced: CutPiece[];
  warnings: string[];
}

/** Medida TERMINADA: length >= width >= thickness. La veta corre a lo largo de `length`. La de corte está en cutSize (cutSettings.ts). */
export function cutPiece(part: Part): CutPiece {
  const [length, width, thickness] = [...part.size].sort((a, b) => b - a);
  return { partId: part.id, name: part.name, length, width, thickness, material: part.material };
}

export interface CutListRow {
  material: string;
  length: number;
  width: number;
  thickness: number;
  qty: number;
  names: string[];
  /** Medida de corte, solo si difiere de la terminada (length × width). */
  cutLength?: number;
  cutWidth?: number;
  edges: Edges;
  shaped: boolean;
  edgeMeters: number;
  rebates: string;
}

export function cutList(project: Project): CutListRow[] {
  const rows = new Map<string, CutListRow>();
  for (const part of project.parts) {
    if (project.materials.find((m) => m.id === part.material)?.purchased) continue;
    if (isSolid(part)) continue; // cilindros, tubos, prismas y revoluciones no se cortan de planchas: ver solidsList
    const p = cutPiece(part);
    const edges = part.edges ?? { largo: 0, ancho: 0 };
    const shaped = isShaped(part.shape);
    const rebates = rebateText(part);
    const c = cutSize(part, cutSettingsFor(project, part.material));
    const cut = c.cutLength !== p.length || c.cutWidth !== p.width ? { cutLength: c.cutLength, cutWidth: c.cutWidth } : {};
    const key = `${p.material}|${p.length}|${p.width}|${p.thickness}|${edges.largo}${edges.ancho}|${shaped ? JSON.stringify(part.shape) : ''}|${rebates}|${cut.cutLength}×${cut.cutWidth}`;
    const row = rows.get(key) ?? { material: p.material, length: p.length, width: p.width, thickness: p.thickness, qty: 0, names: [], ...cut, edges, shaped, edgeMeters: 0, rebates };
    row.qty++;
    row.names.push(p.name);
    row.edgeMeters += edgeMeters(part);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => a.material.localeCompare(b.material) || b.length * b.width - a.length * a.width);
}

/** Descripción de los rebajes de una pieza, vacía si no tiene. */
export function rebateText(part: Part): string {
  if (!part.rebates?.length) return '';
  return part.rebates.map((r) => `rebaje ${r.width}×${r.depth} mm en canto ${r.edge % 2 === 0 ? 'largo' : 'corto'}`).join(', ');
}

export function isShaped(shape?: PartShape): boolean {
  return !!shape && (!!shape.radius || !!shape.notch || !!shape.holes?.length);
}

/** Rectángulo libre. Mide un kerf de más en cada dirección (el corte que lo separa del vecino); `stage`/`dir` = etapa de guillotina y sentido del último corte. */
interface Rect { x: number; y: number; w: number; h: number; stage: number; dir?: 'h' | 'v' }
type SplitRule = 'short' | 'long' | 'h' | 'v';

/** Pieza a colocar: `grain` ya resuelto; `fixed` = sin veta pero con el giro prohibido por los ajustes. */
interface Item { piece: CutPiece; grain: CutGrain; fixed: boolean; delta?: CutDelta }

/** Giros admitidos de una pieza en una plancha cuya veta corre (o no) a lo largo de X. */
function rotations(item: Item, grainX: boolean): boolean[] {
  if (item.grain === 'ancho') return [grainX];
  if (item.grain === 'largo' || item.fixed) return [!grainX];
  return item.piece.length === item.piece.width ? [false] : [false, true];
}

/** Zona aprovechable de una plancha: descuenta el refilado de cada lado y, si corresponde, el corte de sierra que lo hace. */
export function usableArea(sheet: StockSheet, s: CutSettings): { x: number; y: number; w: number; h: number } {
  if (sheet.offcut) return { x: 0, y: 0, w: sheet.w, h: sheet.h }; // un retazo ya tiene sus lados cortados
  const loss = (side: 'left' | 'right' | 'top' | 'bottom') => (s.trim[side] > 0 ? s.trim[side] + (s.trimKerf[side] ? s.kerf : 0) : 0);
  const x = loss('left'), y = loss('top');
  return { x, y, w: sheet.w - x - loss('right'), h: sheet.h - y - loss('bottom') };
}

/** Plancha con cortes de guillotina: cada pieza que se coloca divide el rectángulo libre con dos cortes de lado a lado. */
class Bin {
  free: Rect[];
  placements: Placement[] = [];
  items: Item[] = [];
  cuts: Omit<Cut, 'n'>[] = [];
  readonly usable: { x: number; y: number; w: number; h: number };
  readonly grainX: boolean;
  private kerf: number;
  constructor(readonly stock: StockSheet, private s: CutSettings, private eps: number) {
    this.kerf = s.kerf;
    this.grainX = grainAlongX(stock);
    this.usable = usableArea(stock, s);
    const { x, y, w, h } = this.usable;
    this.free = [{ x, y, w: w + s.kerf, h: h + s.kerf, stage: 0 }];
    if (stock.offcut || w <= 0 || h <= 0) return;
    const k = s.kerf / 2, t = s.trim;
    if (t.left > 0) this.cuts.push({ orientation: 'v', pos: x - k, from: 0, to: stock.h, trim: true });
    if (t.right > 0) this.cuts.push({ orientation: 'v', pos: x + w + k, from: 0, to: stock.h, trim: true });
    if (t.top > 0) this.cuts.push({ orientation: 'h', pos: y - k, from: x, to: x + w, trim: true });
    if (t.bottom > 0) this.cuts.push({ orientation: 'h', pos: y + h + k, from: x, to: x + w, trim: true });
  }

  /** Qué corte va primero al separar una pieza de iw×ih del rectángulo f, o null si ningún orden respeta el máximo de etapas. */
  private horizontalFirst(f: Rect, iw: number, ih: number, rule: SplitRule): boolean | null {
    const lw = f.w - iw, lh = f.h - ih;
    let first = rule === 'h' ? true : rule === 'v' ? false : rule === 'short' ? lw <= lh : lw > lh;
    const forced = f.stage === 0 && this.s.firstCut !== 'auto';
    if (forced) first = (this.stock.w >= this.stock.h) === (this.s.firstCut === 'largo');
    if (!this.s.maxStages) return first;
    const ok = (hFirst: boolean) => this.stages(f, lw, lh, hFirst).last <= this.s.maxStages;
    return ok(first) ? first : !forced && ok(!first) ? !first : null;
  }

  /** Etapa en que queda cada corte según el orden elegido. */
  private stages(f: Rect, lw: number, lh: number, hFirst: boolean) {
    const next = (stage: number, dir: Rect['dir'], cut: 'h' | 'v') => (dir === cut ? stage : stage + 1);
    const [d1, l1, d2, l2] = hFirst ? ['h', lh, 'v', lw] as const : ['v', lw, 'h', lh] as const;
    const one = l1 > this.eps ? next(f.stage, f.dir, d1) : f.stage;
    const two = l2 > this.eps ? next(one, l1 > this.eps ? d1 : f.dir, d2) : one;
    return { one, two, last: two };
  }

  /** Best Short Side Fit sobre los rectángulos libres. */
  find(item: Item, rule: SplitRule) {
    // Se empaqueta con el kerf sumado para que quede un corte de sierra entre piezas.
    const w = item.piece.length + this.kerf, h = item.piece.width + this.kerf;
    let best: { rect: Rect; rotated: boolean; hFirst: boolean; score: [number, number] } | null = null;
    for (const f of this.free) {
      for (const rotated of rotations(item, this.grainX)) {
        const iw = rotated ? h : w;
        const ih = rotated ? w : h;
        if (iw > f.w + this.eps || ih > f.h + this.eps) continue;
        const score: [number, number] = [Math.min(f.w - iw, f.h - ih), Math.max(f.w - iw, f.h - ih)];
        if (!best || score[0] < best.score[0] || (score[0] === best.score[0] && score[1] < best.score[1])) {
          const hFirst = this.horizontalFirst(f, iw, ih, rule);
          if (hFirst !== null) best = { rect: f, rotated, hFirst, score };
        }
      }
    }
    return best;
  }

  /** Coloca la pieza donde mejor calce; false si no cabe. */
  add(item: Item, rule: SplitRule): boolean {
    const hit = this.find(item, rule);
    if (!hit) return false;
    const { rect: f, rotated, hFirst } = hit;
    const { piece } = item;
    const iw = (rotated ? piece.width : piece.length) + this.kerf, ih = (rotated ? piece.length : piece.width) + this.kerf;
    const k = this.kerf / 2;
    const lw = f.w - iw, lh = f.h - ih;
    const st = this.stages(f, lw, lh, hFirst);
    this.free = this.free.filter((r) => r !== f);
    const cutH = (to: number, w: number, stage: number) => {
      if (!(lh > this.eps)) return;
      this.cuts.push({ orientation: 'h', pos: f.y + ih - k, from: f.x, to });
      this.free.push({ x: f.x, y: f.y + ih, w, h: lh, stage, dir: 'h' });
    };
    const cutV = (to: number, h: number, stage: number) => {
      if (!(lw > this.eps)) return;
      this.cuts.push({ orientation: 'v', pos: f.x + iw - k, from: f.y, to });
      this.free.push({ x: f.x + iw, y: f.y, w: lw, h, stage, dir: 'v' });
    };
    if (hFirst) { cutH(f.x + f.w, f.w, st.one); cutV(f.y + ih, ih, st.two); } else { cutV(f.y + f.h, f.h, st.one); cutH(f.x + iw, iw, st.two); }
    this.placements.push({ partId: piece.partId, name: piece.name, x: f.x, y: f.y, w: iw - this.kerf, h: ih - this.kerf, rotated, ...(item.delta ? { delta: item.delta } : {}) });
    this.items.push(item);
    return true;
  }

  offcuts(): Offcut[] {
    const { length, width } = this.s.minOffcut;
    return this.free.map((f) => ({ x: f.x, y: f.y, w: cleanMm(f.w - this.kerf), h: cleanMm(f.h - this.kerf) }))
      .filter((f) => f.w > 0 && f.h > 0)
      .map((f) => ({ ...f, useful: Math.max(f.w, f.h) >= Math.max(length, width) && Math.min(f.w, f.h) >= Math.min(length, width) }));
  }

  get used() { return this.placements.reduce((s, p) => s + p.w * p.h, 0); }

  loss(): SheetLoss {
    const { stock, usable: u, kerf } = this;
    const board = stock.w * stock.h;
    // Los extremos de los cortes interiores incluyen el kerf del vecino: su largo real es un kerf menor.
    const real = (c: Omit<Cut, 'n'>) => c.to - c.from - (c.trim ? 0 : kerf);
    const mm = this.cuts.reduce((s, c) => s + real(c), 0);
    const off = this.offcuts();
    const area = (useful: boolean) => off.filter((o) => o.useful === useful).reduce((s, o) => s + o.w * o.h, 0);
    // Refilado que consume sierra aparte: ese corte se cuenta como sierra; si no, va dentro del refilado.
    const t = stock.offcut ? { left: 0, right: 0, top: 0, bottom: 0 } : this.s.trim, tk = this.s.trimKerf;
    const kv = (a: 'left' | 'right' | 'top' | 'bottom') => (t[a] > 0 && tk[a] ? kerf : 0);
    const trimSaw = (kv('left') + kv('right')) * stock.h + (kv('top') + kv('bottom')) * u.w;
    const saw = u.w * u.h - this.used - area(true) - area(false);
    const m2 = (n: number) => Math.max(0, n) / 1e6;
    return { board: m2(board), pieces: m2(this.used), trim: m2(board - u.w * u.h - trimSaw), saw: m2(saw + trimSaw), useful: m2(area(true)), waste: m2(area(false)), cuts: this.cuts.length, cutMeters: mm / 1000 };
  }
}

const SORTS: ((a: CutPiece, b: CutPiece) => number)[] = [
  (a, b) => b.length * b.width - a.length * a.width,
  (a, b) => b.length - a.length || b.width - a.width,
  (a, b) => b.width - a.width || b.length - a.length,
];
const RULES: SplitRule[] = ['short', 'long', 'h', 'v'];

const area = (s: StockSheet) => s.w * s.h;

/** Reparte las piezas: primero llena los retazos (de menor a mayor) y luego abre planchas en el orden de preferencia dado. */
function pack(items: Item[], offcuts: StockSheet[], sheets: StockSheet[], s: CutSettings, sort: number, rule: SplitRule, eps: number) {
  let queue = [...items].sort((a, b) => SORTS[sort](a.piece, b.piece));
  const bins: Bin[] = [];
  for (const o of offcuts) {
    for (let n = o.qty ?? 1; n > 0 && queue.length; n--) {
      const bin = new Bin(o, s, eps);
      queue = queue.filter((item) => !bin.add(item, rule));
      if (!bin.placements.length) break;
      bins.push(bin);
    }
  }
  const left = new Map(sheets.map((x) => [x, x.qty ?? Infinity]));
  const full: Bin[] = [];
  const unplaced: Item[] = [];
  for (const item of queue) {
    if (full.some((bin) => bin.add(item, rule))) continue;
    const opened = sheets.some((x) => {
      if (!(left.get(x)! > 0)) return false;
      const bin = new Bin(x, s, eps);
      if (!bin.add(item, rule)) return false;
      left.set(x, left.get(x)! - 1);
      full.push(bin);
      return true;
    });
    if (!opened) unplaced.push(item);
  }
  // Con varias medidas: si el contenido de una plancha cabe en otra más chica, se usa la chica.
  if (sheets.length > 1) {
    const small = [...sheets].sort((a, b) => area(a) - area(b));
    full.forEach((bin, i) => {
      for (const x of small) {
        if (area(x) >= area(bin.stock)) break;
        if (!(left.get(x)! > 0)) continue;
        const alt = new Bin(x, s, eps);
        if (!bin.items.every((item) => alt.add(item, rule))) continue;
        left.set(x, left.get(x)! - 1);
        left.set(bin.stock, left.get(bin.stock)! + 1);
        full[i] = alt;
        break;
      }
    });
  }
  bins.push(...full);
  const goal = s.objective === 'cortes' ? bins.reduce((n, b) => n + b.cuts.length, 0)
    : s.objective === 'sobrante' ? -Math.max(0, ...full.flatMap((b) => b.offcuts().filter((o) => o.useful).map((o) => o.w * o.h)))
    : 0;
  // Sin piezas fuera, menos planchas y menos superficie comprada; después el objetivo elegido y, a igualdad, concentrar el uso (deja una plancha casi libre para recortes).
  const score = [unplaced.length, full.length, full.reduce((n, b) => n + area(b.stock), 0), goal, -bins.reduce((n, b) => n + b.used * b.used, 0)];
  return { bins, unplaced, score };
}

const better = (a: number[], b: number[]) => { const i = a.findIndex((v, k) => v !== b[k]); return i >= 0 && a[i] < b[i]; };

/** Por qué una pieza quedó sin ubicar: no cabe en ninguna medida, solo cabría sin respetar la veta o el giro, o se acabaron las planchas. */
export type UnplacedReason = 'medida' | 'veta' | 'cantidad';

/** Comprueba, plancha vacía por plancha vacía (sin mirar la cantidad), si una pieza de corte cabe. */
export function fitReason(project: Project, part: Part): UnplacedReason {
  const material = project.materials.find((m) => m.id === part.material)!;
  const s = cutSettingsFor(project, material.id);
  const item = itemFor(project, part, material, s);
  const eps = project.cut ? 1e-6 : 0;
  const fits = (it: Item) => stockFor(project, material).some((x) => new Bin(x, s, eps).find(it, 'short'));
  return fits(item) ? 'cantidad' : fits({ ...item, grain: 'libre', fixed: false }) ? 'veta' : 'medida';
}

function itemFor(project: Project, part: Part, material: Material, s: CutSettings): Item {
  const c = cutSize(part, s);
  const d = c.delta;
  return {
    piece: { partId: part.id, name: part.name, length: c.cutLength, width: c.cutWidth, thickness: c.thickness, material: part.material },
    grain: partGrain(part, material, s),
    fixed: !s.allowRotate && part.grain !== 'libre',
    ...(d.u0 || d.u1 || d.v0 || d.v1 ? { delta: d } : {}),
  };
}

export function nest(project: Project): NestingResult {
  const result: NestingResult = { sheets: [], unplaced: [], warnings: [] };
  // Con ajustes de corte puede haber decimales (cantos de 0,45): se tolera el ruido de coma flotante. Sin ellos, todo queda como siempre.
  const eps = project.cut ? 1e-6 : 0;

  for (const material of project.materials) {
    if (material.purchased) continue;
    const settings = cutSettingsFor(project, material.id);
    const items = project.parts.filter((p) => p.material === material.id && !isSolid(p)).map((p) => itemFor(project, p, material, settings));
    if (!items.length) continue;

    for (const { piece } of items) {
      if (Math.abs(piece.thickness - material.thickness) > 0.5) {
        result.warnings.push(`"${piece.name}" mide ${piece.thickness} mm de espesor pero ${material.name} es de ${material.thickness} mm.`);
      }
      if (piece.length <= 0 || piece.width <= 0) {
        result.unplaced.push(piece);
        result.warnings.push(`"${piece.name}" queda sin medida al descontar el tapacanto o la holgura.`);
      }
    }

    const stock = stockFor(project, material);
    const offcuts = stock.filter((x) => x.offcut).sort((a, b) => area(a) - area(b));
    const sheets = stock.filter((x) => !x.offcut);
    const byArea = [...sheets].sort((a, b) => area(a) - area(b));
    const valid = items.filter((i) => i.piece.length > 0 && i.piece.width > 0);
    let best: ReturnType<typeof pack> | null = null;
    for (const first of sheets) {
      const order = [first, ...byArea.filter((x) => x !== first)];
      for (let s = 0; s < SORTS.length; s++) {
        for (const rule of RULES) {
          const trial = pack(valid, offcuts, order, settings, s, rule, eps);
          if (!best || better(trial.score, best.score)) best = trial;
        }
      }
    }
    if (!best) continue;
    const plain = stock.length === 1 && stock[0].id === '';
    for (const { piece } of best.unplaced) {
      result.unplaced.push(piece);
      const u = usableArea(stock[0], settings);
      const size = `"${piece.name}" (${piece.length}×${piece.width})`;
      if (plain && u.w === material.sheetW && u.h === material.sheetH) result.warnings.push(`${size} no cabe en una plancha de ${material.sheetW}×${material.sheetH}.`);
      else {
        const reason = fitReason(project, project.parts.find((p) => p.id === piece.partId)!);
        const areas = [...new Set(stock.map((x) => usableArea(x, settings)).map((a) => `${fmtMm(a.w)}×${fmtMm(a.h)}`))].join(', ');
        result.warnings.push(reason === 'cantidad' ? `${size}: no quedan planchas de ${material.name} (revisa la cantidad disponible).`
          : `${size} no cabe en ninguna plancha de ${material.name} (medida útil ${areas})${reason === 'veta' ? '; cabría girada, sin respetar la veta' : ''}.`);
      }
    }
    best.bins.forEach((bin, i) => {
      const { stock: x } = bin;
      const m: Material = x.id === '' ? material : { ...material, sheetW: x.w, sheetH: x.h, price: x.offcut ? x.price ?? 0 : x.price ?? material.price };
      result.sheets.push({
        material: m,
        index: i + 1,
        placements: bin.placements,
        cuts: bin.cuts.map((c, n) => ({ ...c, n: n + 1 })),
        efficiency: bin.used / (m.sheetW * m.sheetH),
        ...(x.id === '' ? {} : { stock: x }),
        kerf: settings.kerf,
        usable: bin.usable,
        offcuts: bin.offcuts(),
        loss: bin.loss(),
      });
    });
  }
  return result;
}
