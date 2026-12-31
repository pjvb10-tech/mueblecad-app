/** Apoyo de las pruebas de la versión en línea: servidor real por HTTP, cuentas, Google simulado y clientes OAuth. No se publica. */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { serializeMcad } from '../src/core/mcad';
import type { Project } from '../src/core/types';
import { abrirPg, envolverPglite, type BD } from './servidor/bd';
import { nuevaClave } from './servidor/dueno';
import { manejadorCon } from './servidor/funcion';
import { migrar } from './servidor/migrar';
import type { Google, Opciones } from './servidor/opciones';

export const abrirBase = async (): Promise<BD> => {
  const bd = process.env.PRUEBA_PG_URL ? await abrirPg(process.env.PRUEBA_PG_URL) : envolverPglite(await PGlite.create());
  await migrar(bd);
  return bd;
};
export const vaciar = async (bd: BD) => { await bd.q('update avisos_correo set activo = true, ultimo = null, dia = null, enviados = 0, fallo = false', []); for (const t of ['usuarios', 'intentos', 'oauth_clientes', 'google_flujos', 'solicitudes']) await bd.q(`delete from ${t}`, []); };

const escuchar = async (s: http.Server) => { await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok)); return `http://127.0.0.1:${(s.address() as { port: number }).port}`; };
export interface Servidor { url: string; cambiar(op: Partial<Opciones>): void; cerrar(): Promise<void> }
export async function levantar(bd: BD, op: Partial<Opciones> = {}): Promise<Servidor> {
  let m = manejadorCon(bd, op);
  const s = http.createServer((q, r) => void m(q, r));
  const url = await escuchar(s);
  return { url, cambiar: (o) => { m = manejadorCon(bd, o); }, cerrar: () => new Promise((ok) => { s.close(() => ok()); s.closeAllConnections(); }) };
}

export const mcad = (p: Project) => gzipSync(serializeMcad(p));

/** Navegador mínimo: guarda las galletas de un sitio y manda la ficha anti-CSRF. */
export class Navegador {
  galletas = new Map<string, string>();
  csrf = '';
  constructor(readonly url: string) {}
  async pedir(metodo: string, ruta: string, cuerpo?: unknown, cab: Record<string, string> = {}): Promise<{ estado: number; j: any; r: Response; texto: string }> {
    const body = cuerpo === undefined || typeof cuerpo === 'string' ? cuerpo : cuerpo instanceof Uint8Array ? new Uint8Array(cuerpo) : JSON.stringify(cuerpo);
    const r = await fetch(this.url + ruta, { method: metodo, redirect: 'manual', headers: { origin: this.url, 'x-csrf': this.csrf, cookie: [...this.galletas].map(([k, v]) => `${k}=${v}`).join('; '), ...cab }, body: body as BodyInit | undefined });
    for (const g of r.headers.getSetCookie()) { const [, k, v] = /^([^=]+)=([^;]*)/.exec(g)!; if (/Max-Age=0/.test(g)) this.galletas.delete(k); else this.galletas.set(k, v); }
    const texto = await r.text();
    let j: any = null;
    try { j = JSON.parse(texto); } catch { /* no es JSON */ }
    return { estado: r.status, j, r, texto };
  }
  async sesion() { const { j } = await this.pedir('GET', '/api/sesion'); this.csrf = j.csrf ?? ''; return j; }
  async entrarConClave(bd: BD, nombre: string) {
    const clave = await nuevaClave(bd.q, nombre);
    assert.equal((await this.pedir('POST', '/api/entrar', { clave })).estado, 200);
    await this.sesion();
    return this;
  }
  get aviso() { return decodeURIComponent(this.galletas.get('__Host-mcad-aviso') ?? ''); }
  async subir(p: Project) { const r = await this.pedir('POST', '/api/proyectos', mcad(p)); assert.equal(r.estado, 201, r.j?.error); return r.j.proyecto; }
  /** Entra con Google: pide la dirección, el Google simulado «acepta» y vuelve. */
  async google(g: GoogleSimulado, persona: Persona, o: { volver?: string; vincular?: boolean; cambiar?: (vuelta: URL) => void } = {}) {
    this.galletas.delete('__Host-mcad-aviso');
    const { j, estado } = await this.pedir('POST', '/api/google/iniciar', { volver: o.volver, vincular: o.vincular });
    assert.equal(estado, 200, j?.error);
    const vuelta = new URL(g.aceptar(j.url, persona));
    o.cambiar?.(vuelta);
    const r = await this.pedir('GET', vuelta.pathname + vuelta.search);
    await this.sesion();
    return r;
  }
}

export interface Persona { sub: string; email?: string; email_verified?: boolean; [mas: string]: unknown }
export interface GoogleSimulado { config: Google; /** Quien acepta cuando un navegador de verdad abre la página. */ persona: Persona; aceptar(url: string, p: Persona): string; /** Cambia el próximo id_token. */ sabotear: { claims?: Record<string, unknown>; ajena?: boolean; alg?: 'HS256'; vencido?: boolean }; cerrar(): Promise<void>; ultima?: URL }
export async function googleSimulado(): Promise<GoogleSimulado> {
  const buena = await generateKeyPair('RS256', { extractable: true }), otra = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(buena.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const codigos = new Map<string, { q: URLSearchParams; p: Persona }>();
  const g: GoogleSimulado = { config: null as never, persona: { sub: '1', email: 'persona@ejemplo.test' }, sabotear: {}, aceptar(url, p) {
    const u = new URL(url), code = randomBytes(8).toString('hex');
    g.ultima = u;
    codigos.set(code, { q: u.searchParams, p });
    return `${u.searchParams.get('redirect_uri')}?${new URLSearchParams({ code, state: u.searchParams.get('state')! })}`;
  }, cerrar: () => new Promise((ok) => { s.close(() => ok()); s.closeAllConnections(); }) };
  const s = http.createServer(async (req, res) => {
    const enviar = (e: number, d: unknown) => { res.writeHead(e, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
    if (req.method === 'GET' && req.url!.startsWith('/autorizar')) { res.writeHead(302, { location: g.aceptar(url + req.url, g.persona) }); return void res.end(); }
    if (req.url === '/claves') return enviar(200, { keys: [jwk] });
    let cuerpo = '';
    for await (const t of req) cuerpo += t;
    const f = new URLSearchParams(cuerpo), c = codigos.get(f.get('code') ?? '');
    codigos.delete(f.get('code') ?? '');
    const reto = createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url');
    if (!c || f.get('client_id') !== 'cliente' || f.get('client_secret') !== 'secreto' || f.get('redirect_uri') !== c.q.get('redirect_uri') || reto !== c.q.get('code_challenge')) return enviar(400, { error: 'invalid_grant' });
    const x = g.sabotear, t = Math.floor(Date.now() / 1000) - (x.vencido ? 7200 : 0);
    const jwt = new SignJWT({ iss: 'https://accounts.google.com', aud: 'cliente', nonce: c.q.get('nonce'), iat: t, exp: t + 3600, email_verified: true, ...c.p, ...x.claims });
    const clave: CryptoKey | Uint8Array = x.alg ? new TextEncoder().encode('secreto'.repeat(6)) : x.ajena ? otra.privateKey : buena.privateKey;
    enviar(200, { id_token: await jwt.setProtectedHeader({ alg: x.alg ?? 'RS256', kid: 'k1' }).sign(clave), access_token: 'x' });
  });
  const url = await escuchar(s);
  g.config = { id: 'cliente', secreto: 'secreto', autorizar: `${url}/autorizar`, token: `${url}/token`, claves: `${url}/claves`, emisores: ['https://accounts.google.com', 'accounts.google.com'] };
  return g;
}

// --- OAuth a mano, para probar cada caso ----------------------------------------------------------------

export const VUELTA = { claude: 'https://claude.ai/api/mcp/auth_callback', chatgpt: 'https://chatgpt.com/connector_platform_oauth_redirect', gemini: 'https://oauth-redirect.googleusercontent.com/r/proyecto-1', local: 'http://127.0.0.1:43111/callback' };
export const pkce = () => { const v = randomBytes(32).toString('base64url'); return { v, reto: createHash('sha256').update(v).digest('base64url') }; };
export const registrar = async (url: string, redirect_uris: string[], mas = {}) => (await (await fetch(`${url}/oauth/registro`, { method: 'POST', body: JSON.stringify({ client_name: 'Prueba', redirect_uris, token_endpoint_auth_method: 'none', ...mas }) })).json()) as any;
export const pedirToken = async (url: string, datos: Record<string, string>, cab: Record<string, string> = {}) => { const r = await fetch(`${url}/oauth/token`, { method: 'POST', headers: cab, body: new URLSearchParams(datos) }); return { estado: r.status, j: await r.json() as any, r }; };
/** Autoriza como lo haría la persona en la pantalla de consentimiento; devuelve la dirección de vuelta. */
export async function autorizar(n: Navegador, q: Record<string, string>, o: { aceptar?: boolean; escribir?: boolean } = {}): Promise<URL> {
  const consulta = new URLSearchParams(q).toString();
  const { j, estado } = await n.pedir('POST', '/api/autorizar', { consulta, aceptar: o.aceptar ?? true, escribir: o.escribir ?? true });
  assert.equal(estado, 200, j?.error);
  return new URL(j.url);
}
/** Conecta un agente de principio a fin y devuelve sus tokens. */
export async function conectar(n: Navegador, o: { vuelta?: string; escribir?: boolean; scope?: string } = {}) {
  const redirect_uri = o.vuelta ?? VUELTA.claude, c = await registrar(n.url, [redirect_uri]), k = pkce();
  const v = await autorizar(n, { response_type: 'code', client_id: c.client_id, redirect_uri, code_challenge: k.reto, code_challenge_method: 'S256', state: 's', resource: `${n.url}/mcp`, scope: o.scope ?? 'proyectos:leer proyectos:escribir offline_access' }, o);
  const t = await pedirToken(n.url, { grant_type: 'authorization_code', code: v.searchParams.get('code')!, client_id: c.client_id, redirect_uri, code_verifier: k.v, resource: `${n.url}/mcp` });
  assert.equal(t.estado, 200, JSON.stringify(t.j));
  return { cliente: c.client_id as string, acceso: t.j.access_token as string, refresco: t.j.refresh_token as string, scope: t.j.scope as string, codigo: v.searchParams.get('code')!, verificador: k.v, redirect_uri };
}

/** Llama al MCP por HTTP con un token. */
export async function llamarMcp(url: string, token: string | null, method: string, params: unknown = {}) {
  const r = await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return { estado: r.status, r, j: await r.json().catch(() => null) as any };
}
export async function herramienta(url: string, token: string, name: string, args: Record<string, unknown> = {}) {
  const { estado, j } = await llamarMcp(url, token, 'tools/call', { name, arguments: args });
  assert.equal(estado, 200, JSON.stringify(j));
  const texto: string = j.result?.content?.[0]?.text ?? j.error?.message ?? '';
  const [, rev, resto] = /^(?:Revisión (\d+)[^\n]*\n)?([\s\S]*)$/.exec(texto)!;
  let datos: any = resto;
  try { datos = JSON.parse(resto); } catch { /* texto */ }
  return { mal: !!(j.error || j.result?.isError), texto, revision: rev ? Number(rev) : undefined, datos };
}
