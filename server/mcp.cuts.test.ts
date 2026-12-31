import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { defaultProject, type Project } from '../src/core/types';
import { createStore } from './store';
import { registerCutTools } from './mcpCuts';
import type { Kit } from './mcpKit';

type Fn = (a: Record<string, unknown>) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-cuts-'));
  const p: Project = { ...defaultProject(), name: 'Cortes' };
  p.parts = [
    { id: 'a', name: 'tabla', size: [700, 18, 400], position: [0, 0, 0], material: 'mel18', group: 'G', edges: { largo: 2, ancho: 0 } },
    { id: 'z', name: 'zócalo', size: [5830, 120, 18], position: [0, 0, 0], material: 'mel18', group: 'G' },
  ];
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(p));
  const store = createStore(dir);
  const tools = new Map<string, Fn>();
  const reg = (name: string, _d: string, shape: z.ZodRawShape, fn: Fn) => { tools.set(name, (a) => fn(z.object(shape).parse(a))); };
  registerCutTools({ read: reg, write: reg, files: reg } as unknown as Kit, store);
  return { dir, store, call: (n: string, a: Record<string, unknown> = {}) => tools.get(n)!(a) };
}

test('MCP de cortes: ajustes, planchas, tapacanto por pieza, informe, perfiles y división', () => {
  const { dir, store, call } = setup();
  assert.equal(call('get_cut_settings').settings.kerf, 3);
  assert.equal(call('set_cut_settings', { kerf: 4, trim: { left: 10 }, discountEdge: true }).trim.left, 10);
  assert.equal(call('set_cut_settings', { material: 'mdf3', kerf: 2 }).kerf, 2);
  assert.throws(() => call('set_cut_settings', { maxStages: 1 }), /maxStages/);
  assert.deepEqual(call('set_part_cut', { ids: ['a'], edgeBand: 2, grain: 'libre' }).map((r: { cutWidth: number; grain: string }) => [r.cutWidth, r.grain]), [[396, 'libre']]);
  assert.throws(() => call('set_part_cut', { ids: ['nada'], grain: 'libre' }), /No existe la pieza/);
  const sheets = call('set_material_sheets', { material: 'mel18', sheets: [{ w: 2440, h: 1830, qty: 3 }, { w: 800, h: 500, offcut: true }] });
  assert.deepEqual(sheets.map((s: { id: string }) => s.id), ['pl1', 'pl2']);
  assert.equal(call('get_cut_rows', { merge: true })[0].finishedWidth, 400);

  const rep = call('get_cut_report');
  assert.equal(rep.total.offcutSheets, 1);
  assert.equal(rep.misfits[0].partId, 'z');
  assert.equal(call('split_part', { id: 'z', segments: rep.misfits[0].options[0].segments }).length, 3);
  assert.equal(call('get_cut_report').misfits.length, 0);

  call('cut_profile', { action: 'create', name: 'Taller X' });
  call('cut_profile', { action: 'update', name: 'Taller X', oversize: 1 });
  call('cut_profile', { action: 'duplicate', name: 'Taller X', newName: 'Taller Y' });
  call('cut_profile', { action: 'rename', name: 'Taller Y', newName: 'Taller Z' });
  call('cut_profile', { action: 'delete', name: 'Referencia (confirmar con el taller)' });
  const s = call('get_cut_settings');
  assert.deepEqual(s.profiles.map((p: { name: string; settings: { kerf: number; oversize: number } }) => [p.name, p.settings.kerf, p.settings.oversize]), [['Taller X', 4, 1], ['Taller Z', 4, 1]]);
  assert.equal(s.settings.oversize, 0, 'editar un perfil no cambia el proyecto');
  call('set_cut_settings', { reset: true });
  assert.equal(call('apply_cut_profile', { name: 'taller x' }).oversize, 1);
  assert.equal(store.readProject().project.cut!.profile, 'Taller X');
  call('set_sheet_presets', { presets: [{ name: 'Mi tienda', w: 2500, h: 1830 }] });
  assert.equal(call('get_cut_settings').sheetPresets.items.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('project.json con ajustes de corte dañados: error claro y sin escribir', () => {
  const { dir, store } = setup();
  const file = path.join(dir, 'project.json');
  const bad = JSON.stringify({ ...defaultProject(), cut: { settings: { trim: { left: 'x' } } } });
  fs.writeFileSync(file, bad);
  assert.throws(() => store.updateProject(() => 1), /trim\.left/);
  assert.equal(fs.readFileSync(file, 'utf8'), bad);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('API /api/cut-profiles: null si nunca se guardó, ida y vuelta y rechazo de datos sin forma', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-cutapi-'));
  const api = createRequire(import.meta.url)('./api.cjs')(dir) as (q: http.IncomingMessage, r: http.ServerResponse) => Promise<boolean>;
  const server = http.createServer((q, r) => { void api(q, r); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/cut-profiles`;
  try {
    assert.equal(await (await fetch(url)).json(), null);
    const lib = { version: 1, profiles: [], presets: [] };
    assert.equal((await fetch(url, { method: 'PUT', body: JSON.stringify(lib) })).status, 200);
    assert.deepEqual(await (await fetch(url)).json(), lib);
    assert.equal((await fetch(url, { method: 'PUT', body: '{}' })).status, 400);
    assert.equal((await fetch(url, { method: 'PUT', body: 'no' })).status, 400);
  } finally { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
