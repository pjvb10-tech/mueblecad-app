import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { addCabinet } from '../furniture';
import { createDrawing, addEntities, validateDrawing } from '../drawing';
import { drawingToDxf, dxfToDrawing } from '../dxfDrawing';
import { entityBounds } from '../geom2d';
import { objectsToParts } from '../meshImport';
import { cutList } from '../nesting';
import { boundsOf, partVolume } from '../solids';
import { defaultProject, type Entity, type Part, type Project } from '../types';
import { nodeAssets } from '../../../server/lectores';
import { addImported } from './apply';
import { convertBoxes, scanBoxes } from './boxes';
import { detectAny, sniffFormat } from './detect';
import { binaryDxfToText, decodeDxfBytes, isBinaryDxf } from './dxfBytes';
import { drawingToDwg } from './dwg';
import { EXPORT_3D, checkSize, export3d, readDrawing, readMesh } from './engine';
import { drawingToPlt, pltToDrawing } from './pltDrawing';
import { svgToDrawing } from './svgDrawing';
import { parseXml, walkXml } from './xml';

const u8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const near = (a: number, b: number, tol = 0.02): void => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);
const nearAll = (a: ArrayLike<number>, b: number[], tol?: number): void => b.forEach((v, i) => near(a[i], v, tol));

/** Proyecto con cajas, caja girada con hueco y muesca, tubo redondo, perfil, prisma y revolución. */
function sample(): Project {
  const p = defaultProject();
  p.name = 'Cocina ñandú';
  addCabinet(p, { name: 'Base 1', width: 800, height: 720, depth: 560, shelves: 1, backMaterial: 'mdf3' });
  const add = (o: Partial<Part>): void => { p.parts.push({ material: 'mel18', position: [0, 0, 0], group: 'Varios', ...o } as Part); };
  add({ id: 'a1', name: 'Tapa con hueco', size: [600, 18, 400], position: [1000, 0, 0], rotY: 30, shape: { holes: [{ x: 100, y: 100, w: 150, h: 120 }], notch: { w: 60, h: 50, corner: 2 } } });
  add({ id: 'a2', name: 'Barra "Ø25"', size: [800, 25, 25], position: [0, 900, 0], material: 'frente', form: 'cylinder', axis: 'x', wall: 2 });
  add({ id: 'a3', name: 'Prisma', size: [400, 1800, 20], position: [600, 0, 900], form: 'prism', profile: [[0, 0], [400, 0], [270, 1800], [0, 1800]] });
  add({ id: 'a4', name: 'Rueda', size: [120, 20, 120], position: [1200, 0, 900], form: 'revolve', profile: [[10, 0], [60, 0], [60, 20], [10, 20]] });
  return p;
}

// ---------------------------------------------------------------- detección

test('detecta por contenido aunque la extensión engañe y explica los formatos cerrados', () => {
  assert.equal(sniffFormat(u8('AC1027\0\0\0\0')), 'dwg');
  assert.equal(sniffFormat(u8('ISO-10303-21;\nHEADER;FILE_SCHEMA((\'IFC4\'));')), 'ifc');
  assert.equal(sniffFormat(u8("ISO-10303-21;\nHEADER;FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));")), 'step');
  assert.equal(detectAny(u8('  0\nSECTION\n  2\nENTITIES\n'), 'plano.dwg'), 'dxf');
  assert.equal(detectAny(u8('999\nhecho por X\n0\nSECTION\n'), 'x'), 'dxf');
  assert.equal(detectAny(u8('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'), 'a.txt'), 'svg');
  assert.equal(detectAny(u8('IN;SP1;PU0,0;PD100,0;'), 'a.plt'), 'plt');
  assert.throws(() => detectAny(u8('hola'), 'mesa.sldprt'), /SolidWorks.*STEP/);
  assert.throws(() => detectAny(u8('hola'), 'mesa.dwg'), /contenido no es DWG/);
  assert.throws(() => detectAny(u8('hola'), 'mesa.xyz'), /No se reconoce el formato/);
  assert.throws(() => detectAny(new Uint8Array(), 'a.dxf'), /vacío/);
  assert.throws(() => checkSize('step', 150 * 1024 * 1024), /máximo para STEP es 100 MB/);
});

test('XML: entidades, CDATA, comentarios y DOCTYPE sin resolver nada externo', () => {
  const x = parseXml('<!DOCTYPE a [<!ENTITY z SYSTEM "file:///c:/secreto">]><a:r b="1 &lt; 2"><!-- <no/> --><c><![CDATA[<x>]]></c><d>&z;&#241;</d></a:r>');
  assert.deepEqual([...walkXml(x)].map((n) => n.tag), ['r', 'c', 'd']);
  assert.equal(x.children[0].attrs.b, '1 < 2');
  assert.equal(x.children[0].children[0].text, '<x>');
  assert.equal(x.children[0].children[1].text, '&z;ñ');
});

// ---------------------------------------------------------------- DXF y DWG

/** DXF ASCII -> binario, para probar el lector sin archivos ajenos. `wide` = códigos de 2 bytes (R13+). */
function toBinary(dxf: string, wide: boolean): Uint8Array {
  const L = dxf.split(/\r?\n/), out: number[] = [...u8('AutoCAD Binary DXF\r\n'), 0x1a, 0];
  const push = (n: number, size: number, f: (d: DataView) => void): void => { const b = new ArrayBuffer(size); f(new DataView(b)); out.push(...new Uint8Array(b)); void n; };
  for (let i = 0; i + 1 < L.length; i += 2) {
    const c = Number(L[i]), v = L[i + 1];
    if (wide) out.push(c & 255, c >> 8); else if (c < 255) out.push(c); else out.push(255, c & 255, c >> 8);
    if ((c >= 10 && c < 60) || (c >= 210 && c < 240)) push(0, 8, (d) => d.setFloat64(0, Number(v), true));
    else if ((c >= 60 && c < 90) || (c >= 270 && c < 290) || (c >= 370 && c < 390)) push(0, 2, (d) => d.setInt16(0, Number(v), true));
    else if ((c >= 90 && c < 100) || (c >= 420 && c < 430)) push(0, 4, (d) => d.setInt32(0, Number(v), true));
    else if (c >= 290 && c < 300) out.push(Number(v));
    else out.push(...u8(v), 0);
  }
  return new Uint8Array(out);
}
const plano = () => addEntities(createDrawing('Mesa'), [
  { type: 'poly', pts: [{ p: [0, 0] }, { p: [1200, 0], bulge: 0.4 }, { p: [1200, 600] }, { p: [0, 600] }], closed: true },
  { type: 'circle', c: [600, 300], r: 17.5 }, { type: 'text', p: [20, 20], h: 25, s: 'Tapa' }, { type: 'line', a: [0, 0], b: [1200, 600] },
  { type: 'hatch', pattern: 'ansi31', scale: 20, loops: [[{ p: [0, 0] }, { p: [100, 0] }, { p: [100, 100] }]] },
] as never).drawing;

test('DXF binario (códigos de 1 y 2 bytes) da el mismo dibujo que el ASCII', () => {
  const dxf = drawingToDxf(plano()), want = dxfToDrawing(dxf).drawing;
  for (const wide of [true, false]) {
    const b = toBinary(dxf, wide);
    assert.ok(isBinaryDxf(b));
    assert.deepEqual(dxfToDrawing(decodeDxfBytes(b)).drawing, want);
  }
  assert.throws(() => binaryDxfToText(toBinary(dxf, true).subarray(0, 2000)), /dañado|incompleto/);
});

test('DXF: página de códigos anterior a 2007 y UTF-8 desde 2007', () => {
  const head = (v: string, cp: string) => `  0\nSECTION\n  2\nHEADER\n  9\n$ACADVER\n  1\n${v}\n  9\n$DWGCODEPAGE\n  3\n${cp}\n  0\nENDSEC\n  1\n`;
  const latin = new Uint8Array([...u8(head('AC1015', 'ANSI_1252')), 0xf1, 0x0a]);
  assert.ok(decodeDxfBytes(latin).endsWith('ñ\n'));
  const cyr = new Uint8Array([...u8(head('AC1015', 'ANSI_1251')), 0xe9, 0x0a]);
  assert.ok(decodeDxfBytes(cyr).endsWith('й\n'));
  assert.ok(decodeDxfBytes(u8(`${head('AC1032', 'ANSI_1252')}ñ\n`)).endsWith('ñ\n'));
});

test('DXF de salida: lo que AutoCAD exige (estilo de trazado en cada capa, DEFPOINTS sin imprimir, HATCH sin código 47)', () => {
  const d = plano();
  d.layers.push({ name: 'Defpoints', color: 7, on: true, frozen: false, locked: false });
  const L = drawingToDxf(d).split('\r\n'), pairs = L.reduce<[string, string][]>((a, v, i) => (i % 2 ? a : [...a, [v, L[i + 1]]]), []);
  const layers = pairs.map((p, i) => (p[0] === '0' && p[1] === 'LAYER' ? i : -1)).filter((i) => i >= 0);
  assert.equal(layers.length, 2);
  const ph = pairs[pairs.findIndex((p) => p[1] === 'ACDBPLACEHOLDER') + 1];
  assert.equal(ph[0], '5');
  for (const i of layers) { const end = pairs.findIndex((p, k) => k > i && p[0] === '0'); assert.ok(pairs.slice(i, end).some((p) => p[0] === '390' && p[1] === ph[1])); }
  assert.ok(pairs.slice(layers[1], layers[1] + 14).some((p) => p[0] === '290' && p[1] === '0'));
  const h = pairs.findIndex((p) => p[1] === 'HATCH');
  assert.ok(!pairs.slice(h, h + 60).some((p) => p[0] === '47'));
});

test('DXF: ATTRIB, LEADER, spline racional (círculo exacto) e INSERT con normal -Z', () => {
  const w = Math.SQRT1_2;
  const ctrl = [[1, 0, 1], [1, 1, w], [0, 1, 1], [-1, 1, w], [-1, 0, 1], [-1, -1, w], [0, -1, 1], [1, -1, w], [1, 0, 1]];
  const g = (...v: (string | number)[]) => v.join('\n');
  const dxf = [g(0, 'SECTION', 2, 'BLOCKS', 0, 'BLOCK', 8, 0, 2, 'P', 70, 0, 10, 0, 20, 0, 30, 0, 3, 'P', 0, 'LINE', 8, 0, 10, 0, 20, 0, 11, 10, 21, 0, 0, 'ENDBLK', 0, 'ENDSEC'), g(0, 'SECTION', 2, 'ENTITIES'),
    g(0, 'INSERT', 5, 'A1', 8, 0, 2, 'P', 10, -100, 20, 50, 30, 0, 50, 90, 210, 0, 220, 0, 230, -1),
    g(0, 'ATTRIB', 5, 'A2', 8, 0, 10, 5, 20, 6, 40, 3, 1, 'P-01', 2, 'NUM', 70, 0), g(0, 'ATTRIB', 5, 'A3', 8, 0, 10, 5, 20, 6, 40, 3, 1, 'oculto', 2, 'NUM', 70, 1),
    g(0, 'LEADER', 5, 'A4', 8, 0, 76, 2, 10, 0, 20, 0, 30, 0, 10, 40, 20, 40, 30, 0),
    g(0, 'SPLINE', 5, 'A5', 8, 0, 70, 12, 71, 2, 72, 12, 73, 9, ...[0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4].flatMap((k) => [40, k]), ...ctrl.flatMap((c) => [41, c[2]]), ...ctrl.flatMap((c) => [10, c[0] * 100, 20, c[1] * 100, 30, 0])),
    g(0, 'ENDSEC', 0, 'EOF')].join('\n') + '\n';
  const r = dxfToDrawing(dxf, { units: 'mm', tolerance: 0.05 }), by = (t: string) => r.drawing.entities.filter((e) => e.type === t);
  const ins = by('insert')[0] as Extract<Entity, { type: 'insert' }>;
  assert.deepEqual([ins.p, ins.sx, ins.rot], [[100, 50], -1, 270]);
  assert.deepEqual(by('text').map((t) => (t as { s: string }).s), ['P-01']);
  const polys = by('poly') as Extract<Entity, { type: 'poly' }>[], line = r.drawing.entities.find((e) => e.type === 'poly' && e.pts.length === 2);
  assert.ok(line, 'la directriz entra como polilínea');
  const circle = polys.find((p) => p.pts.length > 10)!;
  for (const v of circle.pts) near(Math.hypot(...v.p), 100, 0.01);
});

test('DWG: escribe las cinco versiones y las relee con LibreDWG con la misma geometría', { timeout: 120_000 }, async () => {
  const d = plano(), want = dxfToDrawing(drawingToDxf(d)).drawing;
  for (const v of ['2000', '2004', '2010', '2013', '2018'] as const) {
    const b = await drawingToDwg(d, v);
    assert.equal(detectAny(b, 'x.dwg'), 'dwg');
    const r = await readDrawing('dwg', b, nodeAssets, { name: 'Mesa' });
    assert.match(r.motor!, /LibreDWG/);
    assert.match(r.units!, /mm/);
    assert.deepEqual(r.drawing.entities.map((e) => e.type), want.entities.map((e) => e.type), v);
    r.drawing.entities.forEach((e, i) => { const a = entityBounds(e)!, c = entityBounds(want.entities[i])!; nearAll([...a.min, ...a.max], [...c.min, ...c.max], 1e-6); });
  }
  const whole = await drawingToDwg(d);
  await assert.rejects(readDrawing('dwg', whole.slice(0, 2000), nodeAssets), /No pude leer el DWG.*dañado/s);
});

// ---------------------------------------------------------------- SVG, PDF, HPGL

test('SVG: unidades reales, transformaciones, arcos exactos, capas y <use>', () => {
  const r = svgToDrawing(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="x" xmlns:xlink="y" width="200mm" height="100mm" viewBox="0 0 400 200">
    <style>.c{stroke:#f00;fill:none}</style><defs><rect id="r" width="20" height="10"/></defs>
    <g inkscape:groupmode="layer" inkscape:label="Corte" id="g1"><circle class="c" cx="100" cy="100" r="35"/><path d="M0 0h400v200h-400z"/><path d="M10,10 a20,20 0 01 40,0"/></g>
    <use xlink:href="#r" x="50" y="60" transform="translate(10 0)"/><text x="10" y="190" font-size="20">Hola</text><rect style="display:none" width="5" height="5"/></svg>`);
  assert.equal(validateDrawing(r.drawing), null);
  assert.equal(r.mmPerUnit, 0.5);
  const [c, box, arc, use, t] = r.drawing.entities as never as [{ type: string; c: number[]; r: number; layer: string; color: string }, Entity, { type: string; r: number }, Entity, { s: string }];
  assert.equal(c.type, 'circle'); nearAll([...c.c, c.r], [50, 50, 17.5]); assert.equal(c.layer, 'Corte'); assert.equal(c.color, '#ff0000');
  nearAll([...entityBounds(box)!.min, ...entityBounds(box)!.max], [0, 0, 200, 100]);
  assert.equal(arc.type, 'arc'); near(arc.r, 10);
  nearAll([...entityBounds(use)!.min, ...entityBounds(use)!.max], [30, 65, 40, 70]);
  assert.equal(t.s, 'Hola');
  assert.throws(() => svgToDrawing('<svg/>'), /ningún trazo/);
});

test('HPGL: ida y vuelta a escala 1:1, arcos, círculos, relativas y PE', () => {
  const src = addEntities(createDrawing('p'), [{ type: 'poly', closed: true, pts: [{ p: [0, 0] }, { p: [300, 0] }, { p: [300, 150] }, { p: [0, 150] }] }, { type: 'line', a: [10, 10], b: [50, 90] }] as never).drawing;
  const back = pltToDrawing(drawingToPlt(src)).drawing;
  const poly = back.entities.find((e) => e.type === 'poly')!;
  nearAll([...entityBounds(poly)!.min, ...entityBounds(poly)!.max], [0, 0, 300, 150]);
  const r = pltToDrawing('IN;SP2;PU4000,4000;CI800;PU0,0;PD;PR400,0,0,400;PU;PA1000,0;PD;AA1000,400,180;PU0,0;LBhola\x03SP1;').drawing.entities;
  const circle = r.find((e) => e.type === 'circle') as { c: number[]; r: number; layer: string };
  nearAll([...circle.c, circle.r], [100, 100, 20]); assert.equal(circle.layer, 'Pluma 2');
  assert.ok(r.some((e) => e.type === 'arc' && Math.abs(e.r - 10) < 1e-6));
  assert.ok(r.some((e) => e.type === 'text' && e.s === 'hola'));
});

test('PDF vectorial: relee nuestro propio PDF con la escala del plano; un PDF sin trazos se explica', { timeout: 60_000 }, async () => {
  const { drawingToPdf } = await import('../pdfDrawing');
  const d = addEntities(createDrawing('m'), [{ type: 'circle', c: [500, 300], r: 100 }, { type: 'line', a: [0, 0], b: [1000, 0] }, { type: 'text', p: [50, 50], h: 40, s: 'Mesa' }] as never).drawing;
  const r = await readDrawing('pdf', drawingToPdf(d, { paper: 'A3', scale: 0.1 }), nodeAssets, { escala: 10 });
  const c = r.drawing.entities.find((e) => e.type === 'circle') as { r: number };
  near(c.r, 100, 0.5);
  assert.ok(r.drawing.entities.some((e) => e.type === 'line' && Math.abs(Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) - 1000) < 0.5));
  assert.ok(r.drawing.entities.some((e) => e.type === 'text' && e.s === 'Mesa'));
  await assert.rejects(readDrawing('pdf', drawingToPdf(d), nodeAssets, { pagina: 3 }), /1 página/);
});

// ---------------------------------------------------------------- modelos 3D

const OCCT = path.resolve(import.meta.dirname, '../../../node_modules/occt-import-js/test/testfiles');
const file = (f: string): Uint8Array => new Uint8Array(fs.readFileSync(path.join(OCCT, f)));

test('STEP, IGES, BREP y FreeCAD: medidas, unidades, nombres, colores y conjuntos', { timeout: 120_000 }, async () => {
  for (const [f, id, side] of [['cube-units/cube-in.step', 'step', 1000], ['cube-units/cube-m.step', 'step', 1000], ['cube-units/cube-mm.step', 'step', 1000], ['cube-10x10mm/Cube 10x10.igs', 'iges', 10], ['cube-fcstd/cube.FCStd', 'fcstd', 10]] as const) {
    const b = file(f);
    assert.equal(detectAny(b, f), id);
    const m = await readMesh(id, b, nodeAssets), r = objectsToParts(m);
    nearAll(boundsOf(r.parts).size, [side, side, side], 1e-3);
    assert.equal(scanBoxes({ parts: r.parts, materials: [] }).candidates[0].kind, 'caja', f);
  }
  const as1 = await readMesh('step', file('cax-if/as1-oc-214.stp'), nodeAssets);
  assert.equal(as1.objs.length, 18);
  const nut = as1.objs.find((o) => o.name === 'nut')!;
  assert.equal(nut.color, '#ff0000');
  assert.deepEqual(nut.path, ['as1', 'rod-assembly']);
  assert.equal((await readMesh('brep', file('cax-if-brep/as1_pe_203.brep'), nodeAssets)).objs.length, 18);
  await assert.rejects(readMesh('step', u8("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n"), nodeAssets), /STEP/);
});

test('exportar 3D y releer: STEP, DAE, OBJ, GLB, 3MF y STL conservan caja, volumen, nombres y colores', { timeout: 120_000 }, async () => {
  const p = sample();
  const { projectSolids, triangulate } = await import('./partSolids');
  const all = projectSolids(p).solids.flatMap((s) => s.verts), want = { min: [0, 1, 2].map((k) => Math.min(...all.map((v) => v[k]))), max: [0, 1, 2].map((k) => Math.max(...all.map((v) => v[k]))) };
  const vol = projectSolids(p).solids.reduce((sum, s) => { const t = triangulate(s); let v = 0; for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [0, 1, 2].map((k) => s.verts[t[i + k]]); v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; } assert.ok(v > 0, s.name); return sum + v; }, 0);
  for (const f of EXPORT_3D) {
    const r = await export3d(p, f.id, 'x'), data = r.files[0].data, b = typeof data === 'string' ? u8(data) : data;
    const id = detectAny(b, `x.${f.id}`);
    assert.equal(id, f.id);
    assert.equal(r.count, p.parts.length);
    const m = await readMesh(id, b, nodeAssets), back = objectsToParts(m, { centrar: false, ...(m.toMm ? {} : { unidad: 'mm' as const }) });
    const got = boundsOf(back.parts);
    nearAll([...got.min, ...got.max], [...want.min, ...want.max], 0.5);
    near(back.parts.reduce((s, x) => s + partVolume(x), 0) / vol, 1, 0.002);
    if (f.id === 'stl') continue;
    assert.deepEqual(m.objs.map((o) => o.name).sort(), p.parts.map((x) => x.name).sort(), f.id);
    if (f.id !== 'obj') assert.equal(m.objs.find((o) => o.name === 'Barra "Ø25"')!.color, '#f1f1ee', f.id);
  }
  const step = (await export3d(p, 'step', 'x')).files[0].data as string;
  assert.match(step, /CYLINDRICAL_SURFACE/);
  assert.match(step, /Cocina \\X2\\00F1\\X0\\and/);
  const tree = await readMesh('step', u8(step), nodeAssets);
  assert.deepEqual(tree.objs.find((o) => o.name === 'Prisma')!.path, ['Cocina ñandú', 'Varios']);
});

test('3MF, AMF, COLLADA y KMZ: unidades, instancias, espejos y colores', async () => {
  const cube = '<vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/><vertex x="0" y="0" z="1"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="1" v2="2" v3="3"/><triangle v1="0" v2="3" v3="2"/></triangles>';
  const mf = zipSync({ '3D/3dmodel.model': strToU8(`<model unit="inch"><resources><basematerials id="5"><base displaycolor="#00FF00FF"/></basematerials><object id="1" name="T" pid="5" pindex="0"><mesh>${cube}</mesh></object><object id="2" name="Par"><components><component objectid="1"/><component objectid="1" transform="-1 0 0 0 1 0 0 0 1 0 0 0"/></components></object></resources><build><item objectid="2"/></build></model>`) });
  assert.equal(detectAny(mf, 'x'), '3mf');
  const m = await readMesh('3mf', mf, nodeAssets), r = objectsToParts(m);
  assert.deepEqual([m.objs.length, m.toMm, m.objs[1].color, m.objs[1].path], [2, 25.4, '#00ff00', ['Par']]);
  nearAll(boundsOf(r.parts).size, [50.8, 25.4, 25.4]);
  const { solidsToDae } = await import('./meshWriters');
  const dae = solidsToDae('x', [{ id: '1', name: 'T', group: 'G', color: '#336699', material: 'm', verts: [[0, 0, 0], [100, 0, 0], [0, 100, 0], [0, 0, 100]], faces: [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]].map((outer) => ({ outer, holes: [] })) }], 'z').replace('meter="0.001"', 'meter="0.0254"');
  const kmz = zipSync({ 'doc.kml': strToU8('<kml/>'), 'models/a.dae': strToU8(dae) });
  assert.equal(detectAny(kmz, 'x'), 'kmz');
  const k = await readMesh('kmz', kmz, nodeAssets);
  near(k.toMm!, 25.4); assert.equal(k.up, 'z'); assert.equal(k.objs[0].color, '#336699');
  const amf = await readMesh('amf', u8('<amf unit="inch"><object id="0"><metadata type="name">Pieza</metadata><mesh><vertices>' + [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]].map((v) => `<vertex><coordinates><x>${v[0]}</x><y>${v[1]}</y><z>${v[2]}</z></coordinates></vertex>`).join('') + '</vertices><volume><color><r>1</r><g>0</g><b>0</b></color>' + [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]].map((t) => `<triangle><v1>${t[0]}</v1><v2>${t[1]}</v2><v3>${t[2]}</v3></triangle>`).join('') + '</volume></mesh></object></amf>'), nodeAssets);
  assert.deepEqual([amf.toMm, amf.objs[0].name, amf.objs[0].color], [25.4, 'Pieza', '#ff0000']);
});

test('PLY, VRML y SketchUp', { timeout: 60_000 }, async () => {
  const ply = 'ply\nformat ascii 1.0\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\nelement face 4\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n10 0 0\n0 20 0\n0 0 30\n3 0 2 1\n3 0 1 3\n3 1 2 3\n3 0 3 2\n';
  assert.equal(detectAny(u8(ply)), 'ply');
  nearAll(boundsOf(objectsToParts(await readMesh('ply', u8(ply), nodeAssets), { unidad: 'mm' }).parts).size, [10, 20, 30]);
  const wrl = '#VRML V2.0 utf8\nBackground { skyColor 0 0 1 }\nDEF Tapa Transform { translation 1 0 0 children Shape { appearance Appearance { material Material { diffuseColor 1 0 0 } } geometry Box { size 0.6 0.018 0.4 } } }\n';
  const w = await readMesh('wrl', u8(wrl), nodeAssets);
  assert.equal(w.objs.length, 1); // el fondo no es una pieza
  nearAll(boundsOf(objectsToParts(w, { unidad: 'm' }).parts).size, [600, 18, 400]);
  // un .skp hecho con el escritor de la propia librería (17,4 pulgadas de lado en X, Z arriba)
  const S = await import('openskp');
  const b = S.create() as unknown as { addFace(p: number[][]): void; toBytes(): Uint8Array };
  const [X, Y, Z] = [20, 10, 1];
  for (const f of [[[0, 0, 0], [0, Y, 0], [X, Y, 0], [X, 0, 0]], [[0, 0, Z], [X, 0, Z], [X, Y, Z], [0, Y, Z]], [[0, 0, 0], [X, 0, 0], [X, 0, Z], [0, 0, Z]], [[X, 0, 0], [X, Y, 0], [X, Y, Z], [X, 0, Z]], [[X, Y, 0], [0, Y, 0], [0, Y, Z], [X, Y, Z]], [[0, Y, 0], [0, 0, 0], [0, 0, Z], [0, Y, Z]]]) b.addFace(f);
  const skp = b.toBytes();
  assert.equal(detectAny(skp, 'x'), 'skp');
  nearAll(boundsOf(objectsToParts(await readMesh('skp', skp, nodeAssets)).parts).size, [508, 25.4, 254], 0.01);
});

// ---------------------------------------------------------------- tableros

test('tableros: un mueble exportado a STL (todo junto) vuelve como piezas idénticas en la lista de cortes', async () => {
  const src = defaultProject();
  addCabinet(src, { name: 'Base', width: 800, height: 720, depth: 560, shelves: 1, doors: 2, backMaterial: 'mdf3' });
  const stl = (await export3d(src, 'stl', 'x')).files[0].data as Uint8Array;
  const p = defaultProject();
  const ids = addImported(p, objectsToParts(await readMesh('stl', stl, nodeAssets), { unidad: 'mm', centrar: false }), { nombre: 'Base' });
  assert.equal(ids.length, 1);
  assert.equal(cutList(p).length, 0);
  const before = JSON.stringify(p), scan = scanBoxes(p);
  assert.equal(JSON.stringify(p), before, 'buscar no cambia nada');
  assert.equal(scan.candidates.length, src.parts.length);
  assert.ok(scan.candidates.every((c) => c.kind === 'caja'));
  convertBoxes(p, scan.candidates.map((c) => ({ key: c.key, material: c.material! })));
  const dims = (q: Project) => cutList(q).map((r) => `${r.length}x${r.width}x${r.thickness}x${r.qty}`).sort();
  assert.deepEqual(dims(p), dims(src));
  assert.deepEqual(p.parts.map((x) => x.position.join()).sort(), src.parts.map((x) => x.position.join()).sort());
});

test('tableros: girados, con recortes avisados y conversión parcial que no mueve el resto', async () => {
  const src = defaultProject();
  src.parts.push({ id: 'a', name: 'Girado', size: [600, 18, 300], position: [100, 200, 300], rotX: 20, rotY: 35, rotZ: -15, material: 'mel18' },
    { id: 'b', name: 'Con hueco', size: [600, 18, 400], position: [2000, 0, 0], material: 'mel18', shape: { holes: [{ x: 100, y: 100, w: 150, h: 120 }] } },
    { id: 'c', name: 'Cilindro', size: [100, 400, 100], position: [3000, 0, 0], material: 'mel18', form: 'cylinder' });
  const glb = (await export3d(src, 'glb', 'x')).files[0].data as Uint8Array;
  const p = defaultProject();
  addImported(p, objectsToParts(await readMesh('glb', glb, nodeAssets), { centrar: false, separar: 'uno', soldar: true }), { nombre: 'M' });
  const s = scanBoxes(p);
  assert.deepEqual(s.candidates.map((c) => c.kind).sort(), ['caja', 'recortes']);
  assert.equal(s.rejected[0].bodies, 1);
  assert.match(s.candidates.find((c) => c.kind === 'recortes')!.note!, /recortes/);
  const box = s.candidates.find((c) => c.kind === 'caja')!, whole = boundsOf(p.parts);
  const r = convertBoxes(p, [{ key: box.key, material: 'mel18' }]);
  assert.equal(r.kept.length, 1);
  const conv = p.parts.find((q) => q.id === r.added[0])!;
  assert.deepEqual([...conv.size].sort((a, b) => a - b).map(Math.round), [18, 300, 600]);
  const a = boundsOf([conv]), b = boundsOf([src.parts[0]]);
  nearAll([...a.min, ...a.max], [...b.min, ...b.max], 0.1);
  const after = boundsOf(p.parts);
  nearAll([...after.min, ...after.max], [...whole.min, ...whole.max], 0.1);
  assert.throws(() => convertBoxes(p, [{ key: 'zz#0', material: 'mel18' }]), /ya no existe/);
  assert.throws(() => convertBoxes(p, [{ key: box.key, material: 'nada' }]), /no existe/);
});
