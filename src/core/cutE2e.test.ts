import test from 'node:test';
import assert from 'node:assert/strict';
import { readCutFile } from './cutImport';
import { exportCuts } from './cutExport';
import { cutRows } from './cutRows';
import { cutText, setCutSettings, setPartBand, setStock } from './cutSettings';
import { exportInfo, FACTORY_TEMPLATES } from './cutTemplates';
import { dxf, gcode, piecesCsv } from './export';
import { cutList, nest } from './nesting';
import { defaultProject, type Project } from './types';
import { readXlsx } from './xlsx';

/**
 * Pieza de 600 × 400 con cantos L1 = 2, L2 = 0,45, A1 = 1 y A2 = 0 (mm). A mano:
 *   largo de corte = 600 − (A1 + A2) = 600 − 1 = 599        ancho de corte = 400 − (L1 + L2) = 400 − 2,45 = 397,55
 */
const TXT = new TextDecoder();
function pieza(discountEdge: boolean): Project {
  const p = defaultProject();
  p.name = 'Prueba';
  p.kerf = 3;
  p.parts = [{ id: 'a', name: 'Puerta', group: 'Base', size: [600, 400, 18], position: [0, 0, 0], material: 'mel18' }];
  setPartBand(p.parts[0], { l1: 2, l2: 0.45, a1: 1, a2: 0 });
  setCutSettings(p, { discountEdge, trim: { left: 10, right: 10, top: 10, bottom: 10 } });
  return p;
}
const file = (p: Project, id: string) => exportCuts(cutRows(p), FACTORY_TEMPLATES.find((t) => t.id === id)!, exportInfo(p));

for (const [discount, L, W, Ltxt, Wtxt] of [[true, 599, 397.55, '599', '397,55'], [false, 600, 400, '600', '400']] as const) {
  test(`de punta a punta, descuento de canto ${discount ? 'activado' : 'desactivado'}: tienda, lista, CSV, DXF, G-code y etiquetas dicen lo mismo`, () => {
    const p = pieza(discount), res = nest(p);
    assert.equal(res.unplaced.length, 0);

    // XLSX leído de vuelta: terminada, de corte y el espesor de cada canto
    const x = file(p, 'fabrica-espesores'), [head, row] = readXlsx(x.files[0].data).sheets[0].rows;
    const at = Object.fromEntries(head.map((h, i) => [h, row[i]]));
    assert.deepEqual([at['Largo de corte (mm)'], at['Ancho de corte (mm)'], at['Largo terminado (mm)'], at['Ancho terminado (mm)']], [L, W, 600, 400]);
    assert.deepEqual([at['Canto L1 (mm)'], at['Canto L2 (mm)'], at['Canto A1 (mm)'], at['Canto A2 (mm)']], [2, 0.45, 1, 0]);
    // la plantilla que sale por omisión también pide la medida de corte
    const simple = file(p, 'fabrica-simple');
    assert.deepEqual(readXlsx(simple.files[0].data).sheets[0].rows[1].slice(0, 7), [1, L, W, 18, 'Melamina 18 mm', '2L 1A', '2/0,45/1']);
    assert.equal(simple.warnings.some((w) => /DE CORTE/.test(w)), discount);

    // CSV para optimizadores: texto exacto y leído de vuelta
    const csv = file(p, 'fabrica-optimizador').files[0];
    assert.equal(TXT.decode(csv.data).split('\r\n')[1], `mel18;1;${L};${W};18;1;1;1;1;0;Base - Puerta`);
    assert.deepEqual(readCutFile(csv.data, csv.name)[0].rows[1].slice(2, 4), [String(L), String(W)]);

    // lista de cortes, CSV de piezas y etiqueta
    const [c] = cutList(p);
    assert.deepEqual([c.length, c.width, c.cutLength ?? c.length, c.cutWidth ?? c.width], [600, 400, L, W]);
    const cells = piecesCsv(p, res).split('\r\n').map((l) => l.replace(/^\ufeff/, '').slice(1, -1).split('";"')), col = (n: string) => cells[1][cells[0].indexOf(n)];
    assert.deepEqual([col('Largo'), col('Ancho'), col('Largo corte'), col('Ancho corte')], ['600', '400', Ltxt, Wtxt]);
    assert.deepEqual([col('Espesor tapacanto largos'), col('Espesor tapacanto anchos')], ['2 / 0,45', '1']);
    assert.equal(cutText(p, p.parts[0]), discount ? `${Ltxt} × ${Wtxt}` : '');

    // lo que ocupa en la plancha, el contorno del DXF y el del G-code (la fresa de 6 va por fuera: 3 mm por lado)
    const pl = res.sheets[0].placements[0], box = (a: number[]) => Math.round((Math.max(...a) - Math.min(...a)) * 1000) / 1000;
    const sorted = (v: number[]) => [...v].sort((a, b) => b - a);
    assert.deepEqual(sorted([pl.w, pl.h]), [L, W]);
    const d = dxf(p, res).split('\r\n'), xs: number[] = [], ys: number[] = [];
    d.forEach((v, i) => { if (v === 'LINE' && d[i + 2] === 'CORTE') { xs.push(+d[i + 4], +d[i + 10]); ys.push(+d[i + 6], +d[i + 12]); } });
    assert.deepEqual(sorted([box(xs), box(ys)]), [L, W]);
    const g = [...gcode(p, res, { toolDiameter: 6 }).matchAll(/^G1 X([-\d.]+) Y([-\d.]+)/gm)];
    assert.deepEqual(sorted([box(g.map((m) => +m[1])), box(g.map((m) => +m[2]))]), [L + 6, W + 6]);
  });
}

test('exportar usa la sierra y las planchas que rigen para cada material, no las de la ficha', () => {
  const p = pieza(true);
  setCutSettings(p, { kerf: 4.2 }, 'mel18');
  setStock(p, 'mel18', [{ id: 'r', w: 900, h: 500, qty: 1, offcut: true }, { id: 'a', w: 1830, h: 2500, qty: 5 }]);
  const r = file(p, 'fabrica-opticutter'), lines = TXT.decode(r.files[0].data).split('\r\n');
  assert.ok(lines.includes('K,4.2'));
  assert.deepEqual(lines.filter((l) => l.startsWith('S,')), ['S,1830,2500,5,v', 'S,900,500,1,h'], 'una línea por medida; la veta sigue el lado largo de cada una');
  assert.ok(lines.some((l) => l.startsWith('P,599,397.55,1,h,')));
  assert.ok(r.warnings.some((w) => /refilado/.test(w)));
});

test('avisa de las piezas que no caben en ninguna plancha antes de mandarlas a la tienda', () => {
  const p = pieza(false);
  assert.ok(!file(p, 'fabrica-simple').warnings.some((w) => /no caben/.test(w)));
  p.parts.push({ id: 'z', name: 'Zócalo', group: 'Base', size: [5830, 120, 18], position: [0, 0, 0], material: 'mel18' });
  assert.ok(file(p, 'fabrica-simple').warnings.some((w) => /no caben.*Zócalo 5830×120/.test(w)));
});
