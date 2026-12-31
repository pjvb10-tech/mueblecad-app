import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { BD } from './servidor/bd';
import { destinoDe, esDocumento, leerDocumento, redireccionRegistrada } from './servidor/clientes';
import { LIMITES } from './servidor/limites';
import type { Opciones } from './servidor/opciones';
import { abrirBase, autorizar, conectar, levantar, llamarMcp, Navegador, pedirToken, pkce, registrar, vaciar, VUELTA, type Servidor } from './pruebas';

let bd: BD, s: Servidor, n: Navegador;
/** Documentos de cliente como los que publican Claude y ChatGPT. */
const DOCS: Record<string, unknown> = {
  'https://claude.ai/oauth/mcp-oauth-client-metadata': { client_name: 'Claude', redirect_uris: [VUELTA.claude], token_endpoint_auth_method: 'none' },
  'https://claude.ai/oauth/claude-code-client-metadata': { client_name: 'Claude Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' },
  'https://chatgpt.com/oauth/client.json': { client_name: 'ChatGPT', redirect_uris: [VUELTA.chatgpt], token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'] },
};
let leidos: string[] = [];
const buscar = (async (u: string, o: RequestInit) => {
  leidos.push(String(u));
  assert.equal(o.redirect, 'error');
  assert.ok(o.signal);
  return DOCS[u] ? Response.json({ client_id: u, ...DOCS[u] as object }) : new Response('no', { status: 404 });
}) as unknown as Opciones['buscar'];

before(async () => { bd = await abrirBase(); s = await levantar(bd, { buscar }); });
after(async () => { await s.cerrar(); await bd.cerrar(); });
beforeEach(async () => { await vaciar(bd); s.cambiar({ buscar }); leidos = []; n = await new Navegador(s.url).entrarConClave(bd, 'ana'); });

const consulta = (c: { client_id: string }, redirect_uri: string, reto: string, mas: Record<string, string> = {}) => ({ response_type: 'code', client_id: c.client_id, redirect_uri, code_challenge: reto, code_challenge_method: 'S256', state: 'e1', resource: `${s.url}/mcp`, scope: 'proyectos:leer proyectos:escribir offline_access', ...mas });

test('metadatos: 401 con resource_metadata, recurso, servidor de autorización y CORS', async () => {
  const r = await llamarMcp(s.url, null, 'initialize');
  assert.equal(r.estado, 401);
  const w = r.r.headers.get('www-authenticate')!, prm = /resource_metadata="([^"]+)"/.exec(w)![1];
  assert.ok(!w.includes('invalid_token'));
  const d = await (await fetch(prm)).json() as any;
  assert.deepEqual([d.resource, d.authorization_servers], [`${s.url}/mcp`, [s.url]]);
  assert.ok(!d.scopes_supported.includes('offline_access'));
  const a = await fetch(`${s.url}/.well-known/oauth-authorization-server`), m = await a.json() as any;
  assert.equal(a.headers.get('access-control-allow-origin'), '*');
  assert.match(a.headers.get('cache-control')!, /private/);
  assert.equal(m.issuer, s.url);
  assert.deepEqual([m.code_challenge_methods_supported, m.client_id_metadata_document_supported, m.authorization_response_iss_parameter_supported], [['S256'], true, true]);
  assert.ok(m.registration_endpoint && m.scopes_supported.includes('offline_access'));
  for (const p of ['/mcp', '/oauth/token', '/oauth/registro', '/.well-known/oauth-authorization-server']) assert.equal((await fetch(s.url + p, { method: 'OPTIONS' })).status, 204);
  const con = await fetch(`${s.url}/mcp?access_token=mca_${'a'.repeat(43)}`, { method: 'POST' });
  assert.equal(con.status, 401, 'el token solo se acepta en la cabecera');
});

test('direcciones de vuelta: solo Claude, ChatGPT, Gemini y el propio equipo', async () => {
  for (const [u, d] of [[VUELTA.claude, 'claude'], ['https://claude.com/api/mcp/auth_callback', 'claude'], [VUELTA.chatgpt, 'chatgpt'], ['https://chatgpt.com/connector/oauth/abc-123', 'chatgpt'], [VUELTA.gemini, 'gemini'], ['https://oauth-redirect-sandbox.googleusercontent.com/a/x', 'gemini'], ['http://localhost:8123/callback', 'local'], ['http://[::1]:9/cb', 'local']] as const) assert.equal(destinoDe(u), d, u);
  for (const u of ['https://malo.test/api/mcp/auth_callback', 'https://claude.ai.malo.test/api/mcp/auth_callback', 'https://claude.ai/api/mcp/auth_callback?x=1', 'https://claude.ai/otra', 'http://claude.ai/api/mcp/auth_callback', 'https://claude.ai:444/api/mcp/auth_callback', 'https://u@claude.ai/api/mcp/auth_callback', 'https://chatgpt.com/connector/oauth/../../x', 'https://chatgpt.com/connector/oauth/a/b', 'http://localhost.malo.test/cb', 'http://localhost:80@malo.test/', 'https://localhost/cb', 'http://10.0.0.1/cb', 'http://localhost/cb#x', 'javascript:alert(1)', 'https://oauth-redirect.googleusercontent.com/r/../x', 'https://oauth-redirect.googleusercontent.com/otra/x', 5, null]) assert.equal(destinoDe(u), null, String(u));
  assert.ok(redireccionRegistrada('http://127.0.0.1:5555/callback', ['http://127.0.0.1/callback']));
  assert.ok(!redireccionRegistrada('http://127.0.0.1:5555/otra', ['http://127.0.0.1/callback']));
  assert.ok(!redireccionRegistrada('http://localhost:5555/callback', ['http://127.0.0.1/callback']));
  assert.ok(!redireccionRegistrada(VUELTA.gemini + '2', [VUELTA.gemini]));
  const r = await fetch(`${s.url}/oauth/registro`, { method: 'POST', body: JSON.stringify({ redirect_uris: [VUELTA.claude, 'https://malo.test/cb'] }) });
  assert.equal(r.status, 400);
  assert.equal((await r.json() as any).error, 'invalid_redirect_uri');
});

test('documentos de cliente: sin SSRF, sin redirecciones, con tope de tamaño y validados', async () => {
  for (const u of ['http://claude.ai/x', 'https://malo.test/x', 'https://claude.ai.malo.test/x', 'https://claude.ai:8443/x', 'https://claude.ai@malo.test/x', 'https://127.0.0.1/x', 'https://169.254.169.254/latest', 'https://claude.ai/', 'https://claude.ai/a/../b', 'https://claude.ai/x?u=http://10.0.0.1', 'https://CLAUDE.ai/x', 'file:///etc/passwd']) {
    assert.equal(esDocumento(u), false, u);
    assert.equal(await leerDocumento(u, buscar), null);
  }
  assert.deepEqual(leidos, []);
  const id = 'https://claude.ai/doc', leer = (r: () => Response) => leerDocumento(id, (async () => r()) as unknown as typeof fetch);
  const bueno = { client_id: id, client_name: 'X<script>', redirect_uris: [VUELTA.claude, 'https://malo.test/'], token_endpoint_auth_method: 'none' };
  assert.deepEqual(await leer(() => Response.json(bueno)), { id, nombre: 'X script', redirecciones: [VUELTA.claude] });
  for (const malo of [() => Response.json({ ...bueno, client_id: 'https://claude.ai/otro' }), () => Response.json({ ...bueno, redirect_uris: ['https://malo.test/'] }), () => Response.json({ ...bueno, token_endpoint_auth_method: 'private_key_jwt' }), () => new Response('x'.repeat(20_000), { headers: { 'content-type': 'application/json' } }), () => new Response(JSON.stringify(bueno), { headers: { 'content-type': 'text/html' } }), () => { throw new TypeError('redirect'); }]) assert.equal(await leer(malo), null);
  // por la ruta pública tampoco se lee nada fuera de la lista
  const r = await n.pedir('GET', `/api/autorizar?${new URLSearchParams(consulta({ client_id: 'https://169.254.169.254/x' }, VUELTA.claude, pkce().reto))}`);
  assert.equal(r.estado, 400);
  assert.deepEqual(leidos, []);
});

/** Conecta con el cliente oficial del SDK, haciendo de navegador en la autorización. */
async function conSdk(vuelta: string, documento?: string, meta = {}) {
  let info: any, tokens: any, verificador = '', destino: URL | undefined;
  const p: OAuthClientProvider = {
    redirectUrl: vuelta, clientMetadataUrl: documento,
    clientMetadata: { client_name: 'SDK', redirect_uris: [vuelta], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'proyectos:leer proyectos:escribir offline_access', ...meta },
    clientInformation: () => info, saveClientInformation: (i) => { info = i; }, tokens: () => tokens, saveTokens: (t) => { tokens = t; },
    redirectToAuthorization: (u) => { destino = u; }, saveCodeVerifier: (v) => { verificador = v; }, codeVerifier: () => verificador,
  };
  const url = new URL(`${s.url}/mcp`), t1 = new StreamableHTTPClientTransport(url, { authProvider: p });
  await assert.rejects(new Client({ name: 'prueba', version: '1' }).connect(t1), UnauthorizedError);
  assert.equal(destino!.pathname, '/autorizar');
  assert.equal(destino!.searchParams.get('resource'), url.href);
  const v = await autorizar(n, Object.fromEntries(destino!.searchParams));
  assert.equal(v.origin + v.pathname, vuelta);
  assert.equal(v.searchParams.get('iss'), s.url);
  await t1.finishAuth(v.searchParams.get('code')!);
  const c = new Client({ name: 'prueba', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(url, { authProvider: p }));
  return { c, info: () => info, tokens: () => tokens, p };
}

test('cliente oficial del SDK de punta a punta: registro dinámico con los tres destinos y documentos de cliente', async () => {
  for (const [vuelta, doc, meta] of [
    [VUELTA.claude], [VUELTA.gemini, undefined, { token_endpoint_auth_method: 'client_secret_post' }], [VUELTA.chatgpt, undefined, { token_endpoint_auth_method: 'client_secret_basic' }], [VUELTA.local],
    [VUELTA.claude, 'https://claude.ai/oauth/mcp-oauth-client-metadata'], [VUELTA.chatgpt, 'https://chatgpt.com/oauth/client.json'], ['http://localhost:51234/callback', 'https://claude.ai/oauth/claude-code-client-metadata'],
  ] as [string, string?, object?][]) {
    const x = await conSdk(vuelta, doc, meta);
    assert.equal(x.info().client_id.startsWith('https://'), !!doc);
    if (doc) assert.equal(x.info().client_id, doc);
    assert.equal(!!x.info().client_secret, !!meta);
    const { tools } = await x.c.listTools();
    assert.ok(tools.length >= 25 && tools.length <= 45, String(tools.length));
    const r = await x.c.callTool({ name: 'list_projects', arguments: {} }) as any;
    assert.match(r.content[0].text, /"maximo":10/);
    // con el token de acceso perdido, el SDK refresca solo
    const antes = x.tokens().refresh_token;
    x.p.saveTokens({ ...x.tokens(), access_token: `mca_${'x'.repeat(43)}` });
    await x.c.listTools();
    assert.equal(x.tokens().refresh_token === antes, vuelta === VUELTA.gemini, 'solo Gemini conserva el mismo refresco');
    await x.c.close();
  }
  const { agentes } = (await n.pedir('GET', '/api/agentes')).j;
  assert.deepEqual([...new Set(agentes.map((a: any) => a.destino))].sort(), ['ChatGPT', 'Claude', 'Gemini', 'Un programa de este equipo']);
});

test('pantalla de autorización: exige sesión, ficha y sitio propio; describe al destino real y no redirige a quien no corresponde', async () => {
  const c = await registrar(s.url, [VUELTA.local], { client_name: 'Claude <b>oficial</b>' }), q = consulta(c, VUELTA.local, pkce().reto), dir = `/api/autorizar?${new URLSearchParams(q)}`;
  assert.equal((await new Navegador(s.url).pedir('GET', dir)).estado, 401);
  const d = (await n.pedir('GET', dir)).j;
  assert.deepEqual(d.solicitud, { destino: 'Un programa de este equipo', tipo: 'local', nombre: 'Claude b oficial b', vuelve: '127.0.0.1:43111', puedeEscribir: true });
  const cuerpo = { consulta: new URLSearchParams(q).toString(), aceptar: true };
  assert.equal((await n.pedir('POST', '/api/autorizar', cuerpo, { 'x-csrf': 'x' })).estado, 403);
  assert.equal((await n.pedir('POST', '/api/autorizar', cuerpo, { origin: 'https://malo.test' })).estado, 403);
  // cliente desconocido o dirección ajena: se informa, sin dirección a la que ir
  for (const mal of [{ client_id: 'mc_nadie' }, { redirect_uri: 'https://malo.test/cb' }, { redirect_uri: VUELTA.claude }]) {
    const r = await n.pedir('GET', `/api/autorizar?${new URLSearchParams({ ...q, ...mal })}`);
    assert.equal(r.estado, 400);
    assert.equal(r.j.url, undefined);
  }
  // los demás errores vuelven al cliente, con iss y state
  for (const [mal, error] of [[{ code_challenge_method: 'plain' }, 'invalid_request'], [{ code_challenge: 'corto' }, 'invalid_request'], [{ response_type: 'token' }, 'unsupported_response_type'], [{ resource: 'https://otro.test/mcp' }, 'invalid_target'], [{ resource: `${s.url}/mcp/` }, 'invalid_target'], [{ scope: 'otra' }, 'invalid_scope']] as const) {
    const u = new URL((await n.pedir('GET', `/api/autorizar?${new URLSearchParams({ ...q, ...mal })}`)).j.url);
    assert.deepEqual([u.searchParams.get('error'), u.searchParams.get('iss'), u.searchParams.get('state')], [error, s.url, 'e1']);
  }
  const no = await autorizar(n, q, { aceptar: false });
  assert.deepEqual([no.searchParams.get('error'), no.searchParams.get('code'), no.searchParams.get('iss')], ['access_denied', null, s.url]);
});

test('código: PKCE, un solo uso, cliente y dirección exactos; reutilizarlo corta la conexión', async () => {
  const c = await registrar(s.url, [VUELTA.claude]), otro = await registrar(s.url, [VUELTA.claude]);
  const nuevo = async () => { const k = pkce(), v = await autorizar(n, consulta(c, VUELTA.claude, k.reto)); return { grant_type: 'authorization_code', client_id: c.client_id as string, redirect_uri: VUELTA.claude, code: v.searchParams.get('code')!, code_verifier: k.v, resource: `${s.url}/mcp` }; };
  for (const [mal, error] of [[{ code_verifier: pkce().v }, 'invalid_grant'], [{ redirect_uri: VUELTA.chatgpt }, 'invalid_grant'], [{ client_id: otro.client_id }, 'invalid_grant'], [{ client_id: 'nadie' }, 'invalid_client'], [{ resource: 'https://otro.test/mcp' }, 'invalid_target'], [{ grant_type: 'password' }, 'unsupported_grant_type']] as const) {
    const t = await pedirToken(s.url, { ...await nuevo(), ...mal });
    assert.equal(t.j.error, error, JSON.stringify(mal));
    assert.equal(t.r.headers.get('cache-control'), 'no-store');
  }
  const d = await nuevo(), malo = await pedirToken(s.url, { ...d, code_verifier: pkce().v });
  assert.equal(malo.estado, 400);
  assert.equal((await pedirToken(s.url, d)).j.error, 'invalid_grant', 'un intento fallido gasta el código');
  const e = await nuevo(), ok = await pedirToken(s.url, e);
  assert.equal((await llamarMcp(s.url, ok.j.access_token, 'tools/list')).estado, 200);
  assert.equal((await pedirToken(s.url, e)).j.error, 'invalid_grant');
  assert.equal((await llamarMcp(s.url, ok.j.access_token, 'tools/list')).estado, 401, 'lo emitido con ese código dejó de valer');
  const f = await nuevo();
  await bd.q("update oauth_codigos set caduca = now() - interval '1 second'", []);
  assert.equal((await pedirToken(s.url, f)).j.error, 'invalid_grant');
  // dos canjes a la vez del mismo código: a lo sumo uno responde bien
  const g = await nuevo(), dos = await Promise.all([pedirToken(s.url, g), pedirToken(s.url, g)]);
  assert.ok(dos.filter((x) => x.estado === 200).length <= 1);
});

test('refresco: rota, tolera un reintento inmediato y corta todo si se reutiliza después; Gemini conserva el suyo', async () => {
  const x = await conectar(n), pedir = (refresh_token: string, mas = {}) => pedirToken(s.url, { grant_type: 'refresh_token', client_id: x.cliente, refresh_token, ...mas });
  const a = await pedir(x.refresco);
  assert.equal(a.estado, 200);
  assert.notEqual(a.j.refresh_token, x.refresco);
  assert.equal((await pedir(x.refresco)).estado, 200, 'reintento dentro del margen');
  const menos = await pedir(a.j.refresh_token, { scope: 'proyectos:leer' });
  assert.equal(menos.j.scope, 'proyectos:leer');
  assert.equal((await pedirToken(s.url, { grant_type: 'refresh_token', client_id: (await registrar(s.url, [VUELTA.claude])).client_id, refresh_token: menos.j.refresh_token })).j.error, 'invalid_grant', 'de otro cliente');
  await bd.q("update oauth_tokens set usado = usado - interval '2 minutes' where usado is not null", []);
  assert.equal((await pedir(x.refresco)).j.error, 'invalid_grant');
  assert.equal((await pedir(menos.j.refresh_token)).j.error, 'invalid_grant', 'se cortó la conexión entera');
  assert.equal((await llamarMcp(s.url, menos.j.access_token, 'tools/list')).estado, 401);

  const y = await conectar(n, { vuelta: VUELTA.gemini });
  await bd.q("update oauth_tokens set caduca = now() + interval '1 day' where tipo = 'refresco'", []);
  for (let i = 0; i < 3; i++) assert.equal((await pedirToken(s.url, { grant_type: 'refresh_token', client_id: y.cliente, refresh_token: y.refresco })).j.refresh_token, y.refresco);
  assert.ok((await bd.q("select caduca > now() + interval '50 days' as larga from oauth_tokens where tipo = 'refresco' and conexion_id = (select id from conexiones where destino = 'gemini')", []))[0].larga);
});

test('token de acceso: vencido, de refresco, de otra audiencia, desconectado, revocado y de cuenta suspendida', async () => {
  const estado = async (t: string) => (await llamarMcp(s.url, t, 'tools/list')).estado;
  const x = await conectar(n);
  assert.equal(await estado(x.acceso), 200);
  assert.equal(await estado(x.refresco), 401);
  s.cambiar({ buscar, url: 'https://otra.test' });
  assert.equal(await estado(x.acceso), 401, 'emitido para otro recurso');
  s.cambiar({ buscar });
  await bd.q("update oauth_tokens set caduca = now() - interval '1 second' where tipo = 'acceso'", []);
  const v = await llamarMcp(s.url, x.acceso, 'tools/list');
  assert.equal(v.estado, 401);
  assert.match(v.r.headers.get('www-authenticate')!, /invalid_token/);

  const y = await conectar(n), b = await new Navegador(s.url).entrarConClave(bd, 'beto');
  const { agentes } = (await n.pedir('GET', '/api/agentes')).j, id = agentes.find((a: any) => a.ultimoUso === null).id;
  assert.equal((await b.pedir('DELETE', `/api/agentes/${id}`)).estado, 404, 'otro usuario no lo puede desconectar');
  assert.equal(await estado(y.acceso), 200);
  assert.equal((await n.pedir('DELETE', `/api/agentes/${id}`)).estado, 200);
  assert.equal(await estado(y.acceso), 401);
  assert.equal((await pedirToken(s.url, { grant_type: 'refresh_token', client_id: y.cliente, refresh_token: y.refresco })).j.error, 'invalid_grant');

  const z = await conectar(n);
  assert.equal((await fetch(`${s.url}/oauth/revocar`, { method: 'POST', body: new URLSearchParams({ token: z.refresco, client_id: z.cliente }) })).status, 200);
  assert.equal(await estado(z.acceso), 401);

  const w = await conectar(n);
  await bd.q("update usuarios set suspendido = now() where nombre = 'ana'", []);
  assert.equal(await estado(w.acceso), 401);
  assert.equal((await n.pedir('GET', '/api/proyectos')).estado, 401);
});

test('registro: secreto solo si se pide, comprobado; con límite por dirección; y en la base solo resúmenes', async () => {
  const c = await registrar(s.url, [VUELTA.gemini], { token_endpoint_auth_method: undefined });
  assert.ok(c.client_secret, 'por omisión RFC 7591 es client_secret_basic');
  const k = pkce(), v = await autorizar(n, consulta(c, VUELTA.gemini, k.reto)), datos = { grant_type: 'authorization_code', code: v.searchParams.get('code')!, redirect_uri: VUELTA.gemini, code_verifier: k.v };
  assert.equal((await pedirToken(s.url, { ...datos, client_id: c.client_id })).j.error, 'invalid_client');
  assert.equal((await pedirToken(s.url, { ...datos, client_id: c.client_id, client_secret: 'malo' })).j.error, 'invalid_client');
  const t = await pedirToken(s.url, datos, { authorization: `Basic ${Buffer.from(`${c.client_id}:${c.client_secret}`).toString('base64')}` });
  assert.equal(t.estado, 200);
  const todo = JSON.stringify([await bd.q('select * from oauth_clientes', []), await bd.q('select * from oauth_tokens', []), await bd.q('select * from oauth_codigos', [])]);
  for (const x of [c.client_secret, t.j.access_token, t.j.refresh_token, datos.code]) assert.ok(!todo.includes(x) && !todo.includes(x.slice(4)));
  s.cambiar({ buscar, limites: { ...LIMITES, registrosPorHora: 3 } });
  const rs = await Promise.all(Array.from({ length: 6 }, () => fetch(`${s.url}/oauth/registro`, { method: 'POST', body: JSON.stringify({ redirect_uris: [VUELTA.claude] }) })));
  assert.equal(rs.filter((r) => r.status === 429).length, 4);
});
