import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';

/**
 * Libros .xlsx sin DOM (navegador y Node): crear uno sencillo, leer celdas y RELLENAR uno existente tocando solo las celdas indicadas
 * (el resto del paquete se copia byte a byte). Lo que no se conserva está en docs/exportar-cortes.md.
 */
export type CellValue = string | number | null;
export interface SheetData { name: string; rows: CellValue[][]; /** Índice (desde 0) de la fila de títulos, que va en negrita. */ headerRow?: number }

const MAX_FILE = 25 * 1024 * 1024, MAX_UNZIPPED = 250 * 1024 * 1024;
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const xmlEsc = (s: string): string => s
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')
  .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const xmlUnesc = (s: string): string => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''; }
  return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()] ?? m;
});
const attr = (attrs: string, name: string): string | undefined => { const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs); return m ? xmlUnesc(m[1] ?? m[2]) : undefined; };
const withAttr = (attrs: string, name: string, value: string): string => `${withoutAttr(attrs, name)} ${name}="${xmlEsc(value)}"`;
const withoutAttr = (attrs: string, name: string): string => attrs.replace(new RegExp(`\\s+${name}\\s*=\\s*("[^"]*"|'[^']*')`), '');

/** 0 → "A", 27 → "AB". */
export function colName(i: number): string { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; }
/** "A" → 0; -1 si no es una columna de Excel (A..XFD). */
export function colIndex(name: string): number {
  if (!/^[A-Za-z]{1,3}$/.test(name)) return -1;
  let n = 0;
  for (const c of name.toUpperCase()) n = n * 26 + c.charCodeAt(0) - 64;
  return n <= 16384 ? n - 1 : -1;
}
export function parseRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref);
  if (!m) return null;
  const col = colIndex(m[1]), row = Number(m[2]);
  return col >= 0 && row >= 1 && row <= 1048576 ? { row, col } : null;
}
interface Range { r0: number; r1: number; c0: number; c1: number }
function parseRange(s: string): Range | null {
  const [a, b] = s.split(':'), p = parseRef(a), q = b ? parseRef(b) : p;
  return p && q ? { r0: Math.min(p.row, q.row), r1: Math.max(p.row, q.row), c0: Math.min(p.col, q.col), c1: Math.max(p.col, q.col) } : null;
}
const inRange = (g: Range, row: number, col: number): boolean => row >= g.r0 && row <= g.r1 && col >= g.c0 && col <= g.c1;

/** Nombre de hoja válido en Excel (31 caracteres, sin []:*?/\) y distinto de los ya usados. */
export function sheetName(raw: string, used: Set<string>): string {
  const base = raw.replace(/[[\]:*?/\\\u0000-\u001f]/g, ' ').replace(/^'+|'+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 31).trim() || 'Cortes';
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base.slice(0, 31 - String(i).length - 1)} ${i}`;
  used.add(name.toLowerCase());
  return name;
}

// ---------------------------------------------------------------- crear

/** ¿Un programa de planillas podría tomar este texto por una fórmula? */
export const looksLikeFormula = (s: string): boolean => /^[\s\u0000-\u001f]*[=+\-@]./.test(s) || /^[\t\r\n]/.test(s);

export function writeXlsx(sheets: SheetData[]): Uint8Array {
  const strings = new Map<string, number>();
  let uses = 0;
  const sst = (s: string): number => { uses++; let i = strings.get(s); if (i === undefined) { i = strings.size; strings.set(s, i); } return i; };
  const used = new Set<string>();
  const list = (sheets.length ? sheets : [{ name: 'Cortes', rows: [] }]).map((s) => ({ ...s, name: sheetName(s.name, used) }));
  const files: Zippable = {};
  const put = (path: string, xml: string): void => { files[path] = strToU8(XML + xml); };
  const bodies = list.map((s) => {
    const widths: number[] = [];
    const rows = s.rows.map((cells, r) => {
      const title = r === s.headerRow;
      const xml = cells.map((v, c) => {
        if (v === null || v === '') return '';
        const ref = `${colName(c)}${r + 1}`;
        if (r >= (s.headerRow ?? 0)) widths[c] = Math.max(widths[c] ?? 0, String(v).length);
        if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${title ? ' s="1"' : ''}><v>${v}</v></c>`;
        // texto siempre como cadena compartida (nunca <f>); si parece fórmula, además con quotePrefix para que siga siendo texto al editarla
        const text = String(v);
        const style = title ? 1 : looksLikeFormula(text) ? 2 : 0;
        return `<c r="${ref}"${style ? ` s="${style}"` : ''} t="s"><v>${sst(text)}</v></c>`;
      }).join('');
      return xml ? `<row r="${r + 1}">${xml}</row>` : '';
    }).join('');
    const freeze = s.headerRow === undefined ? '' : `<pane ySplit="${s.headerRow + 1}" topLeftCell="A${s.headerRow + 2}" activePane="bottomLeft" state="frozen"/>`;
    const cols = widths.length ? `<cols>${Array.from(widths, (w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, Math.max(8, (w ?? 0) + 2))}" customWidth="1"/>`).join('')}</cols>` : '';
    return `<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0">${freeze}</sheetView></sheetViews>${cols}<sheetData>${rows}</sheetData></worksheet>`;
  });
  put('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`);
  put('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${NS_R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  put('xl/workbook.xml', `<workbook xmlns="${NS}" xmlns:r="${NS_R}"><sheets>${list.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  put('xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${list.length + 1}" Type="${NS_R}/styles" Target="styles.xml"/><Relationship Id="rId${list.length + 2}" Type="${NS_R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
  put('xl/styles.xml', `<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE5E7EB"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  bodies.forEach((b, i) => put(`xl/worksheets/sheet${i + 1}.xml`, b));
  put('xl/sharedStrings.xml', `<sst xmlns="${NS}" count="${uses}" uniqueCount="${strings.size}">${[...strings.keys()].map((s) => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`).join('')}</sst>`);
  return zipSync(files, { level: 6 });
}

/** Hoja OpenDocument (.ods) sencilla: solo valores. */
export function writeOds(sheets: SheetData[]): Uint8Array {
  const used = new Set<string>();
  const tables = (sheets.length ? sheets : [{ name: 'Cortes', rows: [] }]).map((s) => {
    const width = Math.max(1, ...s.rows.map((r) => r.length));
    const rows = s.rows.map((cells, r) => `<table:table-row>${(cells.length ? cells : [null]).map((v) => {
      if (v === null || v === '') return '<table:table-cell/>';
      const st = r === s.headerRow ? ' table:style-name="titulo"' : '';
      return typeof v === 'number' ? `<table:table-cell${st} office:value-type="float" office:value="${v}"><text:p>${v}</text:p></table:table-cell>` : `<table:table-cell${st} office:value-type="string"><text:p>${xmlEsc(v)}</text:p></table:table-cell>`;
    }).join('')}</table:table-row>`).join('') || '<table:table-row><table:table-cell/></table:table-row>';
    return `<table:table table:name="${xmlEsc(sheetName(s.name, used))}"><table:table-column table:number-columns-repeated="${width}"/>${rows}</table:table>`;
  }).join('');
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const type = 'application/vnd.oasis.opendocument.spreadsheet';
  return zipSync({
    mimetype: [strToU8(type), { level: 0 }], // primero y sin comprimir, como pide OpenDocument
    'META-INF/manifest.xml': strToU8(`${XML}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="${type}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`),
    'content.xml': strToU8(`${XML}<office:document-content ${ns} office:version="1.2"><office:automatic-styles><style:style style:name="titulo" style:family="table-cell"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`),
  }, { level: 6 });
}

// ---------------------------------------------------------------- leer

type Files = Record<string, Uint8Array>;
interface SheetRef { name: string; path: string; hidden: boolean }
interface CellXml { attrs: string; inner: string; selfClosing: boolean }

function openZip(bytes: Uint8Array): Files {
  if (bytes.length > MAX_FILE) throw new Error('El archivo supera los 25 MB.');
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('Es un Excel antiguo (.xls) o está protegido con contraseña: ábrelo en Excel y guárdalo como «Libro de Excel (.xlsx)» sin contraseña.');
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('El archivo no es un .xlsx válido.');
  let total = 0;
  try {
    return unzipSync(bytes, { filter: (f) => { total += f.originalSize; if (total > MAX_UNZIPPED) throw new Error('demasiado grande al descomprimir'); return true; } });
  } catch (e) { throw new Error(`No pude abrir el .xlsx (${(e as Error).message}).`); }
}
const text = (files: Files, path: string): string => (files[path] ? strFromU8(files[path]).replace(/^\ufeff/, '') : '');
/** Prefijo de espacio de nombres de la raíz ("x:" en los libros del SDK de Microsoft, normalmente vacío). */
const prefixOf = (xml: string, root: string): string => new RegExp(`<([A-Za-z_][\\w.-]*:)?${root}[\\s>/]`).exec(xml)?.[1] ?? '';
function resolvePath(base: string, target: string): string {
  const parts = target.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const p of target.replace(/^\//, '').split('/')) { if (p === '..') parts.pop(); else if (p !== '.') parts.push(p); }
  return parts.join('/');
}
function relations(files: Files, path: string): { id: string; type: string; target: string }[] {
  const i = path.lastIndexOf('/');
  const xml = text(files, `${path.slice(0, i + 1)}_rels/${path.slice(i + 1)}.rels`);
  return [...xml.matchAll(/<(?:[\w.-]+:)?Relationship\s([^>]*?)\/?>/g)].filter((m) => attr(m[1], 'TargetMode') !== 'External')
    .map((m) => ({ id: attr(m[1], 'Id') ?? '', type: (attr(m[1], 'Type') ?? '').split('/').pop()!, target: resolvePath(path, attr(m[1], 'Target') ?? '') }));
}
function workbook(files: Files): { path: string; sheets: SheetRef[] } {
  const path = relations(files, '').find((r) => r.type === 'officeDocument')?.target ?? 'xl/workbook.xml';
  const xml = text(files, path);
  if (!xml) throw new Error('El archivo no contiene un libro de Excel.');
  const rels = relations(files, path);
  const sheets: SheetRef[] = [];
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?sheet\s([^>]*?)\/?>/g)) {
    const id = /(?:^|\s)[\w.-]+:id\s*=\s*["']([^"']*)["']/.exec(m[1])?.[1];
    const rel = rels.find((r) => r.id === id);
    if (rel?.type === 'worksheet' && files[rel.target]) sheets.push({ name: attr(m[1], 'name') ?? '', path: rel.target, hidden: (attr(m[1], 'state') ?? 'visible') !== 'visible' });
  }
  if (!sheets.length) throw new Error('El libro no tiene hojas de cálculo.');
  return { path, sheets };
}
function sharedStrings(files: Files, wb: string): { path?: string; list: string[] } {
  const path = relations(files, wb).find((r) => r.type === 'sharedStrings')?.target;
  const xml = path ? text(files, path) : '';
  const p = prefixOf(xml, 'sst');
  return { path: xml ? path : undefined, list: [...xml.matchAll(new RegExp(`<${p}si(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</${p}si>)`, 'g'))].map((m) => richText(m[1] ?? '', p)) };
}
const richText = (xml: string, p: string): string => [...xml.replace(new RegExp(`<${p}rPh[\\s\\S]*?</${p}rPh>`, 'g'), '').matchAll(new RegExp(`<${p}t(?:\\s[^>]*)?>([\\s\\S]*?)</${p}t>`, 'g'))]
  .map((m) => xmlUnesc(m[1]).replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)))).join('');

/** Recorre las filas y celdas de una hoja; las que no traen `r` (es opcional) toman la posición siguiente. */
function rowsOf(data: string, p: string): { row: number; attrs: string; inner: string; start: number; end: number }[] {
  const out: { row: number; attrs: string; inner: string; start: number; end: number }[] = [];
  let next = 1;
  for (const m of data.matchAll(new RegExp(`<${p}row(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${p}row>)`, 'g'))) {
    const row = Number(attr(m[1] ?? '', 'r')) || next;
    next = row + 1;
    out.push({ row, attrs: m[1] ?? '', inner: m[2] ?? '', start: m.index, end: m.index + m[0].length });
  }
  return out;
}
function cellsOf(inner: string, p: string): Map<number, CellXml> {
  const out = new Map<number, CellXml>();
  let next = 0;
  for (const m of inner.matchAll(new RegExp(`<${p}c(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${p}c>)`, 'g'))) {
    const col = parseRef(attr(m[1] ?? '', 'r') ?? '')?.col ?? next;
    next = col + 1;
    out.set(col, { attrs: m[1] ?? '', inner: m[2] ?? '', selfClosing: m[2] === undefined });
  }
  return out;
}
const hasFormula = (c: CellXml | undefined, p: string): boolean => !!c && new RegExp(`<${p}f[\\s>/]`).test(c.inner);
function cellValue(c: CellXml, p: string, sst: string[]): CellValue {
  const t = attr(c.attrs, 't') ?? 'n';
  if (t === 'inlineStr') return richText(c.inner, p) || null;
  const v = new RegExp(`<${p}v(?:\\s[^>]*)?>([\\s\\S]*?)</${p}v>`).exec(c.inner)?.[1];
  if (v === undefined) return null;
  if (t === 's') return sst[Number(v)] ?? '';
  if (t === 'b') return v === '1' ? 'VERDADERO' : 'FALSO';
  if (t === 'n') { const n = Number(v); return Number.isFinite(n) ? n : v; }
  return xmlUnesc(v);
}
function sheetData(xml: string, p: string): { start: number; end: number; inner: string } {
  const m = new RegExp(`<${p}sheetData(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</${p}sheetData>)`).exec(xml);
  if (!m) throw new Error('La hoja no tiene datos legibles.');
  return { start: m.index, end: m.index + m[0].length, inner: m[1] ?? '' };
}
function matrix(xml: string, sst: string[], maxRows = 20000): CellValue[][] {
  const p = prefixOf(xml, 'worksheet'), rows: CellValue[][] = [];
  for (const r of rowsOf(sheetData(xml, p).inner, p)) {
    if (r.row > maxRows) break;
    const line: CellValue[] = [];
    for (const [col, c] of cellsOf(r.inner, p)) if (col < 256) line[col] = cellValue(c, p, sst);
    rows[r.row - 1] = Array.from(line, (v) => v ?? null);
  }
  return Array.from(rows, (r) => r ?? []);
}

export interface WorkbookInfo { sheets: { name: string; hidden: boolean; rows: CellValue[][] }[] }
/** Hojas del libro con sus valores (de las fórmulas, el último resultado guardado). Las fechas llegan como número de serie de Excel. */
export function readXlsx(bytes: Uint8Array, maxRows?: number): WorkbookInfo {
  const files = openZip(bytes), wb = workbook(files), sst = sharedStrings(files, wb.path).list;
  return { sheets: wb.sheets.map((s) => ({ name: s.name, hidden: s.hidden, rows: matrix(text(files, s.path), sst, maxRows) })) };
}

// ---------------------------------------------------------------- rellenar

export interface FillOptions {
  sheet: string;
  /** Primera fila de datos (desde 1) y columnas (letras) que recibe cada valor de `rows`, en el mismo orden. */
  startRow: number;
  columns: string[];
  rows: CellValue[][];
  /** Última fila utilizable: si no caben los datos se lanza un error en vez de pisar lo que haya debajo. */
  lastRow?: number;
  /** Vacía, en las columnas asignadas, los datos que sobren debajo (ejemplos de la tienda): hasta `lastRow` o hasta la primera fila vacía. */
  clearRest?: boolean;
  /** Celdas sueltas, p. ej. B3 = nombre del cliente. */
  cells?: { ref: string; value: CellValue }[];
}

/** Valores admitidos por las listas desplegables de la hoja (las que apuntan a nombres definidos o fórmulas se omiten). */
function listValidations(files: Files, xml: string, sheets: SheetRef[], own: SheetRef, sst: string[]): { ranges: Range[]; values: Set<string> }[] {
  const out: { ranges: Range[]; values: Set<string> }[] = [];
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?dataValidation\s([^>]*?)>([\s\S]*?)<\/(?:[\w.-]+:)?dataValidation>/g)) {
    if (attr(m[1], 'type') !== 'list') continue;
    const sq = attr(m[1], 'sqref') ?? /<[\w.-]+:sqref>([^<]*)</.exec(m[2])?.[1] ?? '';
    const raw = /<(?:[\w.-]+:)?formula1>([\s\S]*?)<\/(?:[\w.-]+:)?formula1>/.exec(m[2])?.[1] ?? '';
    const f = xmlUnesc(raw.replace(/<[^>]*>/g, '')).trim().replace(/^=/, '');
    let values: string[] | null = null;
    if (/^".*"$/s.test(f)) values = f.slice(1, -1).split(',');
    else {
      const r = /^(?:(?:'((?:[^']|'')+)'|([^'!:]+))!)?(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)$/i.exec(f);
      const src = r && (r[1] || r[2] ? sheets.find((s) => s.name === (r[1]?.replace(/''/g, "'") ?? r[2])) : own), g = r && parseRange(r[3]);
      if (src && g) values = matrix(text(files, src.path), sst).slice(g.r0 - 1, g.r1).flatMap((row) => row.slice(g.c0, g.c1 + 1)).filter((v) => v !== null).map(String);
    }
    const ranges = sq.split(/\s+/).map(parseRange).filter((g): g is Range => !!g);
    if (values && ranges.length) out.push({ ranges, values: new Set(values.map((v) => v.trim().toLowerCase())) });
  }
  return out;
}

/** Devuelve el mismo libro con las celdas escritas. Nunca pisa fórmulas: esas celdas se dejan como están y se avisa. */
export function fillXlsx(bytes: Uint8Array, o: FillOptions): { data: Uint8Array; warnings: string[] } {
  const files = openZip(bytes), wb = workbook(files), warnings: string[] = [];
  const sheet = wb.sheets.find((s) => s.name === o.sheet);
  if (!sheet) throw new Error(`El archivo de la tienda no tiene la hoja «${o.sheet}». Hojas: ${wb.sheets.map((s) => s.name).join(', ')}.`);
  if (!Number.isInteger(o.startRow) || o.startRow < 1) throw new Error('La fila inicial debe ser 1 o más.');
  const cols = o.columns.map((c) => { const i = colIndex(c); if (i < 0) throw new Error(`«${c}» no es una columna de Excel.`); return i; });
  if (new Set(cols).size !== cols.length) throw new Error('Hay dos datos asignados a la misma columna.');
  const end = o.startRow + o.rows.length - 1;
  if (o.lastRow && end > o.lastRow) throw new Error(`La plantilla admite ${Math.max(0, o.lastRow - o.startRow + 1)} filas (de la ${o.startRow} a la ${o.lastRow}) y hay ${o.rows.length}. Separa por material o por mueble.`);

  let xml = text(files, sheet.path);
  const p = prefixOf(xml, 'worksheet'), sst = sharedStrings(files, wb.path);
  const data = sheetData(xml, p), rows = rowsOf(data.inner, p), byRow = new Map(rows.map((r) => [r.row, { ...r, cells: null as Map<number, CellXml> | null }]));
  const cellsAt = (row: number): Map<number, CellXml> | undefined => { const r = byRow.get(row); return r ? (r.cells ??= cellsOf(r.inner, p)) : undefined; };

  // escrituras: datos, celdas sueltas y limpieza de lo que sobra
  const writes = new Map<number, Map<number, CellValue>>();
  const write = (row: number, col: number, v: CellValue): void => { let m = writes.get(row); if (!m) writes.set(row, (m = new Map())); m.set(col, v); };
  o.rows.forEach((line, i) => cols.forEach((c, k) => write(o.startRow + i, c, line[k] ?? null)));
  for (const c of o.cells ?? []) { const ref = parseRef(c.ref); if (!ref) throw new Error(`«${c.ref}» no es una celda.`); if (writes.get(ref.row)?.has(ref.col)) throw new Error(`La celda ${c.ref} cae dentro de las filas de piezas.`); write(ref.row, ref.col, c.value); }
  const filled = (row: number): boolean => cols.some((c) => { const x = cellsAt(row)?.get(c); return !!x && !hasFormula(x, p) && cellValue(x, p, sst.list) !== null; });
  if (o.clearRest) for (let r = end + 1; o.lastRow ? r <= o.lastRow : filled(r); r++) { if (filled(r)) cols.forEach((c) => write(r, c, null)); }
  else if (filled(end + 1)) warnings.push(`Debajo de tus piezas (fila ${end + 1}) la plantilla ya trae datos; revisa si son ejemplos y marca «Limpiar lo que sobre».`);

  const merges = [...xml.matchAll(new RegExp(`<${p}mergeCell\\s([^>]*?)/?>`, 'g'))].map((m) => parseRange(attr(m[1], 'ref') ?? '')).filter((g): g is Range => !!g);
  const lists = listValidations(files, xml, wb.sheets, sheet, sst.list);
  const formulas: string[] = [], hiddenByMerge: string[] = [], invalid = new Map<string, string>();

  // estilo para celdas nuevas: el de la primera fila de datos, el de la fila o el de la columna
  const colStyles = [...xml.matchAll(new RegExp(`<${p}col\\s([^>]*?)/?>`, 'g'))].map((m) => ({ min: Number(attr(m[1], 'min')) - 1, max: Number(attr(m[1], 'max')) - 1, s: attr(m[1], 'style') }));
  const first = new Map([...(cellsAt(o.startRow) ?? [])].map(([c, x]) => [c, attr(x.attrs, 's')]));
  const firstAttrs = byRow.get(o.startRow)?.attrs ?? '';

  // textos: a la tabla compartida si existe y se puede ampliar; si no, dentro de la celda
  const canShare = !!sst.path && /<\/(?:[\w.-]+:)?sst>\s*$/.test(text(files, sst.path));
  const added: string[] = [], index = new Map(sst.list.map((s, i) => [s, i]));
  let uses = 0;
  const cellXml = (row: number, col: number, v: CellValue, old: CellXml | undefined): string => {
    const own = old && attr(old.attrs, 's');
    const style = own ?? (old ? undefined : (row >= o.startRow && row <= end ? first.get(col) : undefined) ?? attr(byRow.get(row)?.attrs ?? '', 's') ?? colStyles.find((c) => col >= c.min && col <= c.max)?.s);
    const head = `<${p}c r="${colName(col)}${row}"${style ? ` s="${style}"` : ''}`;
    if (v === null || v === '') return style ? `${head}/>` : '';
    if (typeof v === 'number') return `${head}><${p}v>${v}</${p}v></${p}c>`;
    if (!canShare) return `${head} t="inlineStr"><${p}is><${p}t xml:space="preserve">${xmlEsc(v)}</${p}t></${p}is></${p}c>`;
    let i = index.get(v);
    if (i === undefined) { i = sst.list.length + added.length; index.set(v, i); added.push(v); }
    uses++;
    return `${head} t="s"><${p}v>${i}</${p}v></${p}c>`;
  };
  const rebuilt = new Map<number, string>();
  let maxRow = 0, maxCol = 0;
  for (const [row, vals] of writes) {
    const cells = cellsAt(row) ?? new Map<number, CellXml>();
    const out = new Map<number, string>();
    for (const [col, c] of cells) out.set(col, c.selfClosing ? `<${p}c${withAttr(c.attrs, 'r', colName(col) + row)}/>` : `<${p}c${withAttr(c.attrs, 'r', colName(col) + row)}>${c.inner}</${p}c>`);
    for (const [col, v] of vals) {
      const ref = colName(col) + row, old = cells.get(col);
      if (hasFormula(old, p)) { if (v !== null) formulas.push(ref); continue; }
      if (v !== null && merges.some((g) => inRange(g, row, col) && !(row === g.r0 && col === g.c0))) { hiddenByMerge.push(ref); continue; }
      if (v !== null && v !== '') for (const l of lists) if (l.ranges.some((g) => inRange(g, row, col)) && !l.values.has(String(v).trim().toLowerCase())) invalid.set(`${colName(col)}|${v}`, `«${v}» (columna ${colName(col)})`);
      out.set(col, cellXml(row, col, v, old));
      if (v !== null) { maxRow = Math.max(maxRow, row); maxCol = Math.max(maxCol, col); }
    }
    const body = [...out].sort((a, b) => a[0] - b[0]).map(([, x]) => x).join('');
    const known = byRow.get(row);
    const attrs = withoutAttr(withAttr(known ? known.attrs : row > o.startRow && row <= end ? firstAttrs : '', 'r', String(row)), 'spans');
    if (body || known) rebuilt.set(row, `<${p}row${attrs}>${body}</${p}row>`);
  }
  const pieces: { row: number; xml: string }[] = rows.map((r) => ({ row: r.row, xml: rebuilt.get(r.row) ?? data.inner.slice(r.start, r.end) }));
  for (const [row, x] of rebuilt) if (!byRow.has(row)) pieces.push({ row, xml: x });
  pieces.sort((a, b) => a.row - b.row);
  xml = `${xml.slice(0, data.start)}<${p}sheetData>${pieces.map((x) => x.xml).join('')}</${p}sheetData>${xml.slice(data.end)}`;
  xml = xml.replace(new RegExp(`(<${p}dimension\\s[^>]*?ref=")([^"]*)(")`), (m, a, ref, z) => { const g = parseRange(ref); return g && maxRow ? `${a}${colName(g.c0)}${g.r0}:${colName(Math.max(g.c1, maxCol))}${Math.max(g.r1, maxRow)}${z}` : m; });
  files[sheet.path] = strToU8(xml);

  if (added.length || uses) {
    let s = text(files, sst.path!);
    const q = prefixOf(s, 'sst');
    s = s.replace(/<\/(?:[\w.-]+:)?sst>\s*$/, () => `${added.map((t) => `<${q}si><${q}t xml:space="preserve">${xmlEsc(t)}</${q}t></${q}si>`).join('')}</${q}sst>`);
    s = s.replace(new RegExp(`<${q}sst(\\s[^>]*)>`), (_, a: string) => `<${q}sst${withoutAttr(withoutAttr(a, 'count'), 'uniqueCount')}>`); // son opcionales; mejor sin ellos que desactualizados
    files[sst.path!] = strToU8(s);
  }
  // que Excel recalcule los totales al abrir: los resultados guardados de las fórmulas quedaron viejos
  if (wb.sheets.some((s) => /<(?:[\w.-]+:)?f[\s>/]/.test(text(files, s.path)))) {
    let w = text(files, wb.path);
    const q = prefixOf(w, 'workbook');
    if (new RegExp(`<${q}calcPr[\\s/>]`).test(w)) w = w.replace(new RegExp(`<${q}calcPr(\\s[^>]*?)?(/?)>`), (_, a = '', z) => `<${q}calcPr${withAttr(a, 'fullCalcOnLoad', '1')}${z}>`);
    else for (const tag of ['definedNames', 'externalReferences', 'functionGroups', 'sheets']) { const close = `</${q}${tag}>`; if (w.includes(close)) { w = w.replace(close, `${close}<${q}calcPr fullCalcOnLoad="1"/>`); break; } }
    files[wb.path] = strToU8(w);
    warnings.push('La plantilla tiene fórmulas: se recalculan al abrirla en Excel (hasta entonces muestran el resultado anterior).');
  }
  const some = (l: string[]): string => l.slice(0, 5).join(', ') + (l.length > 5 ? ` y ${l.length - 5} más` : '');
  if (formulas.length) warnings.push(`No se escribió en celdas con fórmula: ${some(formulas)}.`);
  if (hiddenByMerge.length) warnings.push(`No se escribió en celdas combinadas (usa la primera columna de la combinación): ${some(hiddenByMerge)}.`);
  if (invalid.size) warnings.push(`Valores que la lista desplegable de la tienda no admite: ${some([...invalid.values()])}.`);
  if (new RegExp(`<${p}sheetProtection\\s`).test(xml)) warnings.push('La hoja está protegida por la tienda: se rellenó y sigue protegida; comprueba que escribiste solo en las celdas previstas.');
  for (const r of relations(files, sheet.path)) {
    if (r.type !== 'table') continue;
    const g = parseRange(/\sref="([^"]*)"/.exec(text(files, r.target))?.[1] ?? '');
    if (g && end > g.r1 && o.startRow >= g.r0 && o.startRow <= g.r1 + 1 && cols.some((c) => c >= g.c0 && c <= g.c1)) warnings.push(`La tabla de Excel de la plantilla termina en la fila ${g.r1} y tus datos llegan a la ${end}: las filas de más quedan fuera de la tabla.`);
  }
  return { data: zipSync(files, { level: 6 }), warnings };
}
