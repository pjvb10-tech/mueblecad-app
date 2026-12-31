import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { defaultProject } from '../src/core/types';
import { addCabinet } from '../src/core/furniture';
import { copyTemplate, FACTORY_TEMPLATES } from '../src/core/cutTemplates';
import { readXlsx } from '../src/core/xlsx';
import { createStore } from './store';
import { registerCutExportTools } from './mcpCutExport';
import type { Kit } from './mcpKit';

type Fn = (a: Record<string, unknown>) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;
const createApi = createRequire(import.meta.url)('./api.cjs') as (dir: string, opts?: object) => Handler;

test('plantillas de cortes: la app las guarda por la API y el MCP las lista, previsualiza y exporta', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-cortes-'));
  const project = { ...defaultProject(), name: 'Cocina' };
  addCabinet(project, { name: 'Base 1', width: 800, height: 760, depth: 560, shelves: 1 });
  addCabinet(project, { name: 'Base 2', width: 600, height: 760, depth: 560 });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project));
  const api = createApi(dir);
  const server = http.createServer(async (req, res) => { if (!(await api(req, res))) res.end(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/cut-templates`;
  try {
    const mine = { ...copyTemplate(FACTORY_TEMPLATES[0], 'Mi tienda'), id: 'p-1' };
    const put = (id: string, body: unknown, headers = {}) => fetch(`${url}/${id}`, { method: 'PUT', body: JSON.stringify(body), headers });
    assert.equal((await put('p-1', mine)).status, 200);
    assert.equal((await put('p-1', { nada: 1 })).status, 400);
    assert.equal((await put('fabrica-x', mine)).status, 400, 'no se pueden tapar las de fábrica');
    assert.equal((await put('p-2', mine, { origin: 'http://otro.sitio' })).status, 403);
    assert.equal((await fetch(`${url}/..%2f..%2fproject`, { method: 'DELETE' })).status, 404);
    fs.writeFileSync(path.join(dir, 'plantillas-corte', 'rota.json'), '{');
    assert.deepEqual(((await (await fetch(url)).json()) as { items: { id: string }[] }).items.map((x) => x.id), ['p-1']);

    const tools = new Map<string, Fn>();
    const reg = (name: string, _d: string, _s: unknown, fn: Fn) => { tools.set(name, fn); };
    registerCutExportTools({ read: reg, write: reg, files: reg } as unknown as Kit, createStore(dir), dir);
    assert.equal(tools.get('list_cut_templates')!({}).length, FACTORY_TEMPLATES.length + 1);
    const pre = tools.get('preview_cut_export')!({ template: 'mi TIENDA', groups: ['Base 1'], materials: ['mel18'], limit: 2 });
    assert.ok(pre.files[0].totalRows > 2 && pre.files[0].rows.length === 2);
    assert.ok(!fs.existsSync(path.join(dir, 'export')), 'la vista previa no escribe');
    const out = tools.get('export_cut_list')!({ template: 'p-1', cliente: 'X' });
    assert.equal(path.dirname(out.files[0].file), path.join(dir, 'export'));
    assert.ok(readXlsx(new Uint8Array(fs.readFileSync(out.files[0].file))).sheets[0].rows.length > 3);
    assert.equal(out.pieces, project.parts.length);
    assert.throws(() => tools.get('export_cut_list')!({ template: 'nada' }), /No existe la plantilla/);
    assert.throws(() => tools.get('export_cut_list')!({ template: 'p-1', groups: ['nada'] }), /No existe el mueble/);

    assert.deepEqual(await (await fetch(`${url}/p-1`, { method: 'DELETE' })).json(), { ok: true });
    assert.equal(tools.get('list_cut_templates')!({}).length, FACTORY_TEMPLATES.length);
  } finally { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
