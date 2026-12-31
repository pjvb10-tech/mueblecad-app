import { tablesToPdf } from './cutPdf';
import type { CutRow } from './cutRows';
import { buildTables, cellText, type Cell, type CutFilter, type CutTable, type CutTemplate, type CutVars, type ProjectInfo } from './cutTemplates';
import { cleanMm } from './units';
import { fillXlsx, looksLikeFormula, writeOds, writeXlsx, xmlEsc, type CellValue, type SheetData } from './xlsx';

/** Convierte las tablas de una plantilla en archivos (CSV, TXT, TSV, XLSX, ODS, HTML, PDF, JSON, PTX o el Excel de la tienda rellenado). */
export interface ExportFile { name: string; mime: string; data: Uint8Array }

const MIME: Record<string, string> = {
  csv: 'text/csv', txt: 'text/plain', tsv: 'text/tab-separated-values', html: 'text/html', json: 'application/json', pdf: 'application/pdf', ptx: 'text/plain',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12', ods: 'application/vnd.oasis.opendocument.spreadsheet',
};

const CP1252 = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';
/** Texto a bytes. En Windows-1252 los caracteres que no existen pasan a su letra base o a «?» y se devuelven en `lost`. */
export function encodeText(s: string, encoding: CutTemplate['encoding']): { data: Uint8Array; lost: string[] } {
  if (encoding !== 'windows-1252') return { data: new TextEncoder().encode((encoding === 'utf8-bom' ? '\ufeff' : '') + s), lost: [] };
  const out: number[] = [], lost = new Set<string>();
  const code = (ch: string): number => { const c = ch.codePointAt(0)!; if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) return c; const i = CP1252.indexOf(ch); return i < 0 ? -1 : 0x80 + i; };
  for (const ch of s.normalize('NFC')) {
    let c = code(ch);
    if (c < 0) { lost.add(ch); c = Math.max(code(ch.normalize('NFD')[0]), -1); }
    out.push(c < 0 ? 0x3f : c);
  }
  return { data: Uint8Array.from(out), lost: [...lost] };
}

function delimited(tb: CutTable, t: CutTemplate): string {
  const eol = t.eol === 'lf' ? '\n' : '\r\n', sep = t.format === 'tsv' ? '\t' : t.delimiter;
  const flat = (s: string): string => s.replace(/[\r\n\t]+/g, ' ');
  const guard = (s: string): string => (t.formulaGuard && looksLikeFormula(s) ? `'${s}` : s);
  // las filas previas y títulos los escribe el dueño de la plantilla: solo se protegen las marcas ya expandidas en `before`
  const texts = [...tb.before.map((l) => l.map(guard)), ...(t.header ? [tb.header] : []), ...tb.rows.map((r) => r.map((x) => ('s' in x ? guard(x.s) : cellText(x, t.decimalSep))))];
  if (t.format === 'txt' && sep === 'fijo') {
    const body = texts.slice(tb.before.length).map((l) => l.map(flat));
    const right = tb.rows[0]?.map((x) => 'n' in x) ?? [];
    const w = (body[0] ?? []).map((_, c) => Math.max(...body.map((l) => l[c].length)));
    return [...texts.slice(0, tb.before.length).map((l) => l.join(' ')), ...body.map((l) => l.map((x, c) => (right[c] ? x.padStart(w[c]) : x.padEnd(w[c]))).join('  ').trimEnd())].join(eol) + eol;
  }
  const quote = (s: string): string => {
    if (t.quotes === 'nunca') return flat(s).split(sep).join(' ').replace(/"/g, '');
    return t.quotes === 'siempre' || s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // "Sep=;" es una instrucción para Excel, no un dato
  return texts.map((l) => (l.length === 1 && /^sep=.$/i.test(l[0]) ? l[0] : l.map(quote).join(sep))).join(eol) + eol;
}

const plainCell = (x: Cell): CellValue => ('s' in x ? x.s || null : Number(x.n.toFixed(x.dec)));
const sheetOf = (tb: CutTable, t: CutTemplate): SheetData => ({ name: tb.title, rows: [...tb.before, ...(t.header ? [tb.header] : []), ...tb.rows.map((r) => r.map(plainCell))], headerRow: t.header ? tb.before.length : undefined });

function html(tables: CutTable[], t: CutTemplate, title: string): string {
  const body = tables.map((tb) => `<section><h1>${xmlEsc(tb.title)}</h1>${tb.before.length ? `<p>${tb.before.map((l) => xmlEsc(l.filter(Boolean).join(': '))).join('<br>')}</p>` : ''}
<table>${t.header ? `<thead><tr>${tb.header.map((h) => `<th>${xmlEsc(h)}</th>`).join('')}</tr></thead>` : ''}<tbody>
${tb.rows.map((r) => `<tr>${r.map((x) => `<td${'n' in x ? ' class="n"' : ''}>${xmlEsc(cellText(x, t.decimalSep))}</td>`).join('')}</tr>`).join('\n')}
</tbody></table></section>`).join('\n');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${xmlEsc(title)}</title><style>
body{font:13px system-ui,sans-serif;margin:24px;color:#111}h1{font-size:18px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px 7px;text-align:left}th{background:#eee}.n{text-align:right;font-variant-numeric:tabular-nums}
thead{display:table-header-group}tr{break-inside:avoid}section+section{break-before:page}@page{margin:12mm}@media print{body{margin:0}}
</style></head><body>
${body}
</body></html>
`;
}

/**
 * Pattern Exchange con lo mínimo que exige una importación de piezas (PARTS_REQ y MATERIALS), siguiendo el ejemplo público de la ayuda de
 * Cut Rite (enlaces en docs/exportar-cortes.md). Los campos que no conocemos van vacíos: según esa ayuda, vacío = no se asume ningún valor.
 */
function ptx(tb: CutTable, t: CutTemplate, info: ProjectInfo): string {
  const q = (s: string | number): string => { const x = String(s).replace(/[\r\n]+/g, ' '); return /[",]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  const dim = (v: number): string => v.toFixed(Math.max(1, t.decimals));
  const mats = [...new Set(tb.source.map((r) => r.material))];
  const lines: (string | number)[][] = [['HEADER', 1, '', 0, 0, 1], ['JOBS', 1, tb.fileName, '', '', '', '', 1]];
  tb.source.forEach((r, i) => {
    const code = tb.rows[i][0], L = t.measure === 'corte' ? r.cutLength : r.finishedLength, A = t.measure === 'corte' ? r.cutWidth : r.finishedWidth;
    lines.push(['PARTS_REQ', 1, i + 1, cellText(code, '.') || i + 1, mats.indexOf(r.material) + 1, dim(L), dim(A), r.qty, 0, 0, { libre: 0, largo: 1, ancho: 2 }[r.grain], 0]);
  });
  mats.forEach((id, i) => { const m = info.materials.find((x) => x.id === id), r = tb.source.find((x) => x.material === id)!; lines.push(['MATERIALS', 1, i + 1, id, m?.name ?? r.materialName, dim(m?.thickness ?? r.thickness)]); });
  return lines.map((l) => l.map(q).join(',')).join('\r\n') + '\r\n';
}

export const toBase64 = (d: Uint8Array): string => { let s = ''; for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000)); return btoa(s); };
export const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export interface ExportResult { files: ExportFile[]; tables: CutTable[]; warnings: string[] }

/** Exporta las filas de corte con una plantilla. `rows` son las de cutRows(project) sin filtrar. */
export function exportCuts(rows: CutRow[], t: CutTemplate, info: ProjectInfo, vars: CutVars = {}, filter: CutFilter = {}): ExportResult {
  const { tables, warnings } = buildTables(rows, t, info, vars, filter);
  if (!tables.some((x) => x.rows.length)) throw new Error('No hay piezas que exportar con este filtro.');
  const files: ExportFile[] = [];
  const add = (name: string, ext: string, data: Uint8Array): void => { files.push({ name: `${name}.${ext}`, mime: MIME[ext] ?? 'application/octet-stream', data }); };
  const addText = (name: string, ext: string, s: string, encoding = t.encoding): void => {
    const e = encodeText(s, encoding);
    if (e.lost.length) warnings.push(`Windows-1252 no tiene estos caracteres y se sustituyeron: ${e.lost.slice(0, 10).join(' ')}`);
    add(name, ext, e.data);
  };
  /** Un archivo por tabla, salvo que la plantilla pida una hoja por material dentro del mismo archivo. */
  const groups = t.split === 'hoja' && ['xlsx', 'ods', 'pdf', 'html', 'json'].includes(t.format) ? [tables] : tables.map((x) => [x]);
  const whole = groups.length === 1 && tables.length > 1 ? buildTables([], { ...t, split: 'uno', fileName: t.fileName.replace(/[-_ ]*\{material\}/g, '') }, info, vars).tables[0].fileName : '';

  if ((t.format === 'csv' || t.format === 'txt') && t.quotes === 'auto' && t.decimalSep === t.delimiter) warnings.push('El separador de columnas es igual al decimal: los números con decimales van entre comillas y algunos programas no los leen.');
  for (const g of groups) {
    const name = whole || g[0].fileName;
    switch (t.format) {
      case 'csv': case 'txt': case 'tsv': addText(name, t.format, delimited(g[0], t)); break;
      case 'xlsx': add(name, 'xlsx', writeXlsx(g.map((x) => sheetOf(x, t)))); break;
      case 'ods': add(name, 'ods', writeOds(g.map((x) => sheetOf(x, t)))); break;
      case 'html': addText(name, 'html', html(g, t, name), 'utf8'); break;
      case 'pdf': add(name, 'pdf', tablesToPdf(g.map((x) => ({ title: x.title, before: x.before, header: t.header ? x.header : null, rows: x.rows.map((r) => r.map((c) => cellText(c, t.decimalSep))), right: x.rows[0]?.map((c) => 'n' in c) ?? [] })), name)); break;
      case 'json': addText(name, 'json', `${JSON.stringify(g.map((x) => ({ titulo: x.title, unidad: t.unit, ...(x.before.length ? { cabecera: x.before } : {}), columnas: x.header, filas: x.rows.map((r) => r.map((c) => plainCell(c) ?? '')) })), null, 2)}\n`, 'utf8'); break;
      case 'ptx': addText(name, 'ptx', ptx(g[0], t, info)); break;
      case 'tienda': {
        const s = t.store;
        if (!s) throw new Error('La plantilla no tiene el Excel de la tienda.');
        const cols = t.columns.map((c, i) => ({ i, col: c.col })).filter((c): c is { i: number; col: string } => !!c.col);
        if (!cols.length) throw new Error('Indica en qué columna del Excel de la tienda va cada dato.');
        const values = buildCells(s.cells, rows, t, info, vars, filter, g[0]);
        const r = fillXlsx(fromBase64(s.data), { sheet: s.sheet, startRow: s.startRow, lastRow: s.lastRow, clearRest: s.clearRest, columns: cols.map((c) => c.col), rows: g[0].rows.map((row) => cols.map((c) => plainCell(row[c.i]))), cells: values });
        for (const w of r.warnings) if (!warnings.includes(w)) warnings.push(w);
        add(name, /\.xlsm$/i.test(s.fileName) ? 'xlsm' : 'xlsx', r.data);
        break;
      }
    }
  }
  return { files, tables, warnings };
}

/** Celdas sueltas de la plantilla de la tienda con sus marcas ({cliente}, {total}…) resueltas; las vacías no se escriben. */
function buildCells(cells: { ref: string; value: string }[], rows: CutRow[], t: CutTemplate, info: ProjectInfo, vars: CutVars, filter: CutFilter, tb: CutTable): { ref: string; value: CellValue }[] {
  if (!cells.length) return [];
  const only = buildTables(rows, { ...t, split: t.split, before: cells.map((c) => [c.value]) }, info, vars, filter).tables.find((x) => x.material === tb.material);
  return cells.map((c, i) => ({ ref: c.ref, value: only?.before[i]?.[0] ?? '' })).filter((c) => c.value !== '').map((c) => ({ ref: c.ref, value: /^-?\d+(\.\d+)?$/.test(c.value) && !/^0\d/.test(c.value) ? cleanMm(Number(c.value)) : c.value }));
}
