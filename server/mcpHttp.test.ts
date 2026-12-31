import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import httpConfig from './mcpHttpConfig.cjs';
import { clientConfigs, TOKEN_MARK } from './mcpCommand.cjs';
import { startMcpHttp } from './mcpHttp';

const root = path.resolve(import.meta.dirname, '..');
const tsx = (f: string) => path.join(root, 'node_modules', 'tsx', 'dist', f);
const mcpTs = path.join(root, 'server', 'mcp.ts');
const createApi = createRequire(import.meta.url)('./api.cjs');

interface Status { state: string; error: string | null; suggestion: number | null; port: number; url: string; autoStart: boolean; hasToken: boolean; connected: number; clients: { name: string }[] }
type Res = { status: number; headers: http.IncomingHttpHeaders; body: string };

/** Petición cruda: permite falsear Host y Origin, cosa que fetch no deja. */
const raw = (port: number, method: string, url: string, headers: Record<string, string> = {}, body?: string | Buffer) => new Promise<Res>((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
    let data = '';
    res.on('data', (c) => { data += c; }).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: data }));
  });
  req.on('error', reject);
  req.end(body);
});
const freePort = () => new Promise<number>((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as net.AddressInfo; s.close(() => resolve(port)); }); });
const connect = async (url: string, token: string, name = 'prueba') => {
  const client = new Client({ name, version: '1.2.3' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  return client;
};
const until = async (ok: () => boolean | Promise<boolean>, what: string, ms = 10_000) => {
  for (const t0 = Date.now(); !(await ok());) { if (Date.now() - t0 > ms) throw new Error(`no ocurrió a tiempo: ${what}`); await new Promise((r) => setTimeout(r, 50)); }
};
const INIT = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } });
const JSON_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };

/** Servidor HTTP en este mismo proceso con una sola herramienta: basta para probar el acceso. */
async function withHttp(fn: (s: Awaited<ReturnType<typeof startMcpHttp>>, token: string) => Promise<void>, maxBody?: number) {
  const token = httpConfig.newToken();
  const s = await startMcpHttp({
    port: await freePort(), token, maxBody,
    createServer: () => { const m = new McpServer({ name: 'mini', version: '1' }); m.registerTool('hola', { description: 'x' }, async () => ({ content: [{ type: 'text', text: 'hola' }] })); return m; },
  });
  try { await fn(s, token); } finally { await s.close(); }
}

/** API de la app con el proceso real del MCP por HTTP (server/mcp.ts --http). */
async function withApp(fn: (a: { port: number; dir: string; post: (body: object, headers?: Record<string, string>) => Promise<Status & { error: string }>; token: () => Promise<string>; api: { mcpHttp: { dispose(): void } } }) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-http-'));
  const env = { MUEBLECAD_DATA: dir };
  const api = createApi(dir, {
    mcpLaunch: () => ({ command: process.execPath, args: [mcpTs], env }),
    mcpHttpLaunch: () => ({ command: process.execPath, args: ['--import', pathToFileURL(tsx('loader.mjs')).href, mcpTs, '--http'], env }),
  });
  const server = http.createServer(async (req, res) => { if (!(await api(req, res))) { res.statusCode = 404; res.end(); } });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as net.AddressInfo;
  const send = async (url: string, body: object) => JSON.parse((await raw(port, 'POST', url, { 'x-mueblecad': '1' }, JSON.stringify(body))).body);
  try { await fn({ port, dir, api, post: (b) => send('/api/mcp-http', b), token: async () => (await send('/api/mcp-http/token', {})).token }); } finally {
    await send('/api/mcp-http', { action: 'stop' }).catch(() => {});
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('MCP HTTP: sin token, con token equivocado o con otro esquema responde 401 y no abre sesión', async () => {
  await withHttp(async (s, token) => {
    for (const auth of [undefined, 'Bearer', 'Bearer x', `Bearer ${token}x`, `Bearer ${token.slice(0, -1)}`, `Basic ${token}`, token]) {
      const r = await raw(s.port, 'POST', '/mcp', { ...JSON_HEADERS, ...(auth && { authorization: auth }) }, INIT);
      assert.equal(r.status, 401, String(auth));
      assert.ok(!r.body.includes(token));
    }
    assert.equal((await raw(s.port, 'POST', `/mcp?token=${token}`, JSON_HEADERS, INIT)).status, 401, 'el token no se acepta en la URL');
    assert.equal(s.clients().length, 0);
    assert.equal((await raw(s.port, 'POST', '/mcp', { ...JSON_HEADERS, authorization: `Bearer ${token}` }, INIT)).status, 200);
    assert.equal(s.clients().length, 1);
  });
});

test('MCP HTTP: Host u Origin ajenos se rechazan aunque el token sea bueno, y no hay CORS', async () => {
  await withHttp(async (s, token) => {
    const h = { ...JSON_HEADERS, authorization: `Bearer ${token}` };
    for (const host of ['malo.example', `malo.example:${s.port}`, '127.0.0.1', `127.0.0.1:${s.port + 1}`, `127.0.0.1.malo.example:${s.port}`]) {
      assert.equal((await raw(s.port, 'POST', '/mcp', { ...h, host }, INIT)).status, 403, host);
    }
    for (const origin of ['https://malo.example', 'null', `http://127.0.0.1:${s.port + 1}`, `https://127.0.0.1:${s.port}`]) {
      assert.equal((await raw(s.port, 'POST', '/mcp', { ...h, origin }, INIT)).status, 403, origin);
    }
    assert.equal((await raw(s.port, 'POST', '/mcp', { ...h, host: `localhost:${s.port}` }, INIT)).status, 200);
    const pre = await raw(s.port, 'OPTIONS', '/mcp', { origin: 'https://malo.example', 'access-control-request-method': 'POST' });
    assert.equal(pre.status, 403);
    assert.ok(!Object.keys(pre.headers).some((k) => k.startsWith('access-control-')));
  });
});

test('MCP HTTP: límite de tamaño, ruta, método y sesión desconocida', async () => {
  await withHttp(async (s, token) => {
    const h = { ...JSON_HEADERS, authorization: `Bearer ${token}` };
    assert.equal((await raw(s.port, 'POST', '/mcp', { ...h, 'content-length': '5000' }, Buffer.alloc(5000, 32))).status, 413);
    assert.equal((await raw(s.port, 'POST', '/mcp', { ...h, 'transfer-encoding': 'chunked' }, Buffer.alloc(5000, 32))).status, 413, 'sin content-length también');
    assert.equal((await raw(s.port, 'GET', '/', h)).status, 404);
    assert.equal((await raw(s.port, 'PUT', '/mcp', h)).status, 405);
    assert.equal((await raw(s.port, 'POST', '/mcp', { ...h, 'mcp-session-id': 'no-existe' }, INIT)).status, 404);
    assert.equal((await raw(s.port, 'POST', '/mcp', h, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).status, 400, 'sin initialize no hay sesión');
    assert.equal(s.clients().length, 0);
  }, 1000);
});

test('MCP HTTP: escucha solo en 127.0.0.1; varios clientes a la vez; cambiar el token cierra sus sesiones', async () => {
  await withHttp(async (s, token) => {
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    if (lan) await assert.rejects(new Promise((ok, no) => { const c = net.connect({ host: lan, port: s.port, timeout: 1500 }, () => { c.destroy(); ok(null); }); c.on('error', no); c.on('timeout', () => { c.destroy(); no(new Error('sin respuesta')); }); }));
    const a = await connect(s.url, token, 'uno'), b = await connect(s.url, token, 'dos');
    assert.deepEqual(s.clients().map((c) => c.name).sort(), ['dos', 'uno']);
    assert.equal((await a.callTool({ name: 'hola' }) as { content: { text: string }[] }).content[0].text, 'hola');
    const other = httpConfig.newToken();
    await s.setToken(other);
    assert.equal(s.clients().length, 0);
    await assert.rejects(b.callTool({ name: 'hola' }));
    const c = await connect(s.url, other);
    await Promise.allSettled([a.close(), b.close(), c.close()]);
  });
});

test('App: apagado por omisión; el token solo sale con la cabecera de la app y desde un origen local', { timeout: 60_000 }, async () => {
  await withApp(async ({ port, dir }) => {
    const st = JSON.parse((await raw(port, 'GET', '/api/mcp-http')).body) as Status;
    assert.deepEqual([st.state, st.autoStart, st.hasToken], ['off', false, false]);
    assert.ok(!fs.existsSync(path.join(dir, httpConfig.CONFIG_NAME)), 'mirar el estado no crea nada');
    const h = { 'x-mueblecad': '1' };
    assert.equal((await raw(port, 'POST', '/api/mcp-http/token', {})).status, 403);
    assert.equal((await raw(port, 'GET', '/api/mcp-http/token', h)).status, 404);
    // otra web (Origin) y DNS rebinding (Host): ni el token ni ningún otro endpoint
    for (const url of ['/api/mcp-http/token', '/api/mcp-http', '/api/mcp-info', '/api/project', '/api/projects', '/api/events', '/api/actividad', '/api/texturas', '/api/export-orders']) {
      for (const bad of <Record<string, string>[]>[{ host: 'malo.example' }, { host: `malo.example:${port}` }, { origin: 'https://malo.example' }, { origin: 'null' }]) {
        for (const method of ['GET', 'POST', 'PUT']) {
          const r = await raw(port, method, url, { ...h, ...bad });
          assert.equal(r.status, 403, `${method} ${url} ${JSON.stringify(bad)}`);
          assert.ok(!Object.keys(r.headers).some((k) => k.startsWith('access-control-')));
        }
      }
    }
  });
});

test('App: encender, llamar herramientas por HTTP, paridad con stdio, aviso en vivo, regenerar, puerto ocupado y apagado limpio', { timeout: 120_000 }, async () => {
  await withApp(async ({ port, dir, post, token, api }) => {
    const p1 = await freePort();
    assert.equal((await post({ action: 'config', port: 80 })).error, 'El puerto debe ser un número entre 1024 y 65535.');
    await post({ action: 'config', port: p1 });
    let st = await post({ action: 'start' });
    assert.deepEqual([st.state, st.port, st.url], ['on', p1, `http://127.0.0.1:${p1}/mcp`], String(st.error));
    const t1 = await token();
    assert.ok(httpConfig.validToken(t1));
    const status = async () => JSON.parse((await raw(port, 'GET', '/api/mcp-http')).body) as Status;
    for (const u of ['/api/mcp-http', '/api/mcp-info']) assert.ok(!(await raw(port, 'GET', u)).body.includes(t1), `${u} no lleva el token`);

    // paridad exacta: nombres, descripciones, parámetros y anotaciones
    const client = await connect(st.url, t1, 'gemini-prueba');
    const stdio = new Client({ name: 'stdio', version: '1' });
    await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [tsx('cli.mjs'), mcpTs], env: { ...(process.env as Record<string, string>), MUEBLECAD_DATA: dir }, stderr: 'pipe' }));
    const viaStdio = (await stdio.listTools()).tools;
    assert.ok(viaStdio.length > 50);
    const names = viaStdio.map((t) => t.name);
    assert.equal(new Set(names).size, names.length, 'sin nombres repetidos');
    for (const n of ['get_cut_settings', 'set_cut_settings', 'set_material_sheets', 'set_part_cut', 'get_cut_rows', 'get_cut_report', 'split_part', 'apply_cut_profile', 'cut_profile', 'list_cut_templates', 'preview_cut_export', 'export_cut_list', 'list_formats', 'import_file', 'find_boards', 'convert_boards', 'export_model', 'export_drawing', 'export_mcad', 'import_mcad']) assert.ok(names.includes(n), n);
    assert.deepEqual((await client.listTools()).tools, viaStdio);
    await stdio.close();
    await until(async () => { const s = await status(); return s.connected === 1 && s.clients[0].name === 'gemini-prueba'; }, 'cliente visible en el estado');

    // un cambio hecho por HTTP llega por SSE a la app y queda en el proyecto que ella lee
    const ctl = new AbortController();
    const reader = (await fetch(`http://127.0.0.1:${port}/api/events`, { signal: ctl.signal })).body!.getReader();
    await reader.read();
    const r = await client.callTool({ name: 'add_part', arguments: { name: 'por-http', material: 'mel18', size: [400, 18, 300], position: [0, 0, 0] } }) as { isError?: boolean };
    assert.ok(!r.isError, JSON.stringify(r));
    let seen = '';
    await Promise.race([(async () => { while (!seen.includes('"rev"')) seen += new TextDecoder().decode((await reader.read()).value); })(), new Promise((_, no) => setTimeout(() => no(new Error('sin aviso SSE')), 3000))]);
    ctl.abort();
    const project = JSON.parse((await raw(port, 'GET', '/api/project')).body) as { project: { parts: { name: string }[] } };
    assert.ok(project.project.parts.some((x) => x.name === 'por-http'));
    assert.ok(!fs.readFileSync(path.join(dir, 'actividad.json'), 'utf8').includes(t1));

    // regenerar: el token viejo deja de valer al instante
    await post({ action: 'regenerate' });
    const t2 = await token();
    assert.notEqual(t1, t2);
    const auth = (t: string) => raw(p1, 'POST', '/mcp', { ...JSON_HEADERS, authorization: `Bearer ${t}` }, INIT);
    assert.equal((await auth(t1)).status, 401);
    assert.equal((await auth(t2)).status, 200);
    await client.close().catch(() => {});

    // puerto ocupado: error claro, un puerto alternativo y nada a medias
    const busy = net.createServer();
    await new Promise<void>((ok) => busy.listen(0, '0.0.0.0', ok));
    const p2 = (busy.address() as net.AddressInfo).port;
    st = await post({ action: 'config', port: p2 });
    assert.equal(st.state, 'error');
    assert.match(st.error, /ocupado/);
    assert.ok(st.suggestion && st.suggestion !== p2);
    await until(async () => auth(t2).then(() => false, () => true), 'el puerto anterior quedó libre');
    busy.close();

    // apagar: el puerto deja de responder y se puede volver a encender
    await post({ action: 'config', port: p1 });
    assert.equal((await post({ action: 'start' })).state, 'on');
    assert.equal((await post({ action: 'stop' })).state, 'off');
    await assert.rejects(auth(t2));
    // cierre de la app: basta con perder el canal
    assert.equal((await post({ action: 'start' })).state, 'on');
    api.mcpHttp.dispose();
    await until(async () => auth(t2).then(() => false, () => true), 'el proceso se cerró con la app');
  });
});

test('Configuración ilegible o manipulada: valores por omisión y nunca un token débil', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-cfg-')), 'c.json');
  assert.deepEqual(httpConfig.readConfig(file), { port: httpConfig.DEFAULT_PORT, autoStart: false, token: null });
  fs.writeFileSync(file, '{"port":80,"autoStart":"si","token":"corto"}');
  assert.deepEqual(httpConfig.readConfig(file), { port: httpConfig.DEFAULT_PORT, autoStart: false, token: null });
  assert.notEqual(httpConfig.newToken(), httpConfig.newToken());
});

test('Configuración por cliente: rutas reales, formato de cada uno y token solo como marca', () => {
  const launch = { command: 'C:\\Apps\\Mueble CAD.exe', args: ['C:\\Datos\\mcp.cjs'], env: { MUEBLECAD_DATA: 'C:\\Datos', ELECTRON_RUN_AS_NODE: '1' } };
  const url = 'http://127.0.0.1:28417/mcp';
  const list = clientConfigs(launch, url, 'win32', 'C:\\Users\\ana', 'C:\\Users\\ana\\AppData\\Roaming');
  const block = (id: string, mode: string) => list.find((c) => c.id === id)!.blocks.find((b) => b.mode === mode)!;
  const entry = (id: string, mode: string) => JSON.parse(block(id, mode).text).mcpServers.mueblecad;
  const headers = { Authorization: `Bearer ${TOKEN_MARK}` };
  assert.equal(block('claude-desktop', 'stdio').file, 'C:\\Users\\ana\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
  assert.equal(block('antigravity', 'stdio').file, 'C:\\Users\\ana\\.gemini\\config\\mcp_config.json');
  assert.deepEqual(entry('antigravity', 'stdio'), launch);
  assert.equal(block('antigravity', 'http'), undefined, 'no está confirmado que acepte http://127.0.0.1');
  assert.match(list.find((c) => c.id === 'gemini-cli')!.intro, /Google One.*Antigravity/);
  for (const [id, dir] of [['antigravity', '.gemini\\config'], ['gemini-cli', '.gemini'], ['codex', '.codex'], ['vscode', '.copilot']]) {
    for (const b of list.find((c) => c.id === id)!.blocks) assert.ok(b.note!.includes('crea dentro la carpeta ' + dir + ' si falta') && b.note!.includes(path.win32.basename(b.file!)), id + ': explica cómo crear el archivo');
  }
  assert.equal(block('gemini-cli', 'http').file, 'C:\\Users\\ana\\.gemini\\settings.json');
  assert.deepEqual(entry('gemini-cli', 'stdio'), launch);
  assert.deepEqual(entry('gemini-cli', 'http'), { httpUrl: url, headers });
  assert.deepEqual(list.map((c) => c.id), ['claude-code', 'claude-desktop', 'antigravity', 'gemini-cli', 'codex', 'vscode', 'otro'], 'solo clientes con formato confirmado en su documentación oficial');
  assert.deepEqual(entry('vscode', 'http'), { type: 'http', url, headers, tools: ['*'] });
  assert.equal(block('claude-code', 'http').text, `claude mcp add --transport http mueblecad ${url} --header "Authorization: Bearer ${TOKEN_MARK}"`);
  assert.match(block('codex', 'stdio').text, /^\[mcp_servers\.mueblecad\]\ncommand = "C:\\\\Apps\\\\Mueble CAD\.exe"\nargs = \["C:\\\\Datos\\\\mcp\.cjs"\]\n\n\[mcp_servers\.mueblecad\.env\]\n/);
  assert.match(block('codex', 'http').text, /http_headers = \{ "Authorization" = "Bearer /);
  assert.ok(clientConfigs(launch, null).every((c) => c.blocks.every((b) => b.mode === 'stdio')));
});
