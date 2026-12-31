import type { CutRow } from './cutRows';
import { cutSettingsFor, grainAlongX, stockFor } from './cutSettings';
import type { Project } from './types';
import { cleanMm } from './units';

/**
 * Plantillas para exportar la lista de cortes con el formato que pide cada tienda, taller u optimizador. Aquí están el modelo, las plantillas
 * de fábrica y el paso de filas de corte a tablas; los formatos de archivo están en cutExport.ts. Guía: docs/exportar-cortes.md.
 */

export type CutUnit = 'mm' | 'cm' | 'm';
export type CutFormat = 'csv' | 'txt' | 'tsv' | 'xlsx' | 'ods' | 'html' | 'pdf' | 'json' | 'ptx' | 'tienda';
export const FORMAT_LABEL: Record<CutFormat, string> = {
  csv: 'CSV', txt: 'TXT', tsv: 'TSV (tabulaciones)', xlsx: 'Excel (.xlsx)', ods: 'OpenDocument (.ods)', html: 'HTML imprimible', pdf: 'PDF', json: 'JSON',
  ptx: 'PTX de piezas (experimental)', tienda: 'Rellenar el Excel de la tienda',
};

/** Datos que puede llevar una columna. */
export const CUT_FIELDS = {
  numero: 'N.º de fila', cantidad: 'Cantidad', mueble: 'Mueble', pieza: 'Pieza', etiqueta: 'Mueble + pieza', id: 'Id de pieza',
  material: 'Material (nombre)', materialId: 'Material (código)', espesor: 'Espesor',
  largo: 'Largo (medida elegida)', ancho: 'Ancho (medida elegida)', largoTerminado: 'Largo terminado', anchoTerminado: 'Ancho terminado', largoCorte: 'Largo de corte', anchoCorte: 'Ancho de corte',
  veta: 'Veta', l1: 'Canto largo 1', l2: 'Canto largo 2', a1: 'Canto ancho 1', a2: 'Canto ancho 2', cantosLargo: 'Cantos a lo largo (los dos)', cantosAncho: 'Cantos a lo ancho (los dos)',
  cantos: 'Cantos (combinado)', cantoEspesor: 'Espesor del canto', cantoMetros: 'Metros de canto', area: 'Área (m²)', notas: 'Notas / mecanizado', fijo: 'Valor fijo', vacio: 'Columna vacía',
} as const;
export type CutField = keyof typeof CUT_FIELDS;

export interface CutColumn {
  field: CutField;
  title: string;
  /** Texto para `fijo`. */
  value?: string;
  /** Letra de la columna del Excel de la tienda (solo formato `tienda`). */
  col?: string;
}

export interface CutTemplate {
  version: 1;
  id: string;
  name: string;
  description?: string;
  format: CutFormat;
  columns: CutColumn[];
  header: boolean;
  /** Filas previas; cada una es una lista de celdas con marcas como {proyecto} o {cliente}. */
  before: string[][];
  measure: 'terminada' | 'corte';
  unit: CutUnit;
  thicknessUnit: CutUnit;
  decimals: number;
  /** Quita los ceros finales: 600 en vez de 600,0. */
  trimZeros: boolean;
  decimalSep: ',' | '.';
  /** Separador de columnas de CSV/TXT; `fijo` = columnas alineadas con espacios (solo TXT). */
  delimiter: string;
  /** `nunca` quita comillas y separadores de los textos, para programas que no entienden comillas. */
  quotes: 'auto' | 'siempre' | 'nunca';
  encoding: 'utf8' | 'utf8-bom' | 'windows-1252';
  eol: 'crlf' | 'lf';
  /** Antepone un apóstrofo a los textos de CSV/TXT/TSV que una planilla tomaría por fórmula. */
  formulaGuard: boolean;
  /** `iguales`: junta piezas idénticas; `pieza`: una fila por pieza. */
  rows: 'iguales' | 'pieza';
  sort: 'original' | 'material' | 'tamano' | 'mueble';
  split: 'uno' | 'material' | 'hoja';
  /** Si la veta va a lo ancho, intercambia largo y ancho (y sus cantos) para que el largo siempre siga la veta. */
  lengthAlongGrain: boolean;
  edges: {
    mode: 'cantidad' | 'espesor' | 'si-no' | 'x' | 'codigo';
    yes: string; no: string;
    /** Modo `codigo`: código por espesor de canto (mm); el que no tiene espesor vale para cualquiera. Admite {lado} y {espesor}. */
    codes: { thickness?: number; code: string }[];
    /** Columna combinada: texto "2L 1A", lados "L1+L2+A1", cifras "1110" (L1 L2 A1 A2) o tabla propia. */
    combined: 'texto' | 'lados' | 'cifras' | 'propio';
    /** Tabla propia por cantidad de lados largos y anchos. */
    combos: { l: number; a: number; code: string }[];
  };
  grain: { largo: string; ancho: string; libre: string };
  fileName: string;
  store?: StoreSheet;
}

/** Excel de la tienda guardado dentro de la plantilla y dónde se escribe en él. */
export interface StoreSheet { fileName: string; data: string; sheet: string; startRow: number; lastRow?: number; clearRest: boolean; cells: { ref: string; value: string }[] }

/** Datos que se escriben al exportar y NO se guardan en la plantilla. */
export interface CutVars { cliente?: string; obra?: string; fecha?: string }
export const TOKENS = ['proyecto', 'cliente', 'obra', 'fecha', 'material', 'espesor', 'plancha_largo', 'plancha_ancho', 'plancha_veta', 'plancha_cantidad', 'sierra', 'total'] as const;

export const MAX_STORE_FILE = 8 * 1024 * 1024;

export function baseTemplate(patch: Partial<CutTemplate> & { id: string; name: string }): CutTemplate {
  return {
    version: 1, format: 'csv', columns: [], header: true, before: [], measure: 'corte', unit: 'mm', thicknessUnit: 'mm', decimals: 2, trimZeros: true, decimalSep: ',', delimiter: ';',
    quotes: 'auto', encoding: 'utf8-bom', eol: 'crlf', formulaGuard: true, rows: 'iguales', sort: 'material', split: 'uno', lengthAlongGrain: false,
    edges: { mode: 'cantidad', yes: 'Sí', no: 'No', codes: [], combined: 'texto', combos: [] }, grain: { largo: 'Largo', ancho: 'Ancho', libre: 'Libre' }, fileName: '{proyecto}-cortes', ...patch,
  };
}

const c = (field: CutField, title: string = CUT_FIELDS[field], value?: string): CutColumn => ({ field, title, ...(value === undefined ? {} : { value }) });
const ES_EDGES = [c('l1', 'Canto L1'), c('l2', 'Canto L2'), c('a1', 'Canto A1'), c('a2', 'Canto A2')];

/** Plantillas de fábrica. Las de programas concretos solo existen si su formato está documentado en público (enlaces en docs/exportar-cortes.md). */
export const FACTORY_TEMPLATES: readonly CutTemplate[] = [
  baseTemplate({ id: 'fabrica-simple', name: 'Lista simple', description: 'Cantidad, medidas de corte y material. Sirve para la mayoría de los pedidos.', format: 'xlsx', columns: [c('cantidad'), c('largo', 'Largo (mm)'), c('ancho', 'Ancho (mm)'), c('espesor', 'Espesor (mm)'), c('material', 'Material'), c('cantos', 'Cantos'), c('cantoEspesor', 'Canto (mm)'), c('etiqueta', 'Pieza'), c('notas', 'Notas')] }),
  baseTemplate({ id: 'fabrica-cantos', name: 'Con cantos por lado', description: 'Una X en cada lado que lleva tapacanto, y la veta.', format: 'xlsx', columns: [c('numero', 'N.º'), c('cantidad'), c('largo', 'Largo (mm)'), c('ancho', 'Ancho (mm)'), ...ES_EDGES, c('veta'), c('material', 'Material'), c('espesor', 'Espesor (mm)'), c('mueble'), c('pieza'), c('notas', 'Notas')], edges: { ...baseTemplate({ id: '', name: '' }).edges, mode: 'x' } }),
  baseTemplate({ id: 'fabrica-espesores', name: 'Con el espesor de cada canto', description: 'En cada lado, el espesor de su tapacanto en mm (0 = sin canto). Lleva la medida terminada y la de corte.', format: 'xlsx', columns: [c('numero', 'N.º'), c('cantidad'), c('largoCorte', 'Largo de corte (mm)'), c('anchoCorte', 'Ancho de corte (mm)'), c('largoTerminado', 'Largo terminado (mm)'), c('anchoTerminado', 'Ancho terminado (mm)'), c('l1', 'Canto L1 (mm)'), c('l2', 'Canto L2 (mm)'), c('a1', 'Canto A1 (mm)'), c('a2', 'Canto A2 (mm)'), c('veta'), c('material', 'Material'), c('espesor', 'Espesor (mm)'), c('mueble'), c('pieza'), c('notas', 'Notas')], edges: { ...baseTemplate({ id: '', name: '' }).edges, mode: 'espesor' } }),
  baseTemplate({ id: 'fabrica-optimizador', name: 'Tipo optimizador (CSV)', description: 'CSV sin adornos, para programas en los que tú indicas qué es cada columna al importar.', columns: [c('materialId', 'Material'), c('cantidad'), c('largo', 'Largo'), c('ancho', 'Ancho'), c('espesor'), c('veta'), ...ES_EDGES, c('etiqueta', 'Etiqueta')], measure: 'corte', decimalSep: '.', encoding: 'utf8', edges: { ...baseTemplate({ id: '', name: '' }).edges, mode: 'cantidad' }, grain: { largo: '1', ancho: '2', libre: '0' } }),
  baseTemplate({ id: 'fabrica-taller', name: 'Hoja para el taller (PDF)', description: 'Para imprimir: medida terminada y medida de corte, con cantos y notas.', format: 'pdf', columns: [c('numero', 'N.º'), c('cantidad', 'Cant.'), c('mueble'), c('pieza'), c('material', 'Material'), c('largoTerminado', 'Largo'), c('anchoTerminado', 'Ancho'), c('espesor', 'Esp.'), c('largoCorte', 'Corte L'), c('anchoCorte', 'Corte A'), c('cantos', 'Cantos'), c('notas', 'Notas')], before: [['Proyecto', '{proyecto}'], ['Cliente', '{cliente}'], ['Obra', '{obra}'], ['Fecha', '{fecha}']] }),
  baseTemplate({
    id: 'fabrica-opticutter', name: 'Opticutter (planchas)', description: 'CSV por claves N/M/K/S/P de su manual de importación. Un archivo por material.', split: 'material', header: false, delimiter: ',', decimalSep: '.', encoding: 'utf8', measure: 'corte',
    before: [['N', '{proyecto}'], ['M', '{material}'], ['K', '{sierra}'], ['@', 'Length', 'Width', 'Quantity', 'Grain direction'], ['S', '{plancha_largo}', '{plancha_ancho}', '{plancha_cantidad}', '{plancha_veta}'], ['@', 'Length', 'Width', 'Quantity', 'Grain direction', 'Label']],
    columns: [c('fijo', 'Clave', 'P'), c('largo', 'Length'), c('ancho', 'Width'), c('cantidad', 'Quantity'), c('veta', 'Grain direction'), c('etiqueta', 'Label')], grain: { largo: 'h', ancho: 'v', libre: '' }, fileName: '{proyecto}-{material}-opticutter',
  }),
  baseTemplate({
    id: 'fabrica-opticut', name: 'OptiCut (CSV)', description: 'Material, cantidad, referencia, alto, ancho y veta, en el orden de la guía de Wood Designer. El material debe existir ya en OptiCut.', header: false, decimalSep: '.', encoding: 'windows-1252', measure: 'corte',
    columns: [c('material', 'Material'), c('cantidad', 'Quantity'), c('etiqueta', 'Reference'), c('largo', 'Height'), c('ancho', 'Width'), c('veta', 'Grain')], grain: { largo: '1', ancho: '2', libre: '0' }, fileName: '{proyecto}-opticut',
  }),
  baseTemplate({
    id: 'fabrica-maxcut', name: 'MaxCut (CSV)', description: 'Columnas del CSV de ejemplo de MaxCut. Los nombres de material y de canto deben coincidir con los de tu biblioteca.', measure: 'corte', decimalSep: '.', encoding: 'utf8', before: [['Sep=;']],
    columns: [c('fijo', 'Type', 'Input Panel'), c('pieza', 'Name'), c('largo', 'Length'), c('ancho', 'Width'), c('cantidad', 'Quantity'), c('notas', 'Notes'), c('veta', 'Can Rotate (0 = No / 1 = Yes / 2 = Same As Material)'), c('material', 'Material'), c('l1', 'Edging Length 1'), c('l2', 'Edging Length 2'), c('a1', 'Edging Width 1'), c('a2', 'Edging Width 2'), c('mueble', 'Group')],
    edges: { mode: 'codigo', yes: '', no: '', codes: [{ code: '{espesor}mm Edging' }], combined: 'texto', combos: [] }, grain: { largo: '0', ancho: '0', libre: '1' }, lengthAlongGrain: true, fileName: '{proyecto}-maxcut',
  }),
  baseTemplate({
    id: 'fabrica-cutlistoptimizer', name: 'CutList Optimizer (CSV)', description: 'Reconoce las columnas por su título. Sin veta: actívala en el programa. Basada en fuentes de terceros.', delimiter: ',', decimalSep: '.', encoding: 'utf8', quotes: 'nunca', measure: 'corte',
    columns: [c('largo', 'Length'), c('ancho', 'Width'), c('cantidad', 'Qty'), c('material', 'Material'), c('etiqueta', 'Label'), c('fijo', 'Enabled', 'true')], fileName: '{proyecto}-cutlistoptimizer',
  }),
  baseTemplate({ id: 'fabrica-ptx', name: 'Cut Rite / PTX, solo piezas (experimental)', description: 'Pattern Exchange con piezas y materiales, sin planchas ni patrones. Sin probar en Cut Rite: haz antes una importación de prueba.', format: 'ptx', columns: [c('etiqueta', 'Código')], decimalSep: '.', delimiter: ',', encoding: 'windows-1252', measure: 'corte', fileName: '{proyecto}' }),
];

// ---------------------------------------------------------------- validar lo que viene de un archivo

const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' ? String(v) : '');
const oneOf = <T>(v: unknown, list: readonly T[], def: T): T => (list.includes(v as T) ? (v as T) : def);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const TEMPLATE_ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const isFactory = (id: string): boolean => id.startsWith('fabrica-');

/** Devuelve una plantilla completa y segura a partir de un JSON cualquiera (archivo importado o guardado por otra versión). Lanza si no es una plantilla. */
export function normalizeTemplate(raw: unknown): CutTemplate {
  const r = obj(raw), d = baseTemplate({ id: 'x', name: 'x' }), e = obj(r.edges), g = obj(r.grain), s = obj(r.store);
  if (!Array.isArray(r.columns) || !str(r.name).trim()) throw new Error('No es una plantilla de exportación de MuebleCAD.');
  if (typeof r.version === 'number' && r.version > 1) throw new Error('La plantilla es de una versión más nueva de MuebleCAD.');
  const columns = arr(r.columns, 100).map((x) => obj(x)).filter((x) => Object.hasOwn(CUT_FIELDS, str(x.field))).map((x): CutColumn => {
    const col = str(x.col, 3).toUpperCase();
    return { field: x.field as CutField, title: str(x.title), ...(typeof x.value === 'string' ? { value: str(x.value) } : {}), ...(/^[A-Z]{1,3}$/.test(col) ? { col } : {}) };
  });
  if (!columns.length) throw new Error('La plantilla no tiene columnas reconocibles.');
  const bool = (v: unknown, def: boolean): boolean => (typeof v === 'boolean' ? v : def);
  const int = (v: unknown, lo: number, hi: number, def: number): number => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v as number))) : def);
  const format = oneOf(r.format, Object.keys(FORMAT_LABEL) as CutFormat[], 'csv');
  const data = typeof s.data === 'string' && s.data.length <= Math.ceil(MAX_STORE_FILE / 3) * 4 && /^[A-Za-z0-9+/]+=*$/.test(s.data) ? s.data : '';
  if (format === 'tienda' && !data) throw new Error('A la plantilla le falta el Excel de la tienda (o supera los 8 MB).');
  const id = str(r.id);
  return {
    version: 1, id: TEMPLATE_ID.test(id) ? id : newTemplateId(), name: str(r.name, 80).trim(), ...(str(r.description) ? { description: str(r.description, 400) } : {}), format, columns,
    header: bool(r.header, d.header), before: arr(r.before, 40).map((line) => arr(line, 50).map((x) => str(x))), measure: oneOf(r.measure, ['terminada', 'corte'] as const, d.measure),
    unit: oneOf(r.unit, ['mm', 'cm', 'm'] as const, 'mm'), thicknessUnit: oneOf(r.thicknessUnit, ['mm', 'cm', 'm'] as const, 'mm'), decimals: int(r.decimals, 0, 4, d.decimals), trimZeros: bool(r.trimZeros, d.trimZeros),
    decimalSep: oneOf(r.decimalSep, [',', '.'] as const, ','), delimiter: str(r.delimiter, 5).replace(/["\r\n]/g, '') || ';', quotes: oneOf(r.quotes, ['auto', 'siempre', 'nunca'] as const, 'auto'),
    encoding: oneOf(r.encoding, ['utf8', 'utf8-bom', 'windows-1252'] as const, 'utf8-bom'), eol: oneOf(r.eol, ['crlf', 'lf'] as const, 'crlf'), formulaGuard: bool(r.formulaGuard, true),
    rows: oneOf(r.rows, ['iguales', 'pieza'] as const, 'iguales'), sort: oneOf(r.sort, ['original', 'material', 'tamano', 'mueble'] as const, 'material'), split: oneOf(r.split, ['uno', 'material', 'hoja'] as const, 'uno'), lengthAlongGrain: bool(r.lengthAlongGrain, false),
    edges: {
      mode: oneOf(e.mode, ['cantidad', 'espesor', 'si-no', 'x', 'codigo'] as const, 'cantidad'), yes: typeof e.yes === 'string' ? str(e.yes, 40) : d.edges.yes, no: typeof e.no === 'string' ? str(e.no, 40) : d.edges.no,
      codes: arr(e.codes, 40).map(obj).map((x) => ({ ...(Number.isFinite(x.thickness) ? { thickness: x.thickness as number } : {}), code: str(x.code, 60) })),
      combined: oneOf(e.combined, ['texto', 'lados', 'cifras', 'propio'] as const, 'texto'), combos: arr(e.combos, 9).map(obj).map((x) => ({ l: int(x.l, 0, 2, 0), a: int(x.a, 0, 2, 0), code: str(x.code, 60) })),
    },
    grain: { largo: typeof g.largo === 'string' ? str(g.largo, 40) : d.grain.largo, ancho: typeof g.ancho === 'string' ? str(g.ancho, 40) : d.grain.ancho, libre: typeof g.libre === 'string' ? str(g.libre, 40) : d.grain.libre },
    fileName: str(r.fileName, 120) || d.fileName,
    ...(data ? { store: { fileName: str(s.fileName, 120) || 'plantilla.xlsx', data, sheet: str(s.sheet, 60), startRow: int(s.startRow, 1, 1048576, 2), ...(Number.isFinite(s.lastRow) && (s.lastRow as number) > 0 ? { lastRow: int(s.lastRow, 1, 1048576, 1) } : {}), clearRest: bool(s.clearRest, false), cells: arr(s.cells, 100).map(obj).map((x) => ({ ref: str(x.ref, 10).toUpperCase(), value: str(x.value) })).filter((x) => /^[A-Z]{1,3}\d{1,7}$/.test(x.ref)) } } : {}),
  };
}
export const newTemplateId = (): string => `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7).padEnd(5, '0')}`;
export const copyTemplate = (t: CutTemplate, name: string): CutTemplate => ({ ...(JSON.parse(JSON.stringify(t)) as CutTemplate), id: newTemplateId(), name });

// ---------------------------------------------------------------- filas -> tablas

/** Celda con tipo: los números se escriben como número en las planillas y con el separador decimal elegido en los textos. */
export type Cell = { n: number; dec: number; trim: boolean } | { s: string };
export interface CutTable { material?: string; title: string; fileName: string; before: string[][]; header: string[]; rows: Cell[][]; source: CutRow[] }
export interface SheetInfo { w: number; h: number; qty?: number; veta: 'largo' | 'ancho' | 'libre' }
export interface ProjectInfo {
  name: string; kerf: number;
  /** `kerf`, `sheets` y `trimmed` (hay refilado) salen de los ajustes de corte de cada material; sin ellos valen la sierra general y la medida de la ficha. */
  materials: { id: string; name: string; thickness: number; sheetW: number; sheetH: number; grain: boolean; kerf?: number; sheets?: SheetInfo[]; trimmed?: boolean }[];
}

/** Lo que la exportación necesita del proyecto, con la sierra y las planchas que de verdad rigen para cada material (primero las planchas enteras, luego los retazos). */
export function exportInfo(project: Project): ProjectInfo {
  return {
    name: project.name, kerf: project.kerf,
    materials: project.materials.map((m) => {
      const s = cutSettingsFor(project, m.id), grain = !!m.grain && s.respectGrain;
      const stock = stockFor(project, m).filter((x) => x.qty !== 0).sort((a, b) => +!!a.offcut - +!!b.offcut);
      return {
        id: m.id, name: m.name, thickness: m.thickness, sheetW: m.sheetW, sheetH: m.sheetH, grain, kerf: s.kerf, trimmed: Object.values(s.trim).some((v) => v > 0),
        sheets: stock.map((x) => ({ w: x.w, h: x.h, ...(x.qty === undefined ? {} : { qty: x.qty }), veta: !grain ? 'libre' : grainAlongX(x) ? 'largo' : 'ancho' })),
      };
    }),
  };
}
const sheetsOf = (m: ProjectInfo['materials'][number]): SheetInfo[] => (m.sheets?.length ? m.sheets : [{ w: m.sheetW, h: m.sheetH, veta: m.grain ? 'largo' : 'libre' }]);

const PER_MM: Record<CutUnit, number> = { mm: 1, cm: 0.1, m: 0.001 };
const roundTo = (v: number, dec: number): number => { const k = 10 ** dec; return Math.round((v + Number.EPSILON * Math.sign(v)) * k + 1e-7 * Math.sign(v)) / k; };
export const cellText = (x: Cell, sep: ',' | '.'): string => ('s' in x ? x.s : (x.trim ? String(Number(x.n.toFixed(x.dec))) : x.n.toFixed(x.dec)).replace('.', sep));
const mm = (n: number): string => String(cleanMm(n));

export function expandTokens(s: string, values: Record<string, string>): string { return s.replace(/\{([a-z_]+)\}/g, (m, k: string) => values[k] ?? m); }
export const safeFileName = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120) || 'cortes';

/** Agrupa piezas idénticas (o las separa de a una) según la plantilla. Los nombres distintos se juntan con coma. */
export function arrangeRows(rows: CutRow[], t: Pick<CutTemplate, 'rows' | 'sort' | 'lengthAlongGrain'>): CutRow[] {
  let list = rows.map((r): CutRow => (t.lengthAlongGrain && r.grain === 'ancho'
    ? { ...r, grain: 'largo', finishedLength: r.finishedWidth, finishedWidth: r.finishedLength, cutLength: r.cutWidth, cutWidth: r.cutLength, edges: { l1: r.edges.a1, l2: r.edges.a2, a1: r.edges.l1, a2: r.edges.l2 } } : { ...r }));
  if (t.rows === 'pieza') list = list.flatMap((r) => Array.from({ length: Math.max(0, Math.round(r.qty)) }, () => ({ ...r, qty: 1 })));
  else {
    const seen = new Map<string, { row: CutRow; ids: Set<string>; names: Set<string>; groups: Set<string> }>();
    for (const r of list) {
      const key = JSON.stringify([r.material, r.thickness, r.finishedLength, r.finishedWidth, r.cutLength, r.cutWidth, r.grain, r.edges.l1, r.edges.l2, r.edges.a1, r.edges.a2, r.notes]);
      const s = seen.get(key);
      if (!s) seen.set(key, { row: r, ids: new Set([r.id]), names: new Set([r.name]), groups: new Set([r.group]) });
      else { s.row.qty += r.qty; s.ids.add(r.id); s.names.add(r.name); s.groups.add(r.group); }
    }
    list = [...seen.values()].map((s) => ({ ...s.row, id: [...s.ids].join(', '), name: [...s.names].join(', '), group: [...s.groups].join(', ') }));
  }
  const size = (a: CutRow, b: CutRow): number => b.finishedLength * b.finishedWidth - a.finishedLength * a.finishedWidth || b.finishedLength - a.finishedLength;
  if (t.sort === 'material') list.sort((a, b) => a.materialName.localeCompare(b.materialName, 'es') || size(a, b));
  else if (t.sort === 'tamano') list.sort(size);
  else if (t.sort === 'mueble') list.sort((a, b) => a.group.localeCompare(b.group, 'es', { numeric: true }) || a.materialName.localeCompare(b.materialName, 'es') || size(a, b));
  return list;
}

function edgeCell(sides: [string, number][], t: CutTemplate): Cell {
  const on = sides.filter(([, th]) => th > 0), e = t.edges;
  switch (e.mode) {
    case 'cantidad': return { n: on.length, dec: 0, trim: true };
    case 'espesor': {
      const u = [...new Set(on.map(([, th]) => th))];
      return u.length > 1 ? { s: on.map(([, th]) => mm(th).replace('.', t.decimalSep)).join('/') } : { n: u[0] ?? 0, dec: 2, trim: true };
    }
    case 'si-no': return { s: on.length ? e.yes : e.no };
    case 'x': return { s: 'X'.repeat(on.length) };
    case 'codigo': {
      if (!on.length) return { s: e.no };
      return { s: [...new Set(on.map(([side, th]) => {
        const code = e.codes.find((k) => k.thickness !== undefined && Math.abs(k.thickness - th) < 1e-6) ?? e.codes.find((k) => k.thickness === undefined);
        return expandTokens(code?.code ?? '{espesor}', { lado: side, espesor: mm(th).replace('.', t.decimalSep) });
      }))].join('+') };
    }
  }
}
function combinedCell(r: CutRow, t: CutTemplate): Cell {
  const { l1, l2, a1, a2 } = r.edges, l = +(l1 > 0) + +(l2 > 0), a = +(a1 > 0) + +(a2 > 0);
  switch (t.edges.combined) {
    case 'cifras': return { s: [l1, l2, a1, a2].map((x) => (x > 0 ? '1' : '0')).join('') };
    case 'lados': return { s: ([['L1', l1], ['L2', l2], ['A1', a1], ['A2', a2]] as const).filter(([, x]) => x > 0).map(([k]) => k).join('+') || t.edges.no };
    case 'propio': return { s: t.edges.combos.find((x) => x.l === l && x.a === a)?.code ?? (l + a ? `${l}L ${a}A` : t.edges.no) };
    default: return { s: [l ? `${l}L` : '', a ? `${a}A` : ''].filter(Boolean).join(' ') || t.edges.no };
  }
}

function fieldCell(col: CutColumn, r: CutRow, i: number, t: CutTemplate, tokens: Record<string, string>): Cell {
  const len = (v: number): Cell => ({ n: roundTo(v * PER_MM[t.unit], t.decimals), dec: t.decimals, trim: t.trimZeros });
  const cut = t.measure === 'corte', e = r.edges;
  switch (col.field) {
    case 'numero': return { n: i + 1, dec: 0, trim: true };
    case 'cantidad': return { n: r.qty, dec: 0, trim: true };
    case 'mueble': return { s: r.group };
    case 'pieza': return { s: r.name };
    case 'etiqueta': return { s: r.group.split(', ').every((g) => r.name.toLowerCase().includes(g.toLowerCase())) ? r.name : `${r.group} - ${r.name}` };
    case 'id': return { s: r.id };
    case 'material': return { s: r.materialName };
    case 'materialId': return { s: r.material };
    case 'espesor': return { n: roundTo(r.thickness * PER_MM[t.thicknessUnit], 4), dec: 4, trim: true };
    case 'largo': return len(cut ? r.cutLength : r.finishedLength);
    case 'ancho': return len(cut ? r.cutWidth : r.finishedWidth);
    case 'largoTerminado': return len(r.finishedLength);
    case 'anchoTerminado': return len(r.finishedWidth);
    case 'largoCorte': return len(r.cutLength);
    case 'anchoCorte': return len(r.cutWidth);
    case 'veta': return { s: t.grain[r.grain] };
    case 'l1': return edgeCell([['L1', e.l1]], t);
    case 'l2': return edgeCell([['L2', e.l2]], t);
    case 'a1': return edgeCell([['A1', e.a1]], t);
    case 'a2': return edgeCell([['A2', e.a2]], t);
    case 'cantosLargo': return edgeCell([['L1', e.l1], ['L2', e.l2]], t);
    case 'cantosAncho': return edgeCell([['A1', e.a1], ['A2', e.a2]], t);
    case 'cantos': return combinedCell(r, t);
    case 'cantoEspesor': { const u = [...new Set([e.l1, e.l2, e.a1, e.a2].filter((x) => x > 0))]; return u.length > 1 ? { s: u.map((x) => mm(x).replace('.', t.decimalSep)).join('/') } : { n: u[0] ?? 0, dec: 2, trim: true }; }
    case 'cantoMetros': return { n: roundTo((((e.l1 > 0 ? 1 : 0) + (e.l2 > 0 ? 1 : 0)) * r.finishedLength + ((e.a1 > 0 ? 1 : 0) + (e.a2 > 0 ? 1 : 0)) * r.finishedWidth) * r.qty / 1000, 2), dec: 2, trim: t.trimZeros };
    case 'area': return { n: roundTo((r.finishedLength * r.finishedWidth * r.qty) / 1e6, 3), dec: 3, trim: t.trimZeros };
    case 'notas': return { s: r.notes };
    case 'fijo': return { s: expandTokens(col.value ?? '', tokens) };
    case 'vacio': return { s: '' };
  }
}

export interface CutFilter { groups?: string[]; materials?: string[] }
export const filterRows = (rows: CutRow[], f: CutFilter = {}): CutRow[] => rows.filter((r) => (!f.groups?.length || f.groups.includes(r.group)) && (!f.materials?.length || f.materials.includes(r.material)));

export function tokensFor(info: ProjectInfo, vars: CutVars, material: string | undefined, rows: CutRow[], t: CutTemplate, sheet = 0): Record<string, string> {
  const m = info.materials.find((x) => x.id === material), p = m && sheetsOf(m)[sheet], num = (v: number): string => mm(v).replace('.', t.decimalSep);
  const size = (v: number): string => cellText({ n: roundTo(v * PER_MM[t.unit], t.decimals), dec: t.decimals, trim: true }, t.decimalSep);
  return {
    proyecto: info.name, cliente: vars.cliente ?? '', obra: vars.obra ?? '', fecha: vars.fecha ?? '', material: m?.name ?? rows[0]?.materialName ?? '', espesor: m ? num(m.thickness) : '',
    plancha_largo: p ? size(p.w) : '', plancha_ancho: p ? size(p.h) : '', plancha_veta: p ? t.grain[p.veta] : t.grain.libre, plancha_cantidad: p?.qty === undefined ? '' : String(p.qty), sierra: cellText({ n: roundTo((m?.kerf ?? info.kerf) * PER_MM[t.unit], 4), dec: 4, trim: true }, t.decimalSep), total: String(rows.reduce((s, r) => s + r.qty, 0)),
  };
}

/** Aplica la plantilla: una tabla (o una por material) y avisos sobre lo que se perdería al exportar. */
export function buildTables(rows: CutRow[], t: CutTemplate, info: ProjectInfo, vars: CutVars = {}, filter: CutFilter = {}): { tables: CutTable[]; warnings: string[] } {
  const list = arrangeRows(filterRows(rows, filter), t), warnings: string[] = [];
  const mats = [...new Set(list.map((r) => r.material))];
  const parts = t.split === 'uno' ? [{ material: mats.length === 1 ? mats[0] : undefined, rows: list }] : mats.map((m) => ({ material: m, rows: list.filter((r) => r.material === m) }));
  const names = new Set<string>();
  const tables = parts.map((p): CutTable => {
    const tokens = tokensFor(info, vars, p.material, p.rows, t);
    if (!p.material) tokens.material = '';
    // una fila previa con datos de plancha se repite por cada medida disponible (salvo en el Excel de la tienda, donde cada celda es una sola)
    const mat = info.materials.find((x) => x.id === p.material), nSheets = mat && t.format !== 'tienda' ? sheetsOf(mat).length : 1;
    const before = t.before.flatMap((line) => (nSheets > 1 && line.some((x) => x.includes('{plancha_')) ? Array.from({ length: nSheets }, (_, i) => line.map((x) => expandTokens(x, tokensFor(info, vars, p.material, p.rows, t, i)))) : [line.map((x) => expandTokens(x, tokens))]));
    let base = expandTokens(t.fileName, tokens);
    if (t.split === 'material' && !t.fileName.includes('{material}')) base += `-${tokens.material}`;
    base = safeFileName(base.replace(/-{2,}/g, '-').replace(/-$/, ''));
    let fileName = base;
    for (let i = 2; names.has(fileName.toLowerCase()); i++) fileName = `${base} ${i}`;
    names.add(fileName.toLowerCase());
    return { material: p.material, title: tokens.material || info.name, fileName, before, header: t.columns.map((x) => x.title), rows: p.rows.map((r, i) => t.columns.map((col) => fieldCell(col, r, i, t, tokens))), source: p.rows };
  });

  const has = (...f: CutField[]): boolean => t.columns.some((x) => f.includes(x.field));
  if (!list.length) warnings.push('No hay piezas que exportar con este filtro.');
  if (t.format === 'ptx') {
    if (list.some((r) => r.notes || Object.values(r.edges).some((x) => x > 0))) warnings.push('El PTX lleva solo medidas, cantidades, veta y material: indica aparte los cantos y las notas.');
  } else {
    if (list.some((r) => Object.values(r.edges).some((x) => x > 0)) && !has('l1', 'l2', 'a1', 'a2', 'cantosLargo', 'cantosAncho', 'cantos')) warnings.push('Hay piezas con tapacanto y la plantilla no lo indica en ninguna columna.');
    if (list.some((r) => r.notes) && !has('notas')) warnings.push('Hay piezas con notas (formas, rebajes) y la plantilla no tiene la columna «Notas / mecanizado».');
    if (mats.length > 1 && t.split === 'uno' && !has('material', 'materialId')) warnings.push('Hay varios materiales en el mismo archivo y ninguna columna dice cuál es cada uno.');
    if (!has('cantidad') && t.rows === 'iguales') warnings.push('La plantilla junta piezas iguales pero no tiene la columna «Cantidad».');
  }
  const main = has('largo', 'ancho') || t.format === 'ptx';
  if (main && list.some((r) => r.cutLength !== r.finishedLength || r.cutWidth !== r.finishedWidth)) {
    warnings.push(t.measure === 'corte' ? 'Largo y Ancho van con la medida DE CORTE (tapacanto y sobremedida ya aplicados): avisa en la tienda para que no los descuenten otra vez.' : 'Largo y Ancho van con la medida TERMINADA, no con la de corte: la tienda tiene que descontar el tapacanto.');
  }
  const tooBig = list.filter((r) => { const m = info.materials.find((x) => x.id === r.material); return !!m?.sheets?.length && !m.sheets.some((k) => (r.cutLength <= k.w && r.cutWidth <= k.h) || (r.cutLength <= k.h && r.cutWidth <= k.w)); });
  if (tooBig.length) warnings.push(`${tooBig.length} fila(s) no caben en ninguna plancha (${tooBig.slice(0, 3).map((r) => `${r.name} ${mm(r.cutLength)}×${mm(r.cutWidth)}`).join('; ')}): divídelas en «Cortes» antes de mandar el pedido.`);
  if (t.format !== 'ptx' && t.edges.mode !== 'espesor' && t.edges.mode !== 'codigo' && !has('cantoEspesor') && has('l1', 'l2', 'a1', 'a2', 'cantosLargo', 'cantosAncho', 'cantos') && new Set(list.flatMap((r) => Object.values(r.edges).filter((x) => x > 0))).size > 1) warnings.push('Hay cantos de distinto espesor y la plantilla solo dice qué lados los llevan: usa «Espesor en mm» o agrega la columna «Espesor del canto».');
  if (t.before.some((l) => l.some((x) => x.includes('{plancha_'))) && info.materials.some((m) => m.trimmed && mats.includes(m.id))) warnings.push('El refilado de la plancha no viaja en este archivo: configúralo también en el programa de destino.');
  const used = (r: CutRow): number[] => [...(main ? (t.measure === 'corte' ? [r.cutLength, r.cutWidth] : [r.finishedLength, r.finishedWidth]) : []), ...(has('largoTerminado', 'anchoTerminado') ? [r.finishedLength, r.finishedWidth] : []), ...(has('largoCorte', 'anchoCorte') ? [r.cutLength, r.cutWidth] : [])];
  const lossy = list.filter((r) => used(r).some((v) => Math.abs(roundTo(v * PER_MM[t.unit], t.decimals) / PER_MM[t.unit] - v) > 0.001)).length;
  if (lossy) warnings.push(`${lossy} fila(s) pierden precisión al redondear a ${t.decimals} decimales en ${t.unit}.`);
  return { tables, warnings };
}

// ---------------------------------------------------------------- adivinar columnas por su título

const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9²]+/g, ' ').trim();
const GUESS: [RegExp, CutField][] = [
  [/^(n|no|nro|num|numero|item|n o)$/, 'numero'], [/\b(cant|cantidad|qty|quantity|copias|unidades|piezas cant)\b/, 'cantidad'],
  [/\b(l1|largo 1|length 1|canto largo 1|arriba|superior)\b/, 'l1'], [/\b(l2|largo 2|length 2|canto largo 2|abajo|inferior)\b/, 'l2'],
  [/\b(a1|c1|w1|ancho 1|width 1|canto ancho 1|izquierda|izquierdo|izq)\b/, 'a1'], [/\b(a2|c2|w2|ancho 2|width 2|canto ancho 2|derecha|derecho|der)\b/, 'a2'],
  [/\b(cantos? largos?|tapacantos? largos?)\b/, 'cantosLargo'], [/\b(cantos? (anchos?|cortos?)|tapacantos? (anchos?|cortos?))\b/, 'cantosAncho'], [/\b(cantos?|tapacantos?|edging|banding|enchape)\b/, 'cantos'],
  [/\b(espesor|grosor|thickness|esp)\b/, 'espesor'], [/\b(largo|length|alto|height|longitud)\b/, 'largo'], [/\b(ancho|width|profundidad)\b/, 'ancho'],
  [/\b(veta|grain|hebra|rotar|rota|rotate)\b/, 'veta'], [/\b(material|tablero|plancha|melamina|color)\b/, 'material'], [/\b(mueble|modulo|grupo|group)\b/, 'mueble'],
  [/\b(pieza|nombre|name|descripcion|detalle|etiqueta|label|referencia|parte)\b/, 'pieza'], [/\b(notas?|observacion|observaciones|comentarios?|notes?|mecanizado)\b/, 'notas'],
];
export const guessField = (title: string): CutField | null => { const s = plain(title); return s ? GUESS.find(([re]) => re.test(s))?.[1] ?? null : null; };
