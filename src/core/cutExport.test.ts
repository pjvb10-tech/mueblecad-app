import test from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { encodeText, exportCuts, toBase64 } from './cutExport';
import { applyImport, guessImport, parseCsv, parseMeasure, planImport, readCutFile } from './cutImport';
import type { CutRow } from './cutRows';
import { cutRows } from './cutRows';
import { arrangeRows, baseTemplate, buildTables, cellText, copyTemplate, FACTORY_TEMPLATES, guessField, normalizeTemplate, type CutTemplate, type ProjectInfo } from './cutTemplates';
import { defaultProject } from './types';
import { addCabinet } from './furniture';
import { colIndex, colName, fillXlsx, readXlsx, sheetName, writeOds, writeXlsx } from './xlsx';

const info: ProjectInfo = { name: 'Cocina', kerf: 3, materials: [{ id: 'mel', name: 'Melamina Ñandú 18', thickness: 18, sheetW: 2440, sheetH: 1830, grain: true }, { id: 'mdf', name: 'MDF 3', thickness: 3, sheetW: 2440, sheetH: 1220, grain: false }] };
const row = (p: Partial<CutRow>): CutRow => ({ id: 'p1', qty: 1, group: 'Base', name: 'Lateral', material: 'mel', materialName: 'Melamina Ñandú 18', thickness: 18, finishedLength: 720.5, finishedWidth: 560, cutLength: 719.7, cutWidth: 559.6, grain: 'largo', edges: { l1: 0.4, l2: 0, a1: 0, a2: 0 }, notes: '', ...p });
const rows = [row({}), row({ id: 'p2', name: 'Lateral der' }), row({ id: 'p3', name: 'Puerta', finishedLength: 700, finishedWidth: 397, cutLength: 696, cutWidth: 393, edges: { l1: 2, l2: 2, a1: 2, a2: 0.4 }, notes: 'bisagras' }), row({ id: 'p4', name: 'Fondo', material: 'mdf', materialName: 'MDF 3', thickness: 3, finishedLength: 700, finishedWidth: 780, cutLength: 700, cutWidth: 780, grain: 'libre', edges: { l1: 0, l2: 0, a1: 0, a2: 0 } })];
const tpl = (p: Partial<CutTemplate>): CutTemplate => normalizeTemplate(baseTemplate({ id: 'x', name: 'Prueba', measure: 'terminada', columns: [{ field: 'cantidad', title: 'Cant' }, { field: 'largo', title: 'Largo' }, { field: 'ancho', title: 'Ancho' }, { field: 'pieza', title: 'Pieza' }], ...p }));
const run = (p: Partial<CutTemplate>, r = rows, v = {}) => exportCuts(r, tpl(p), info, v);
const txt = (d: Uint8Array, enc = 'utf-8') => new TextDecoder(enc, { ignoreBOM: true }).decode(d);
const col = (p: Partial<CutTemplate>, r = rows): string[] => buildTables(r, tpl({ sort: 'original', ...p }), info).tables[0].rows.map((x) => x.map((c) => cellText(c, ',')).join('|'));

test('CSV: junta iguales, coma decimal, BOM, CRLF y comillas', () => {
  const s = txt(run({ sort: 'original' }).files[0].data);
  assert.equal(s, '\ufeffCant;Largo;Ancho;Pieza\r\n2;720,5;560;Lateral, Lateral der\r\n1;700;397;Puerta\r\n1;700;780;Fondo\r\n');
  assert.match(txt(run({ delimiter: ',', sort: 'original' }).files[0].data), /2,"720,5",560,"Lateral, Lateral der"/);
  assert.ok(run({ delimiter: ',' }).warnings.some((w) => /igual al decimal/.test(w)));
  assert.match(txt(run({ quotes: 'siempre', eol: 'lf', header: false }).files[0].data), /"2";"720,5";"560";"Lateral, Lateral der"\n/);
  assert.match(txt(run({ delimiter: ',', decimalSep: '.', quotes: 'nunca' }).files[0].data), /2,720\.5,560,Lateral  Lateral der\r/);
});

test('unidades, decimales, medida de corte, una fila por pieza y aviso de redondeo', () => {
  assert.equal(col({ unit: 'cm', decimals: 2, trimZeros: false })[0], '2|72,05|56,00|Lateral, Lateral der');
  assert.equal(col({ measure: 'corte' })[0], '2|719,7|559,6|Lateral, Lateral der');
  assert.equal(col({ rows: 'pieza' }).length, 4);
  const w = run({ decimals: 0 }).warnings;
  assert.ok(w.some((x) => /pierden precisión/.test(x)));
  assert.ok(w.some((x) => /tapacanto/.test(x)) && w.some((x) => /notas/.test(x)) && w.some((x) => /varios materiales/i.test(x)));
});

test('cantos: cantidad, espesor, sí/no, X, códigos y combinados', () => {
  const columns = [{ field: 'cantosLargo', title: '' }, { field: 'cantosAncho', title: '' }, { field: 'l1', title: '' }, { field: 'cantos', title: '' }] as CutTemplate['columns'];
  const e = baseTemplate({ id: 'x', name: 'x' }).edges;
  const f = (edges: Partial<CutTemplate['edges']>) => col({ columns, edges: { ...e, ...edges } });
  assert.deepEqual(f({ mode: 'cantidad' }), ['1|0|1|1L', '2|2|1|2L 2A', '0|0|0|No']);
  assert.deepEqual(f({ mode: 'espesor', combined: 'cifras' }), ['0,4|0|0,4|1000', '2|2/0,4|2|1111', '0|0|0|0000']);
  assert.deepEqual(f({ mode: 'x', combined: 'lados', no: '' }), ['X|||L1'.replace('|||', '||X|'), 'XX|XX|X|L1+L2+A1+A2', '|||']);
  assert.deepEqual(f({ mode: 'si-no', combined: 'propio', combos: [{ l: 2, a: 2, code: '4C' }] }), ['Sí|No|Sí|1L 0A', 'Sí|Sí|Sí|4C', 'No|No|No|No']);
  assert.deepEqual(f({ mode: 'codigo', no: '-', codes: [{ thickness: 2, code: 'PVC2' }, { code: 'TC{espesor}{lado}' }] }).slice(0, 2), ['TC0,4L1|-|TC0,4L1|1L', 'PVC2|PVC2+TC0,4A2|PVC2|2L 2A']);
});

test('largo siguiendo la veta intercambia medidas y cantos', () => {
  const [r] = arrangeRows([row({ grain: 'ancho' })], { rows: 'iguales', sort: 'original', lengthAlongGrain: true });
  assert.deepEqual([r.finishedLength, r.finishedWidth, r.cutLength, r.grain, r.edges], [560, 720.5, 559.6, 'largo', { l1: 0, l2: 0, a1: 0.4, a2: 0 }]);
});

test('un archivo por material, filas previas, marcas y nombre de archivo', () => {
  const r = run({ split: 'material', before: [['Cliente', '{cliente}'], ['{material}', '{total}', '{sierra}']], fileName: '{proyecto}/{material}' }, rows, { cliente: 'Ana' });
  assert.deepEqual(r.files.map((f) => f.name), ['Cocina_MDF 3.csv', 'Cocina_Melamina Ñandú 18.csv']);
  assert.match(txt(r.files[1].data), /^\ufeffCliente;Ana\r\nMelamina Ñandú 18;3;3\r\nCant;/);
  assert.match(txt(run({ before: [['Cliente', '{cliente}']] }).files[0].data), /^\ufeffCliente;\r\n/, 'sin datos personales por omisión');
});

test('inyección de fórmulas: CSV con apóstrofo, XLSX como texto; los números negativos y «-» no se tocan', () => {
  const bad = [row({ name: '=HYPERLINK("http://x","y")', edges: { l1: 0, l2: 0, a1: 0, a2: 0 } }), row({ id: 'q', name: '-', finishedLength: 1 }), row({ id: 'z', name: '@SUM(A1)', finishedLength: 2 })];
  const s = txt(run({ sort: 'original' }, bad).files[0].data);
  assert.match(s, /"'=HYPERLINK\(""http/); assert.match(s, /;-\r\n/); assert.match(s, /;'@SUM/);
  const z = unzipSync(run({ format: 'xlsx' }, bad).files[0].data), sheet = strFromU8(z['xl/worksheets/sheet1.xml']);
  assert.doesNotMatch(sheet, /<f[ >]/); assert.match(sheet, /s="2" t="s"/);
  assert.match(txt(run({ before: [['Cliente', '{cliente}']] }, rows, { cliente: '=1+1' }).files[0].data), /Cliente;'=1\+1/);
});

test('Windows-1252: ñ, € y aviso de lo que no existe', () => {
  assert.deepEqual([...encodeText('ñ€×', 'windows-1252').data], [0xf1, 0x80, 0xd7]);
  const r = encodeText('Ł↻ő', 'windows-1252');
  assert.deepEqual([...r.data], [0x3f, 0x3f, 0x6f]); assert.equal(r.lost.length, 3);
  assert.equal(txt(run({ encoding: 'windows-1252', columns: [{ field: 'material', title: 'Matérial' }] }).files[0].data, 'windows-1252').split('\r\n')[0], 'Matérial');
});

test('XLSX: ida y vuelta con nombres de hoja válidos; ODS con mimetype primero y sin comprimir', () => {
  const r = run({ format: 'xlsx', split: 'hoja', columns: [{ field: 'largo', title: 'Largo' }, { field: 'material', title: 'A & <B>' }] });
  assert.equal(r.files.length, 1); assert.equal(r.files[0].name, 'Cocina-cortes.xlsx');
  const wb = readXlsx(r.files[0].data);
  assert.deepEqual(wb.sheets.map((s) => s.name), ['MDF 3', 'Melamina Ñandú 18']);
  assert.deepEqual(wb.sheets[1].rows, [['Largo', 'A & <B>'], [720.5, 'Melamina Ñandú 18'], [700, 'Melamina Ñandú 18']]);
  const used = new Set<string>();
  assert.equal(sheetName("'Muro: a/b*[c]?'", used), 'Muro a b c'); assert.equal(sheetName('MURO A B C', used), 'MURO A B C 2'); assert.equal(sheetName('x'.repeat(50), used).length, 31);
  const ods = writeOds([{ name: 'A', rows: [['=1+1', 3.5]] }]);
  assert.equal(strFromU8(ods.subarray(30, 38)), 'mimetype'); assert.equal(ods[8], 0);
  assert.match(strFromU8(unzipSync(ods)['content.xml']), /value-type="string"><text:p>=1\+1/);
  assert.equal(colName(27), 'AB'); assert.equal(colIndex('XFD'), 16383); assert.equal(colIndex('XFE'), -1);
});

// ---------------------------------------------------------------- plantilla de la tienda

/** Libro como el de una tienda: títulos en la fila 4, estilos, fórmula, combinadas, lista desplegable y una segunda hoja. */
function storeBook(prefix = ''): Uint8Array {
  const z = unzipSync(writeXlsx([{ name: 'Pedido', rows: [['x']] }, { name: 'Listas', rows: [['Melamina Ñandú 18'], ['MDF 3']] }]));
  const p = prefix;
  const xml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:E8"/><cols><col min="1" max="5" width="12" style="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>TIENDA</t></is></c></row><row r="4" spans="1:5"><c r="A4" t="inlineStr"><is><t>Cant.</t></is></c></row><row r="5" spans="1:5" ht="22" customHeight="1"><c r="A5" s="2"/><c r="B5" s="2"/><c r="C5" s="2"/><c r="E5" s="1"><f>A5*B5</f><v>0</v></c></row><row r="8"><c r="A8"><v>99</v></c></row></sheetData><mergeCells count="1"><mergeCell ref="C5:D5"/></mergeCells><dataValidations count="1"><dataValidation type="list" sqref="C5:C50"><formula1>Listas!$A$1:$A$2</formula1></dataValidation></dataValidations></worksheet>`;
  z['xl/worksheets/sheet1.xml'] = strToU8(p ? xml.replace(/<(\/?)([a-zA-Z])/g, `<$1${p}$2`).replace('xmlns=', `xmlns:${p.slice(0, -1)}=`) : xml);
  z['xl/vbaProject.bin'] = new Uint8Array([1, 2, 3]);
  return zipSync(z);
}

for (const prefix of ['', 'x:']) test(`rellenar el Excel de la tienda conserva lo demás (prefijo «${prefix}»)`, () => {
  const src = storeBook(prefix);
  const { data, warnings } = fillXlsx(src, { sheet: 'Pedido', startRow: 5, columns: ['A', 'B', 'C'], rows: [[2, 720.5, 'MDF 3'], [1, 700, 'Otro $& <raro>']], cells: [{ ref: 'B2', value: '=1+1' }] });
  const a = unzipSync(src), b = unzipSync(data);
  for (const k of Object.keys(a)) if (!/sheet1\.xml|sharedStrings|workbook\.xml$/.test(k)) assert.deepEqual(b[k], a[k], k);
  assert.deepEqual(Object.keys(b), Object.keys(a));
  const xml = strFromU8(b['xl/worksheets/sheet1.xml']), P = prefix;
  assert.ok(xml.includes(`<${P}c r="A5" s="2"><${P}v>2</${P}v></${P}c>`), 'conserva el estilo');
  assert.ok(xml.includes(`<${P}c r="A6" s="2">`), 'las filas nuevas heredan el estilo de la primera');
  assert.ok(xml.includes(`<${P}f>A5*B5</${P}f>`) && xml.includes('Listas!$A$1:$A$2') && xml.includes('mergeCell ref="C5:D5"'));
  assert.match(xml, /<(x:)?row ht="22" customHeight="1" r="6">/);
  assert.match(strFromU8(b['xl/workbook.xml']), /<\/sheets><calcPr fullCalcOnLoad="1"\/>/);
  const rowsOut = readXlsx(data).sheets[0].rows;
  assert.deepEqual(rowsOut[4].slice(0, 3), [2, 720.5, 'MDF 3']); assert.deepEqual(rowsOut[5], [1, 700, 'Otro $& <raro>']);
  assert.equal(rowsOut[1][1], '=1+1'); assert.equal(rowsOut[7][0], 99);
  assert.ok(warnings.some((w) => /lista desplegable.*Otro/.test(w)) && !warnings.some((w) => /«MDF 3»/.test(w)));
  assert.ok(warnings.some((w) => /recalculan/.test(w)));
});

test('rellenar: no pisa fórmulas ni combinadas, respeta el límite, limpia sobrantes y valida', () => {
  const src = storeBook(), base = { sheet: 'Pedido', startRow: 5, columns: ['E', 'D'], rows: [[1, 'a']] };
  const w = fillXlsx(src, base).warnings.join();
  assert.match(w, /fórmula: E5/); assert.match(w, /combinadas.*D5/);
  assert.throws(() => fillXlsx(src, { ...base, rows: [[1, 1], [1, 1]], lastRow: 5 }), /admite 1 filas/);
  assert.throws(() => fillXlsx(src, { ...base, sheet: 'No' }), /Pedido, Listas/);
  assert.throws(() => fillXlsx(src, { ...base, columns: ['A', 'a'] }), /misma columna/);
  const clean = fillXlsx(src, { sheet: 'Pedido', startRow: 5, columns: ['A'], rows: [[7]], lastRow: 20, clearRest: true });
  assert.deepEqual(readXlsx(clean.data).sheets[0].rows.map((r) => r[0] ?? null), ['TIENDA', null, null, 'Cant.', 7, null, null, null].slice(0, readXlsx(clean.data).sheets[0].rows.length));
  assert.throws(() => readXlsx(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])), /\.xls/); assert.throws(() => readXlsx(strToU8('hola')), /no es un \.xlsx/);
});

test('formato tienda de punta a punta, con celdas sueltas', () => {
  const t = tpl({ format: 'tienda', columns: [{ field: 'cantidad', title: '', col: 'A' }, { field: 'largo', title: '', col: 'B' }, { field: 'material', title: '', col: 'C' }, { field: 'notas', title: 'sin columna' }], store: { fileName: 'pedido.xlsx', data: toBase64(storeBook()), sheet: 'Pedido', startRow: 5, clearRest: false, cells: [{ ref: 'B1', value: '{cliente}' }, { ref: 'B2', value: '{total}' }] } });
  const r = exportCuts(rows, t, info, { cliente: 'Ana' });
  const out = readXlsx(r.files[0].data).sheets[0].rows;
  assert.equal(out[0][1], 'Ana'); assert.equal(out[1][1], 4); assert.deepEqual(out[4].slice(0, 3), [1, 700, 'MDF 3']); assert.deepEqual(out[5].slice(0, 3), [2, 720.5, 'Melamina Ñandú 18']);
  assert.throws(() => normalizeTemplate({ ...t, store: undefined }), /falta el Excel/);
});

// ---------------------------------------------------------------- fábrica, validación e importación

test('plantillas de fábrica: todas válidas y exportan; formatos documentados tal como en su manual', () => {
  for (const f of FACTORY_TEMPLATES) { assert.deepEqual(normalizeTemplate(f), JSON.parse(JSON.stringify(f)), f.id); assert.ok(exportCuts(rows, f, info).files.length); }
  const by = (id: string) => exportCuts(rows, FACTORY_TEMPLATES.find((x) => x.id === id)!, info).files;
  const op = by('fabrica-opticutter');
  assert.equal(op.length, 2);
  assert.equal(txt(op[1].data), 'N,Cocina\r\nM,Melamina Ñandú 18\r\nK,3\r\n@,Length,Width,Quantity,Grain direction\r\nS,2440,1830,,h\r\n@,Length,Width,Quantity,Grain direction,Label\r\nP,719.7,559.6,2,h,"Base - Lateral, Lateral der"\r\nP,696,393,1,h,Base - Puerta\r\n');
  assert.match(txt(by('fabrica-maxcut')[0].data), /^Sep=;\r\nType;Name;Length;Width;Quantity;Notes;Can Rotate \(0 = No \/ 1 = Yes \/ 2 = Same As Material\);Material;Edging Length 1;/);
  assert.match(txt(by('fabrica-ptx')[0].data), /^HEADER,1,,0,0,1\r\nJOBS,1,Cocina,,,,,1\r\nPARTS_REQ,1,1,Base - Fondo,1,700\.00,780\.00,1,0,0,0,0\r\n[\s\S]*MATERIALS,1,1,mdf,MDF 3,3\.00\r\n/);
  assert.match(txt(by('fabrica-cutlistoptimizer')[0].data), /^Length,Width,Qty,Material,Label,Enabled\r\n/);
});

test('TXT alineado, TSV, HTML escapado, JSON y PDF de varias páginas', () => {
  assert.match(txt(run({ format: 'txt', delimiter: 'fijo', encoding: 'utf8', sort: 'original' }).files[0].data), /^Cant  Largo  Ancho  Pieza\r\n   2  720,5    560  Lateral/);
  assert.match(txt(run({ format: 'tsv', encoding: 'utf8' }).files[0].data), /^Cant\tLargo\tAncho\tPieza/);
  assert.match(txt(run({ format: 'html' }, [row({ name: '<script>x</script>' })]).files[0].data), /&lt;script&gt;/);
  const j = JSON.parse(txt(run({ format: 'json', sort: 'original' }).files[0].data));
  assert.deepEqual(j[0].filas[0], [2, 720.5, 560, 'Lateral, Lateral der']);
  const pdf = Buffer.from(run({ format: 'pdf', rows: 'pieza' }, [row({ qty: 200, name: 'Pieza (con) \\ paréntesis' })]).files[0].data).toString('latin1');
  const pages = pdf.match(/\/Type \/Page /g)!.length;
  assert.ok(pages > 1); assert.match(pdf, new RegExp(`/Count ${pages} `));
  for (const m of pdf.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) assert.equal(pdf.substr(m.index + m[0].length + Number(m[1]), 10), '\nendstream');
  const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]); assert.equal(pdf.substr(xref, 4), 'xref');
  [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n/gm)].forEach((m, i) => assert.ok(pdf.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)));
});

test('normalizeTemplate: rechaza lo que no es plantilla, limpia lo raro y copia con id nuevo', () => {
  assert.throws(() => normalizeTemplate({ hola: 1 })); assert.throws(() => normalizeTemplate({ name: 'x', columns: [{ field: 'inventado' }] })); assert.throws(() => normalizeTemplate({ version: 9, name: 'x', columns: [{ field: 'largo' }] }), /más nueva/);
  const t = normalizeTemplate({ id: '../../x', name: 'x', format: 'exe', decimals: 99, delimiter: '"\n', columns: [{ field: 'largo', title: 5 }, { field: 'constructor' }] });
  assert.match(t.id, /^p-/); assert.equal(t.format, 'csv'); assert.equal(t.decimals, 4); assert.equal(t.delimiter, ';'); assert.equal(t.columns.length, 1);
  const c = copyTemplate(t, 'y'); assert.notEqual(c.id, t.id); assert.equal(c.name, 'y');
});

test('adivinar columnas por título', () => {
  const g = Object.fromEntries(['Cant.', 'LARGO (mm)', 'Ancho', 'Espesor', 'L1', 'Canto Ancho 2', 'Tapacanto', 'Veta', 'Descripción', 'Edging Length 1', 'zzz'].map((x) => [x, guessField(x)]));
  assert.deepEqual(g, { 'Cant.': 'cantidad', 'LARGO (mm)': 'largo', Ancho: 'ancho', Espesor: 'espesor', L1: 'l1', 'Canto Ancho 2': 'a2', Tapacanto: 'cantos', Veta: 'veta', 'Descripción': 'pieza', 'Edging Length 1': 'l1', zzz: null });
});

test('importar: CSV con comas decimales, miles, cantos y materiales; sin tocar lo existente', () => {
  assert.deepEqual(['1.200,5', '1,200.5', '1.200', '0.450', '12,5', '2000 mm', 'abc'].map((s) => parseMeasure(s)), [1200.5, 1200.5, 1200, 0.45, 12.5, 2000, NaN]);
  assert.deepEqual(parseCsv('sep=,\r\na,"b ""x"", c"\n1,2'), [['a', 'b "x", c'], ['1', '2']]);
  const bytes = Uint8Array.from('Pedido\nCantidad;Largo;Ancho;Material;Pieza;L1;L2;A1;A2\n2;1.800;400,5;melamina 18 MM;Repisa;X;;0;no\n1;300;700;Roble;Frente ñ;1;1;;\n0;1;1;;;;;;\n', (c) => c.charCodeAt(0));
  const [table] = readCutFile(bytes, 'lista.csv'), g = guessImport(table.rows), p = defaultProject();
  p.parts.push({ id: 'p7', name: 'x', size: [10, 10, 10], position: [0, 0, 0], material: 'mel18', group: 'Importado' });
  assert.equal(g.headerRow, 2);
  const plan = planImport(p, table.rows, { ...g, unit: 'mm', material: 'mel18', createMaterials: true, group: 'Importado' });
  assert.equal(p.parts.length, 1);
  assert.deepEqual(plan.parts.map((x) => [x.id, x.name, x.size, x.material, x.group, x.edges]), [
    ['p8', 'Repisa', [1800, 18, 400.5], 'mel18', 'Importado (importado)', { largo: 1, ancho: 0 }], ['p9', 'Repisa', [1800, 18, 400.5], 'mel18', 'Importado (importado)', { largo: 1, ancho: 0 }],
    ['p10', 'Frente ñ', [300, 18, 700], 'roble', 'Importado (importado)', { largo: 0, ancho: 2 }]]);
  assert.deepEqual(plan.materials.map((m) => [m.id, m.name, m.thickness]), [['roble', 'Roble', 18]]);
  assert.equal(plan.skipped, 1);
  applyImport(p, plan);
  const r = cutRows(p).find((x) => x.id === 'p8')!;
  assert.deepEqual([r.finishedLength, r.finishedWidth, r.thickness], [1800, 400.5, 18]);
});

test('lo exportado se vuelve a importar igual (mueble generado)', () => {
  const p = defaultProject();
  addCabinet(p, { name: 'Base 1', width: 800, height: 760, depth: 560, shelves: 1 });
  const src = cutRows(p), f = exportCuts(src, FACTORY_TEMPLATES.find((x) => x.id === 'fabrica-cantos')!, p).files[0];
  const [t] = readCutFile(f.data, f.name), q = defaultProject();
  applyImport(q, planImport(q, t.rows, { ...guessImport(t.rows), unit: 'mm', material: 'mdf3', createMaterials: false, group: '' }));
  const key = (l: CutRow[]) => l.map((r) => [r.material, r.finishedLength, r.finishedWidth, r.thickness, r.edges].map((x) => JSON.stringify(x)).join()).sort();
  assert.deepEqual(key(cutRows(q)), key(src));
});
