import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { BD } from './bd';
import { escaparHtml, Fallo } from './comun';
import type { IdentidadGoogle } from './cuentas';
import type { Google, Opciones } from './opciones';
import { iguales, resumen, secreto } from './seguridad';

/**
 * Entrar con Google: OpenID Connect con código de autorización, PKCE, state y nonce, todo en el servidor. La página no carga nada de Google.
 * Lo pendiente se guarda en la base bajo el resumen de una galleta de un solo uso: quien vuelve debe ser el mismo navegador que empezó.
 */
const GALLETA = '__Host-mcad-g';
const RUTA = '/api/google/callback';

export interface Flujo { modo: 'entrar' | 'vincular'; volver: string; usuario?: string; sesion?: string; enlace?: string }
interface Guardado extends Flujo { estado: string; nonce: string; verificador: string }

/** Solo páginas propias: la entrada o la autorización de un agente a medio camino. */
export const volverSeguro = (v: unknown) => (typeof v === 'string' && v.length < 4000 && /^\/(autorizar\?[\w.~%&=+:/-]*)?$/.test(v) ? v : '/');

export class ErrorGoogle extends Fallo { constructor(mensaje: string, readonly volver = '/') { super(400, mensaje); } }

export function crearGoogle(bd: BD, op: Opciones) {
  const claves = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
  const jwks = (g: Google) => claves.get(g.claves) ?? claves.set(g.claves, createRemoteJWKSet(new URL(g.claves), { timeoutDuration: 8000 })).get(g.claves)!;

  async function iniciar(base: string, f: Flujo): Promise<{ url: string; galleta: string }> {
    const g = op.google;
    if (!g) throw new Fallo(503, 'La entrada con Google aún no está configurada.');
    const id = secreto(), d: Guardado = { ...f, volver: volverSeguro(f.volver), estado: secreto(), nonce: secreto(), verificador: secreto() };
    await bd.q("insert into google_flujos (hash, datos, caduca) values ($1, $2::jsonb, now() + interval '10 minutes')", [resumen(id), JSON.stringify({ ...d, estado: resumen(d.estado) })]);
    const url = new URL(g.autorizar);
    for (const [k, v] of Object.entries({
      client_id: g.id, redirect_uri: base + RUTA, response_type: 'code', scope: 'openid email profile', state: d.estado, nonce: d.nonce,
      code_challenge: createHash('sha256').update(d.verificador).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account',
    })) url.searchParams.set(k, v);
    // Lax: Google devuelve al navegador con una navegación desde otro sitio, en la que una galleta Strict no viajaría
    return { url: url.href, galleta: `${GALLETA}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600` };
  }

  /** Atiende la vuelta de Google. Lanza ErrorGoogle con un mensaje apto para mostrar. */
  async function terminar(base: string, req: Request): Promise<{ flujo: Flujo; identidad: IdentidadGoogle }> {
    const g = op.google, p = new URL(req.url).searchParams;
    const id = new RegExp(`(?:^|;\\s*)${GALLETA}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(req.headers.get('cookie') ?? '')?.[1];
    const [fila] = id ? await bd.q('delete from google_flujos where hash = $1 and caduca > now() returning datos', [resumen(id)]) : [];
    if (!g || !fila) throw new ErrorGoogle('La entrada con Google venció o empezó en otro navegador. Inténtalo de nuevo.');
    const d = fila.datos as Guardado;
    if (!iguales(resumen(p.get('state') ?? ''), d.estado)) throw new ErrorGoogle('La respuesta de Google no corresponde a esta entrada. Inténtalo de nuevo.');
    if (p.get('error') || !p.get('code')) throw new ErrorGoogle(p.get('error') === 'access_denied' ? 'Cancelaste la entrada con Google.' : 'Google no completó la entrada. Inténtalo de nuevo.', d.volver);
    try {
      const r = await fetch(g.token, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({ grant_type: 'authorization_code', code: p.get('code')!, redirect_uri: base + RUTA, client_id: g.id, client_secret: g.secreto, code_verifier: d.verificador }),
      });
      const { id_token } = await r.json() as { id_token?: string };
      if (!r.ok || typeof id_token !== 'string') throw new Error(`token ${r.status}`);
      const { payload } = await jwtVerify(id_token, jwks(g), { issuer: g.emisores, audience: g.id, algorithms: ['RS256'], clockTolerance: 60, requiredClaims: ['exp', 'iat', 'sub', 'nonce'] });
      if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== g.id) throw new Error('azp');
      if (typeof payload.nonce !== 'string' || !iguales(payload.nonce, d.nonce)) throw new Error('nonce');
      const { estado: _e, nonce: _n, verificador: _v, ...flujo } = d;
      return { flujo, identidad: { sub: payload.sub!, correo: typeof payload.email === 'string' ? payload.email : '', verificado: payload.email_verified === true } };
    } catch (e) {
      console.error('Google:', (e as { code?: string }).code ?? (e as Error).message.slice(0, 80)); // nunca el token ni el correo
      throw new ErrorGoogle('No se pudo comprobar tu cuenta de Google. Inténtalo de nuevo.', d.volver);
    }
  }

  return { iniciar, terminar };
}

/**
 * Página de paso tras volver de Google. Una redirección 302 seguiría siendo una navegación iniciada por otro sitio y la galleta de sesión
 * (SameSite=Strict) no viajaría; con esta página la navegación siguiente la inicia el propio sitio.
 */
export function paginaDePaso(a: string, galletas: string[]): Response {
  const h = new Headers({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  for (const g of [...galletas, `${GALLETA}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`]) h.append('set-cookie', g);
  const url = escaparHtml(a);
  return new Response(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${url}"><title>Entrando…</title><p><a href="${url}">Continuar</a></p></html>`, { headers: h });
}
