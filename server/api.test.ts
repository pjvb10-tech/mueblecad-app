import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createStore } from './store';
import { mcpCommands } from './mcpCommand.cjs';
import { defaultProject } from '../src/core/types';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;
const createApi = createRequire(import.meta.url)('./api.cjs') as (dir: string, opts?: object) => Handler;

const LAUNCH = { command: 'C:\\Apps\\MuebleCAD.exe', args: ['C:\\Datos\\mcp.cjs'], env: { MUEBLECAD_DATA: 'C:\\Datos', ELECTRON_RUN_AS_NODE: '1' } };

async function withServer(fn: (base: string, dir: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-api-'));
  const api = createApi(dir, { mcpLaunch: () => LAUNCH });
  const server = http.createServer(async (req, res) => { if (!(await api(req, res))) { res.statusCode = 404; res.end(); } });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try { await fn(base, dir); } finally { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

const put = (base: string, body: unknown, rev?: number) => fetch(`${base}/api/project`, { method: 'PUT', headers: rev === undefined ? {} : { 'x-rev': String(rev) }, body: JSON.stringify(body) });

test('guardar con rev: si el agente escribió antes, 409 con la versión actual y sin pisar su cambio', async () => {
  await withServer(async (base, dir) => {
    const first = await (await put(base, defaultProject())).json() as { rev: number };
    // el agente (MCP) agrega una pieza por su cuenta
    const store = createStore(dir);
    store.updateProject((p) => { p.parts.push({ id: 'X1', name: 'del agente', material: p.materials[0].id, position: [0, 0, 0], size: [100, 100, 18] } as never); });
    const mine = { ...defaultProject(), name: 'mio' };
    const res = await put(base, mine, first.rev); // editó sobre la versión vieja
    assert.equal(res.status, 409);
    const body = await res.json() as { conflict: boolean; project: { parts: { id: string }[] } };
    assert.equal(body.conflict, true);
    assert.deepEqual(body.project.parts.map((p) => p.id), ['X1']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')).parts.length, 1, 'el archivo conserva el cambio del agente');
    // con la rev actual sí guarda; sin rev (clientes antiguos) también
    const cur = await (await fetch(`${base}/api/project`)).json() as { rev: number };
    assert.equal((await put(base, mine, cur.rev)).status, 200);
    assert.equal((await put(base, mine)).status, 200);
  });
});

test('SSE /api/events: avisa en menos de 1 s cuando el agente cambia project.json o su actividad', async () => {
  await withServer(async (base, dir) => {
    const store = createStore(dir);
    store.readProject();
    const ctl = new AbortController();
    const res = await fetch(`${base}/api/events`, { signal: ctl.signal });
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const next = async (ms: number) => {
      const t0 = Date.now();
      const n = buf.split('\n\n').length;
      while (buf.split('\n\n').length === n) {
        const left = ms - (Date.now() - t0);
        if (left <= 0) throw new Error('no llegó el evento a tiempo');
        const r = await Promise.race([reader.read(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('no llegó el evento a tiempo')), left))]);
        buf += dec.decode(r.value);
      }
      return Date.now() - t0;
    };
    await next(1000); // saludo inicial con la rev
    const wait1 = next(1000);
    store.updateProject((p) => { p.name = 'cambiado por el agente'; });
    assert.ok(await wait1 < 1000);
    const wait2 = next(1000);
    store.logActivity({ tool: 'add_part', mode: 'write', ok: true, message: 'Pieza P1' });
    assert.ok(await wait2 < 1000);
    const act = await (await fetch(`${base}/api/actividad`)).json() as { items: { tool: string }[] };
    assert.equal(act.items.at(-1)?.tool, 'add_part');
    ctl.abort();
  });
});

test('/api/mcp-info y mcpCommands: comando con las rutas de la instalación', async () => {
  await withServer(async (base) => {
    const info = await (await fetch(`${base}/api/mcp-info`)).json() as { claudeCode: string; json: string };
    assert.match(info.claudeCode, /^claude mcp add --env .* mueblecad -- /);
    assert.ok(info.claudeCode.includes('MuebleCAD.exe') && info.claudeCode.includes('mcp.cjs') && info.claudeCode.includes('ELECTRON_RUN_AS_NODE=1'));
    const cfg = JSON.parse(info.json) as { mcpServers: { mueblecad: { env: Record<string, string> } } };
    assert.equal(cfg.mcpServers.mueblecad.env.MUEBLECAD_DATA, 'C:\\Datos');
  });
  const posix = { command: '/Apps/Mi App/MuebleCAD', args: ["/Datos/o'k/mcp.cjs"], env: { MUEBLECAD_DATA: "/Datos/o'k" } };
  assert.equal(mcpCommands(posix, 'linux').claudeCode, "claude mcp add --env 'MUEBLECAD_DATA=/Datos/o'\\''k' --transport stdio mueblecad -- '/Apps/Mi App/MuebleCAD' '/Datos/o'\\''k/mcp.cjs'");
  const win = { command: 'C:\\A B\\M.exe', args: ['C:\\D\\mcp.cjs'], env: { MUEBLECAD_DATA: 'C:\\D' } };
  assert.equal(mcpCommands(win, 'win32').claudeCode, 'claude mcp add --env "MUEBLECAD_DATA=C:\\D" --transport stdio mueblecad -- "C:\\A B\\M.exe" "C:\\D\\mcp.cjs"');
});

test('todas las rutas de la API rechazan Host y Origin ajenos y no se guardan en caché', async () => {
  // las rutas salen del propio api.cjs: una nueva queda cubierta sola
  const src = fs.readFileSync(path.join(import.meta.dirname, 'api.cjs'), 'utf8');
  const routes = new Set([...src.matchAll(/'(\/api\/[a-z0-9/-]+)'/g)].map((m) => m[1].endsWith('/') ? m[1] + 'x.png' : m[1]));
  for (const r of ['/api/cut-templates/p-1', '/api/texturas/t1', '/api/no-existe']) routes.add(r);
  for (const r of ['/api/project', '/api/cut-profiles', '/api/cut-templates', '/api/export-file', '/api/export-orders', '/api/dwg', '/api/mcp-http', '/api/mcp-http/token', '/api/events']) assert.ok(routes.has(r), r);
  await withServer(async (base, dir) => {
    const port = Number(new URL(base).port), before = fs.readdirSync(dir, { recursive: true }).sort();
    const send = (method: string, url: string, headers: Record<string, string>) => new Promise<http.IncomingMessage>((ok, no) => {
      const q = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (r) => { r.resume(); ok(r); });
      q.on('error', no); q.end(method === 'GET' || method === 'DELETE' ? undefined : '{}');
    });
    for (const url of routes) for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      for (const headers of [{ host: 'malo.example' }, { host: `127.0.0.1.malo.example:${port}` }, { origin: 'https://malo.example' }, { origin: 'null' }, { origin: `http://127.0.0.1:${port + 1}` }] as Record<string, string>[]) {
        const r = await send(method, url, { 'x-mueblecad': '1', ...headers });
        assert.equal(r.statusCode, 403, `${method} ${url} ${JSON.stringify(headers)}`);
        assert.equal(r.headers['cache-control'], 'no-store');
        assert.ok(!Object.keys(r.headers).some((k) => k.startsWith('access-control-')));
      }
    }
    assert.deepEqual(fs.readdirSync(dir, { recursive: true }).sort(), before, 'nada se escribió');
    for (const url of ['/api/project', '/api/projects', '/api/templates', '/api/cut-profiles', '/api/cut-templates', '/api/export-orders', '/api/dwg', '/api/mcp-info']) {
      const r = await send('GET', url, {});
      assert.deepEqual([r.statusCode, r.headers['cache-control']], [200, 'no-store'], url);
    }
  });
});
