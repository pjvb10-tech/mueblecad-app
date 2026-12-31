import type { Edges, Material, Part, Project } from './types';
import { boundsOf } from './solids';
import { guessField, type CutUnit } from './cutTemplates';
import { groupOf } from './furniture';
import { cleanMm } from './units';
import { readXlsx, type CellValue } from './xlsx';

/** Importa una lista de corte (CSV, TXT, TSV o XLSX) como piezas del proyecto, indicando qué columna es cada dato. */
export interface ImportTable { name: string; rows: CellValue[][] }

const decode = (b: Uint8Array): string => {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
};

export function parseCsv(raw: string, delimiter?: string): string[][] {
  let s = raw.replace(/^\ufeff/, '');
  const hint = /^"?sep=(.)"?\r?\n/i.exec(s);
  if (hint) { s = s.slice(hint[0].length); delimiter ??= hint[1]; }
  if (!delimiter) {
    const head = s.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10).map((l) => l.replace(/"[^"]*"/g, ''));
    const score = (d: string): number => { const k = head.map((l) => l.split(d).length - 1); return k.length ? Math.min(...k) * 100 + k.reduce((a, b) => a + b, 0) : 0; };
    delimiter = [';', '\t', ',', '|'].reduce((a, b) => (score(b) > score(a) ? b : a)); // el «;» gana los empates: en español la coma es decimal
  }
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) { if (ch !== '"') cell += ch; else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (ch === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Lee el archivo y devuelve sus hojas (una sola en los de texto). */
export function readCutFile(bytes: Uint8Array, fileName: string): ImportTable[] {
  if (/\.(xlsx|xlsm|xls)$/i.test(fileName) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) return readXlsx(bytes).sheets.filter((s) => !s.hidden).map((s) => ({ name: s.name, rows: s.rows }));
  if (bytes.length > 25 * 1024 * 1024) throw new Error('El archivo supera los 25 MB.');
  return [{ name: fileName, rows: parseCsv(decode(bytes)).map((r) => r.map((x) => x.trim() || null)) }];
}

/** "1.200,5", "1200.5", "2000 mm" o 1200 → número. Con un solo punto y tres cifras detrás ("1.200") se entiende como miles si `dotThousands`. */
export function parseMeasure(v: CellValue | undefined, dotThousands = true): number {
  if (typeof v === 'number') return v;
  const s = (v ?? '').replace(/(mm|cm|m)\.?\s*$/i, '').replace(/\s/g, '');
  if (!/^[+-]?[\d.,]+$/.test(s) || !/\d/.test(s)) return NaN;
  const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
  if (dot >= 0 && comma >= 0) { const dec = dot > comma ? '.' : ','; return Number(s.split(dec === '.' ? ',' : '.').join('').replace(',', '.')); }
  if (comma >= 0) return Number((s.match(/,/g)!.length > 1 ? s.replace(/,/g, '') : s.replace(',', '.')));
  if (dot >= 0 && (s.match(/\./g)!.length > 1 || (dotThousands && /^[+-]?[1-9]\d{0,2}\.\d{3}$/.test(s)))) return Number(s.replace(/\./g, ''));
  return Number(s);
}

export type ImportField = 'cantidad' | 'largo' | 'ancho' | 'espesor' | 'material' | 'mueble' | 'pieza' | 'l1' | 'l2' | 'a1' | 'a2' | 'cantosLargo' | 'cantosAncho';
export const IMPORT_FIELDS: Record<ImportField, string> = { cantidad: 'Cantidad', largo: 'Largo', ancho: 'Ancho', espesor: 'Espesor', material: 'Material', mueble: 'Mueble', pieza: 'Pieza', l1: 'Canto largo 1', l2: 'Canto largo 2', a1: 'Canto ancho 1', a2: 'Canto ancho 2', cantosLargo: 'N.º de cantos largos', cantosAncho: 'N.º de cantos anchos' };
export interface ImportOptions {
  /** Fila de títulos (desde 1); 0 = sin títulos. Los datos empiezan en la siguiente. */
  headerRow: number;
  /** Índice de columna (desde 0) de cada dato. */
  map: Partial<Record<ImportField, number>>;
  unit: CutUnit;
  /** Material para las filas sin material o con uno que no está en el proyecto. */
  material: string;
  /** Crea los materiales que falten, copiando la plancha de `material`. */
  createMaterials: boolean;
  group: string;
}

/** Fila de títulos y asignación probables. */
export function guessImport(rows: CellValue[][]): { headerRow: number; map: ImportOptions['map'] } {
  let best: { headerRow: number; map: ImportOptions['map'] } = { headerRow: 0, map: {} };
  rows.slice(0, 30).forEach((r, i) => {
    const map: ImportOptions['map'] = {};
    r.forEach((v, c) => { const f = typeof v === 'string' ? guessField(v) : null; if (f && Object.hasOwn(IMPORT_FIELDS, f) && map[f as ImportField] === undefined) map[f as ImportField] = c; });
    if (map.largo !== undefined && map.ancho !== undefined && Object.keys(map).length > Object.keys(best.map).length) best = { headerRow: i + 1, map };
  });
  return best;
}

const MAX_PARTS = 2000;
const norm = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const isEdge = (v: CellValue | undefined): boolean => (typeof v === 'number' ? v > 0 : !!v && !/^(0+([.,]0+)?|no|n|false|falso|sin|ninguno|-+)$/i.test(v.trim()));
const edgeCount = (v: CellValue | undefined): number => { if (typeof v === 'string' && /^x+$/i.test(v.trim())) return Math.min(2, v.trim().length); const n = parseMeasure(v); return Number.isFinite(n) ? Math.max(0, Math.min(2, Math.round(n))) : isEdge(v) ? 1 : 0; };

/** Convierte las filas en piezas SIN tocar el proyecto; aplicar con applyImport. */
export function planImport(project: Project, rows: CellValue[][], o: ImportOptions): { parts: Part[]; materials: Material[]; warnings: string[]; skipped: number } {
  const base = project.materials.find((m) => m.id === o.material);
  if (!base) throw new Error('Elige un material del proyecto para las filas sin material.');
  if (o.map.largo === undefined || o.map.ancho === undefined) throw new Error('Indica qué columnas son el largo y el ancho.');
  const k = { mm: 1, cm: 10, m: 1000 }[o.unit], parts: Part[] = [], materials: Material[] = [], warnings: string[] = [];
  const unknown = new Set<string>(), thick = new Set<string>();
  let skipped = 0, swapped = 0, num = project.parts.reduce((m, p) => Math.max(m, Number(/^p(\d+)$/.exec(p.id)?.[1] ?? 0)), 0);
  const at = (r: CellValue[], f: ImportField): CellValue | undefined => { const c = o.map[f]; return c === undefined ? undefined : r[c]; };
  const txt = (v: CellValue | undefined): string => (v === null || v === undefined ? '' : String(v).trim());
  const taken = new Set(project.parts.map(groupOf));
  const groups = new Map<string, string>();
  const groupFor = (raw: string): string => { let g = groups.get(raw); if (!g) { g = raw; for (let i = 1; taken.has(g); i++) g = `${raw} (importado${i > 1 ? ` ${i}` : ''})`; groups.set(raw, g); } return g; };
  const ids = new Set(project.materials.map((m) => m.id));
  const min = project.parts.length ? boundsOf(project.parts).max[0] + 500 : 0;
  let x = min, z = 0, depth = 0;

  for (const r of rows.slice(o.headerRow)) {
    if (!r.some((v) => v !== null && v !== '')) continue;
    const L = cleanMm(parseMeasure(at(r, 'largo'), o.unit === 'mm') * k), A = cleanMm(parseMeasure(at(r, 'ancho'), o.unit === 'mm') * k);
    const qty = o.map.cantidad === undefined ? 1 : Math.round(parseMeasure(at(r, 'cantidad')));
    if (!(L > 0) || !(A > 0) || !(qty > 0)) { skipped++; continue; }
    const wanted = txt(at(r, 'material')), t0 = parseMeasure(at(r, 'espesor'), false); // el espesor se lee siempre en mm
    let mat = wanted ? [...project.materials, ...materials].filter((m) => !m.purchased).find((m) => norm(m.name) === norm(wanted) || norm(m.id) === norm(wanted)) : base;
    if (!mat && o.createMaterials) {
      let id = norm(wanted).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'material';
      for (let i = 2, b = id; ids.has(id); i++) id = `${b}-${i}`;
      ids.add(id);
      const { price: _p, texture: _t, ...rest } = base;
      mat = { ...rest, id, name: wanted, thickness: t0 > 0 ? t0 : base.thickness };
      materials.push(mat);
    }
    if (!mat) { unknown.add(wanted); mat = base; }
    const T = t0 > 0 ? t0 : mat.thickness;
    if (Math.abs(T - mat.thickness) > 0.01) thick.add(`${mat.name}: ${T} mm`);
    if (T >= Math.min(L, A)) { skipped++; continue; } // el programa llama espesor a la medida menor
    let largo = o.map.cantosLargo !== undefined ? edgeCount(at(r, 'cantosLargo')) : +isEdge(at(r, 'l1')) + +isEdge(at(r, 'l2'));
    let ancho = o.map.cantosAncho !== undefined ? edgeCount(at(r, 'cantosAncho')) : +isEdge(at(r, 'a1')) + +isEdge(at(r, 'a2'));
    if (A > L) { [largo, ancho] = [ancho, largo]; if (mat.grain) swapped++; }
    if (parts.length + qty > MAX_PARTS) throw new Error(`La lista supera las ${MAX_PARTS} piezas.`);
    const group = groupFor(txt(at(r, 'mueble')) || o.group || 'Importado'), name = txt(at(r, 'pieza')) || `Pieza ${cleanMm(L)}×${cleanMm(A)}`;
    for (let i = 0; i < qty; i++) {
      if (x > min && x + L > min + 8000) { x = min; z += depth + 100; depth = 0; }
      parts.push({ id: `p${++num}`, name, size: [L, T, A], position: [cleanMm(x), 0, cleanMm(z)], material: mat.id, group, edges: { largo, ancho } as Edges });
      x += L + 100; depth = Math.max(depth, A);
    }
  }
  if (skipped) warnings.push(`${skipped} fila(s) sin medidas o cantidad válidas se omiten.`);
  if (unknown.size) warnings.push(`Materiales que no están en el proyecto (se usa «${base.name}»): ${[...unknown].slice(0, 6).join(', ')}.`);
  if (thick.size) warnings.push(`El espesor de la lista no coincide con el del material: ${[...thick].slice(0, 6).join(', ')}.`);
  if (swapped) warnings.push(`${swapped} fila(s) con veta tienen el ancho mayor que el largo: MuebleCAD pone la veta en el lado más largo; revísalas.`);
  return { parts, materials, warnings, skipped };
}

export function applyImport(project: Project, plan: { parts: Part[]; materials: Material[] }): void { project.materials.push(...plan.materials); project.parts.push(...plan.parts); }
