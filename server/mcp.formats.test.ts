import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addCabinet } from '../src/core/furniture';
import { defaultProject } from '../src/core/types';
import type { Kit } from './mcpKit';
import { registerCutExportTools } from './mcpCutExport';
import { readXlsx } from '../src/core/xlsx';
import { cutRows } from '../src/core/cutRows';
import { setCutSettings, setPartBand } from '../src/core/cutSettings';
import { nest } from '../src/core/nesting';
import { registerFormatTools } from './mcpFormats';
import { createStore } from './store';

type Fn = (a: Record<string, unknown>) => any; // eslint-disable-line @typescript-eslint/no-explicit-any

test('MCP de formatos: exportar STEP, importarlo, buscar tableros, convertirlos y pasar un plano por DWG', { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-fmt-'));
  try {
    const p = defaultProject();
    addCabinet(p, { name: 'Base', width: 600, height: 720, depth: 500, shelves: 1 });
    fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(p));
    fs.mkdirSync(path.join(dir, 'importar'));
    const store = createStore(dir), tools = new Map<string, Fn>();
    const reg = (n: string, _d: string, _s: unknown, fn: Fn) => { tools.set(n, fn); };
    registerFormatTools({ read: reg, write: reg, files: reg } as unknown as Kit, store, dir);
    registerCutExportTools({ read: reg, write: reg, files: reg } as unknown as Kit, store, dir);
    const call = async (n: string, a: Record<string, unknown> = {}) => tools.get(n)!(a);
    const project = () => store.readProject().project;

    assert.ok((await call('list_formats')).importar.length > 20);
    const ex = await call('export_model', { formato: 'step', grupo: 'Base' });
    assert.equal(ex.piezas, p.parts.length);
    fs.copyFileSync(path.join(ex.folder, ex.files[0]), path.join(dir, 'importar', 'base.step'));
    const im = await call('import_file', { path: 'base.step', posicion: [1000, 0, 0] });
    assert.deepEqual([im.formato, im.piezas, im.tableros], ['STEP', p.parts.length, p.parts.length]);
    im.medida.forEach((v: number, i: number) => assert.ok(Math.abs(v - [600, 720, 500][i]) < 0.1));

    const fb = await call('find_boards', { grupo: 'base' });
    assert.equal(fb.tableros.length, p.parts.length);
    const n = project().parts.length;
    const cv = await call('convert_boards', { keys: fb.tableros.map((t: { key: string }) => t.key) });
    assert.equal(cv.piezas.length, p.parts.length);
    assert.equal(project().parts.length, n);
    assert.ok(project().parts.every((q) => !q.form));
    // los tableros convertidos son piezas de corte normales: planchas y pedido a la tienda, con canto descontado
    const size = (q: { cutLength: number; cutWidth: number; thickness: number }) => [q.cutLength, q.cutWidth, q.thickness].map((v) => Math.round(v * 10) / 10).join('x');
    const made = () => cutRows(project()).filter((q) => cv.piezas.includes(q.id));
    assert.deepEqual(made().map(size).sort(), cutRows(p).map(size).sort());
    const one = made()[0];
    store.updateProject((q) => { setPartBand(q.parts.find((k) => k.id === one.id)!, { l1: 2, l2: 0.45, a1: 0, a2: 0 }); setCutSettings(q, { discountEdge: true }); });
    const cut = made().find((q) => q.id === one.id)!;
    assert.ok(Math.abs(one.finishedWidth - 2.45 - cut.cutWidth) < 1e-6);
    assert.equal(nest(project()).sheets.flatMap((k) => k.placements).filter((k) => cv.piezas.includes(k.partId)).length, cv.piezas.length);
    const xl = await call('export_cut_list', { template: 'fabrica-espesores', groups: [one.group] });
    const got = readXlsx(new Uint8Array(fs.readFileSync(xl.files[0].file))).sheets[0].rows;
    assert.ok(got.some((r) => Math.abs(Number(r[3]) - cut.cutWidth) < 0.01 && r[6] === 2 && r[7] === 0.45), JSON.stringify(got));
    await assert.rejects(call('convert_boards', { keys: [fb.tableros[0].key] }), /ya se convirtió/);

    fs.writeFileSync(path.join(dir, 'importar', 'corte.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50"><rect width="100" height="50"/></svg>');
    const sv = await call('import_file', { path: 'corte.svg' });
    const dw = await call('export_drawing', { drawing: sv.dibujo, formato: 'dwg' });
    fs.copyFileSync(path.join(dw.folder, dw.files[0]), path.join(dir, 'importar', 'corte.dwg'));
    const back = await call('import_file', { path: 'corte.dwg' });
    assert.equal(back.entidades, 1);
    assert.equal(project().drawings!.length, 2);
    await assert.rejects(call('import_file', { path: '../project.json' }), /dentro de la carpeta/);
    fs.writeFileSync(path.join(dir, 'importar', 'x.sldprt'), 'nada');
    await assert.rejects(call('import_file', { path: 'x.sldprt' }), /STEP/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
