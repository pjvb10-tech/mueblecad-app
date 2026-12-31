import { createHash } from 'node:crypto';
import type { BD, Consulta, Fila } from './bd';
import { destinoDe, esDocumento, leerDocumento, limpiarNombre, NOMBRE_DESTINO, redireccionRegistrada, type Destino } from './clientes';
import { claveIp, contar, Fallo, json, leerCuerpo, limpiar } from './comun';
import type { Opciones } from './opciones';
import { iguales, resumen, secreto } from './seguridad';

/**
 * Servidor de autorización OAuth 2.1 para el MCP: metadatos (RFC 8414 y 9728), registro (RFC 7591 y documentos de cliente), código con PKCE S256,
 * indicador de recurso (RFC 8707), `iss` en las respuestas (RFC 9207), refresco y revocación (RFC 7009).
 */
export const LEER = 'proyectos:leer', ESCRIBIR = 'proyectos:escribir', SIN_CONEXION = 'offline_access';
/**
 * Permiso del programa de escritorio para mantener iguales sus proyectos y las copias en línea. Va con su propio recurso: un agente no lo puede
 * pedir para el MCP, y el token del escritorio no sirve en el MCP. No se anuncia en los metadatos.
 */
export const SINCRONIZAR = 'proyectos:sincronizar';
const ACCESO_SEG = 3600, REFRESCO_DIAS = 60, CODIGO_SEG = 60;
/** Un refresco ya canjeado se admite otra vez durante este margen: si la respuesta se perdió, el cliente reintenta con el mismo. */
const MARGEN_SEG = 60;

/** Los metadatos, el registro y los tokens los pueden pedir clientes que corren en un navegador. No usan galletas, así que `*` no expone nada. */
export const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version', 'access-control-max-age': '86400' };
export const preflight = () => new Response(null, { status: 204, headers: { ...CORS, 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-allow-headers': 'Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID' } });

const responder = (datos: unknown, estado = 200, cab: Record<string, string> = {}) => json(datos, estado, { ...CORS, ...cab });
class ErrorOAuth extends Error { constructor(readonly codigo: string, mensaje: string, readonly estado = 400) { super(mensaje); } }

export interface Solicitud { cliente: Fila; destino: Destino; redireccion: string; estado: string | null; reto: string; pide: string[]; recurso: string }
export interface Acceso { conexion: string; usuario: string; cliente: string; permisos: string[] }
export type OAuth = ReturnType<typeof crearOAuth>;

export function crearOAuth(bd: BD, op: Opciones) {
  const lim = op.limites;
  const recursoDe = (base: string) => `${base}/mcp`;
  const recursoSincronizar = (base: string) => `${base}/api/sincronizar`;
  const recursos = (base: string) => [recursoDe(base), recursoSincronizar(base)];

  // --- metadatos ------------------------------------------------------------------------------------

  const metadatos = (base: string) => ({
    issuer: base, authorization_endpoint: `${base}/autorizar`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/registro`, revocation_endpoint: `${base}/oauth/revocar`,
    response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'], revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    code_challenge_methods_supported: ['S256'], scopes_supported: [LEER, ESCRIBIR, SIN_CONEXION],
    client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
  });
  const metadatosRecurso = (base: string) => ({ resource: recursoDe(base), authorization_servers: [base], scopes_supported: [LEER, ESCRIBIR], bearer_methods_supported: ['header'], resource_name: 'MuebleCAD' });
  /** Los metadatos no son secretos, pero dependen del anfitrión: que ninguna caché compartida los reparta. */
  const publicar = (d: unknown) => responder(d, 200, { 'cache-control': 'private, max-age=300' });

  // --- clientes ---------------------------------------------------------------------------------------

  async function cliente(id: string): Promise<Fila | null> {
    const [c] = await bd.q("select *, leido > now() - interval '1 hour' as fresco from oauth_clientes where id = $1", [id]);
    if (!id.startsWith('https:')) return c ?? null;
    if (!esDocumento(id)) return null;
    if (c?.fresco) return c;
    const d = await leerDocumento(id, op.buscar);
    if (!d) return null;
    return (await bd.q('insert into oauth_clientes (id, nombre, redirecciones) values ($1, $2, $3::jsonb) on conflict (id) do update set nombre = excluded.nombre, redirecciones = excluded.redirecciones, leido = now() returning *', [d.id, d.nombre, JSON.stringify(d.redirecciones)]))[0];
  }

  async function registrar(req: Request, ip: string): Promise<Response> {
    if (await contar(bd.q, claveIp('registro', ip), 3600) > lim.registrosPorHora || await contar(bd.q, 'registro', 86400) > lim.registrosPorDia) throw new ErrorOAuth('temporarily_unavailable', 'Demasiados registros. Inténtalo más tarde.', 429);
    let d: any;
    try { d = JSON.parse((await leerCuerpo(req, 16 * 1024)).toString('utf8')); } catch { throw new ErrorOAuth('invalid_client_metadata', 'El cuerpo debe ser JSON.'); }
    const uris = d?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => destinoDe(u))) throw new ErrorOAuth('invalid_redirect_uri', 'Solo se admiten las direcciones de vuelta de Claude, ChatGPT, Gemini o de este equipo (localhost).');
    const metodo = d.token_endpoint_auth_method ?? 'client_secret_basic'; // valor por omisión de RFC 7591
    if (!['none', 'client_secret_basic', 'client_secret_post'].includes(metodo)) throw new ErrorOAuth('invalid_client_metadata', 'token_endpoint_auth_method no admitido.');
    if (d.response_types !== undefined && !(Array.isArray(d.response_types) && d.response_types.includes('code'))) throw new ErrorOAuth('invalid_client_metadata', 'Hace falta response_types = ["code"].');
    await limpiar(bd.q);
    const id = `mc_${secreto()}`, clave = metodo === 'none' ? null : secreto(), nombre = limpiarNombre(d.client_name);
    await bd.q('insert into oauth_clientes (id, nombre, redirecciones, metodo, secreto_hash) values ($1, $2, $3::jsonb, $4, $5)', [id, nombre, JSON.stringify(uris), metodo, clave && resumen(clave)]);
    return responder({
      client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), ...(clave ? { client_secret: clave, client_secret_expires_at: 0 } : {}),
      client_name: nombre, redirect_uris: uris, token_endpoint_auth_method: metodo, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: [LEER, ESCRIBIR, SIN_CONEXION].join(' '),
    }, 201);
  }

  // --- autorización -------------------------------------------------------------------------------------

  const conParametros = (uri: string, p: Record<string, string | null>) => {
    const u = new URL(uri);
    for (const [k, v] of Object.entries(p)) if (v !== null) u.searchParams.set(k, v);
    return u.href;
  };

  /**
   * Revisa una petición de autorización. Si el cliente o la dirección de vuelta no son válidos lanza Fallo (se muestra y no se redirige a nadie);
   * los demás problemas se devuelven al cliente con `redirigir`.
   */
  async function solicitud(consulta: string, base: string): Promise<Solicitud | { redirigir: string }> {
    const p = new URLSearchParams(consulta);
    for (const k of new Set(p.keys())) if (p.getAll(k).length > 1) throw new Fallo(400, 'La petición del agente no es válida (parámetros repetidos).');
    const id = p.get('client_id') ?? '', c = id.length <= 300 ? await cliente(id) : null;
    if (!c) throw new Fallo(400, 'No se reconoce el agente que pide la conexión. Quítalo de tu aplicación y agrégalo otra vez.');
    const redireccion = p.get('redirect_uri') ?? '', destino = destinoDe(redireccion);
    if (!destino || !redireccionRegistrada(redireccion, c.redirecciones)) throw new Fallo(400, 'La dirección a la que volvería el agente no está permitida, así que la conexión se detuvo.');
    const estado = p.get('state');
    const mal = (error: string, error_description: string) => ({ redirigir: conParametros(redireccion, { error, error_description, state: estado, iss: base }) });
    if (p.get('response_type') !== 'code') return mal('unsupported_response_type', 'Se requiere response_type=code');
    const reto = p.get('code_challenge') ?? '';
    if (p.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(reto)) return mal('invalid_request', 'Se requiere PKCE con S256');
    const recurso = p.get('resource') ?? recursoDe(base); // sin el parámetro, es el MCP
    if (recurso === recursoSincronizar(base) && destino === 'local') {
      if (!(p.get('scope') ?? '').split(' ').includes(SINCRONIZAR)) return mal('invalid_scope', `Permiso disponible: ${SINCRONIZAR}`);
      return { cliente: c, destino, redireccion, estado, reto, pide: [SINCRONIZAR, SIN_CONEXION], recurso };
    }
    if (recurso !== recursoDe(base)) return mal('invalid_target', `El recurso debe ser ${recursoDe(base)}`);
    const pedidos = (p.get('scope') ?? '').split(' ').filter(Boolean), pide = [LEER, ESCRIBIR, SIN_CONEXION].filter((s) => !pedidos.length || pedidos.includes(s));
    if (!pide.includes(LEER) && !pide.includes(ESCRIBIR)) return mal('invalid_scope', `Permisos disponibles: ${LEER} ${ESCRIBIR}`);
    return { cliente: c, destino, redireccion, estado, reto, pide, recurso };
  }

  const describir = (s: Solicitud) => ({ destino: NOMBRE_DESTINO[s.destino], tipo: s.destino, nombre: s.cliente.nombre as string, vuelve: new URL(s.redireccion).host, puedeEscribir: s.pide.includes(ESCRIBIR), ...(s.pide.includes(SINCRONIZAR) ? { sincroniza: true } : {}) });

  /** La persona aceptó o rechazó. Devuelve a dónde llevar el navegador. */
  async function decidir(usuario: string, s: Solicitud, o: { aceptar: boolean; escribir: boolean }, base: string): Promise<string> {
    if (!o.aceptar) return conParametros(s.redireccion, { error: 'access_denied', error_description: 'La persona no autorizó la conexión', state: s.estado, iss: base });
    const permisos = s.pide.includes(SINCRONIZAR) ? s.pide.join(' ') : [LEER, ...(o.escribir && s.pide.includes(ESCRIBIR) ? [ESCRIBIR] : []), ...(s.pide.includes(SIN_CONEXION) ? [SIN_CONEXION] : [])].join(' ');
    const codigo = secreto();
    await limpiar(bd.q);
    await bd.tx(async (q) => {
      await q('select id from usuarios where id = $1 for no key update', [usuario]);
      // al pasar del máximo se va la conexión que lleva más tiempo sin usarse
      await q('delete from conexiones where id in (select id from conexiones where usuario_id = $1 order by revocada is null desc, coalesce(ultimo_uso, creada) desc offset $2)', [usuario, lim.conexiones - 1]);
      const [c] = await q('insert into conexiones (usuario_id, cliente_id, nombre, destino, permisos, recurso, rota) values ($1, $2, $3, $4, $5, $6, $7) returning id', [usuario, s.cliente.id, s.cliente.nombre, s.destino, permisos, s.recurso, s.destino !== 'gemini']);
      await q("insert into oauth_codigos (hash, conexion_id, redireccion, reto, caduca) values ($1, $2, $3, $4, now() + $5 * interval '1 second')", [resumen(codigo), c.id, s.redireccion, s.reto, CODIGO_SEG]);
    });
    return conParametros(s.redireccion, { code: codigo, state: s.estado, iss: base });
  }

  // --- tokens ---------------------------------------------------------------------------------------------

  async function formulario(req: Request): Promise<URLSearchParams> {
    if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers.get('content-type') ?? '')) throw new ErrorOAuth('invalid_request', 'El cuerpo debe ser application/x-www-form-urlencoded.');
    const p = new URLSearchParams((await leerCuerpo(req, 16 * 1024)).toString('utf8'));
    for (const k of new Set(p.keys())) if (p.getAll(k).length > 1) throw new ErrorOAuth('invalid_request', `Parámetro repetido: ${k}.`);
    return p;
  }

  /** Identifica al cliente en /token y /revocar: los públicos por su id; los que tienen secreto, además con él. */
  async function autenticar(req: Request, p: URLSearchParams): Promise<Fila> {
    let id = p.get('client_id') ?? '', clave = p.get('client_secret');
    const basica = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    if (basica) {
      const t = Buffer.from(basica, 'base64').toString('utf8'), i = t.indexOf(':');
      try { const u = decodeURIComponent(t.slice(0, i)); clave = decodeURIComponent(t.slice(i + 1)); if (id && id !== u) id = ''; else id = u; } catch { id = ''; }
    }
    // aquí no se vuelve a leer el documento del cliente: ya se leyó al autorizar
    const [c] = id && id.length <= 300 ? await bd.q('select * from oauth_clientes where id = $1', [id]) : [];
    if (!c || (c.secreto_hash && !iguales(c.secreto_hash, resumen(clave ?? '')))) throw new ErrorOAuth('invalid_client', 'Cliente desconocido o credenciales incorrectas.', 401);
    return c;
  }

  const emitir = async (q: Consulta, conexion: string, tipo: 'acceso' | 'refresco', permisos: string) => {
    const t = `${tipo === 'acceso' ? 'mca_' : 'mcr_'}${secreto()}`;
    await q("insert into oauth_tokens (hash, conexion_id, tipo, permisos, caduca) values ($1, $2, $3, $4, now() + $5 * interval '1 second')", [resumen(t), conexion, tipo, permisos, tipo === 'acceso' ? ACCESO_SEG : REFRESCO_DIAS * 86400]);
    return t;
  };
  const respuesta = (acceso: string, refresco: string, scope: string) => responder({ access_token: acceso, token_type: 'Bearer', expires_in: ACCESO_SEG, refresh_token: refresco, scope });
  const cortar = async (q: Consulta, conexion: string) => {
    await q('update conexiones set revocada = coalesce(revocada, now()) where id = $1', [conexion]);
    await q('delete from oauth_tokens where conexion_id = $1', [conexion]);
  };

  const VIVA = 'c.revocada is null and u.suspendido is null';

  async function token(req: Request, base: string): Promise<Response> {
    const p = await formulario(req), c = await autenticar(req, p);
    const recurso = p.get('resource');
    if (recurso !== null && !recursos(base).includes(recurso)) throw new ErrorOAuth('invalid_target', `El recurso debe ser ${recursoDe(base)}`);
    const validos = recurso === null ? recursos(base) : [recurso];
    const invalido = (m: string) => new ErrorOAuth('invalid_grant', m);

    if (p.get('grant_type') === 'authorization_code') {
      const hash = resumen(p.get('code') ?? '');
      const r = await bd.tx(async (q) => {
        // el código se gasta con el primer intento, salga bien o mal
        const [k] = await q(`update oauth_codigos k set usado = now() from conexiones c join usuarios u on u.id = c.usuario_id
          where k.hash = $1 and k.usado is null and k.caduca > now() and c.id = k.conexion_id and c.cliente_id = $2 and c.recurso = any($3::text[]) and ${VIVA}
          returning k.conexion_id, k.reto, k.redireccion, c.permisos`, [hash, c.id, validos]);
        if (!k) {
          // un código que vuelve ya usado pudo ser robado: se corta lo que se emitió con él
          const [viejo] = await q('select conexion_id from oauth_codigos where hash = $1 and usado is not null', [hash]);
          if (viejo) await cortar(q, viejo.conexion_id);
          return null;
        }
        const reto = createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url');
        if (!iguales(reto, k.reto) || p.get('redirect_uri') !== k.redireccion) { await cortar(q, k.conexion_id); return null; }
        return [await emitir(q, k.conexion_id, 'acceso', k.permisos), await emitir(q, k.conexion_id, 'refresco', k.permisos), k.permisos] as const;
      });
      if (!r) throw invalido('El código no es válido, venció o ya se usó.');
      return respuesta(...r);
    }

    if (p.get('grant_type') === 'refresh_token') {
      const viejo = p.get('refresh_token') ?? '';
      const r = await bd.tx(async (q) => {
        const [t] = await q(`select t.hash, t.conexion_id, t.permisos, c.rota, t.usado is not null as usado, t.usado < now() - $3 * interval '1 second' as tarde
          from oauth_tokens t join conexiones c on c.id = t.conexion_id join usuarios u on u.id = c.usuario_id
          where t.hash = $1 and t.tipo = 'refresco' and t.caduca > now() and c.cliente_id = $2 and c.recurso = any($4::text[]) and ${VIVA} for update of t`, [resumen(viejo), c.id, MARGEN_SEG, validos]);
        if (!t) return null;
        if (t.tarde) { await cortar(q, t.conexion_id); return null; } // reutilización: dos tienen el mismo token, así que se corta a ambos
        // se puede pedir menos; lo que no se autorizó se ignora (hay clientes que repiten aquí lo que pidieron al principio)
        const pedidos = p.get('scope')?.split(' ') ?? [], suyos = (t.permisos as string).split(' '), menos = suyos.filter((s) => pedidos.includes(s));
        const permisos = menos.includes(LEER) ? menos.join(' ') : t.permisos as string;
        const acceso = await emitir(q, t.conexion_id, 'acceso', permisos);
        if (!t.rota) { // Gemini no admite que cambie: se devuelve el mismo y se extiende
          await q("update oauth_tokens set caduca = now() + $2 * interval '1 day' where hash = $1", [t.hash, REFRESCO_DIAS]);
          return [acceso, viejo, permisos] as const;
        }
        await q('update oauth_tokens set usado = coalesce(usado, now()) where hash = $1', [t.hash]);
        return [acceso, await emitir(q, t.conexion_id, 'refresco', t.permisos), permisos] as const;
      });
      if (!r) throw invalido('El token de refresco no es válido, venció o fue revocado.');
      return respuesta(...r);
    }
    throw new ErrorOAuth('unsupported_grant_type', 'Se admiten authorization_code y refresh_token.');
  }

  async function revocarToken(req: Request): Promise<Response> {
    const p = await formulario(req), c = await autenticar(req, p);
    const [t] = await bd.q('select t.conexion_id from oauth_tokens t join conexiones x on x.id = t.conexion_id where t.hash = $1 and x.cliente_id = $2', [resumen(p.get('token') ?? ''), c.id]);
    if (t) await bd.tx((q) => cortar(q, t.conexion_id));
    return responder({}); // RFC 7009: igual respuesta exista o no
  }

  /** Token de una petición al MCP (o a la sincronización, si se indica su recurso). Se comprueba en la base cada vez: revocar, suspender o desconectar rige desde la siguiente llamada. */
  async function acceso(req: Request, base: string, recurso = recursoDe(base)): Promise<Acceso | null> {
    const t = /^Bearer (mca_[A-Za-z0-9_-]{43})$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    if (!t) return null;
    const [f] = await bd.q(`select c.id, c.usuario_id, c.nombre, c.destino, t.permisos, coalesce(c.ultimo_uso < now() - interval '5 minutes', true) as anotar
      from oauth_tokens t join conexiones c on c.id = t.conexion_id join usuarios u on u.id = c.usuario_id
      where t.hash = $1 and t.tipo = 'acceso' and t.caduca > now() and c.recurso = $2 and ${VIVA}`, [resumen(t), recurso]);
    if (!f) return null;
    if (f.anotar) await bd.q('update conexiones set ultimo_uso = now() where id = $1', [f.id]);
    return { conexion: f.id, usuario: f.usuario_id, cliente: f.destino === 'local' ? f.nombre : NOMBRE_DESTINO[f.destino as Destino], permisos: f.permisos.split(' ') };
  }

  // --- panel -------------------------------------------------------------------------------------------------

  const conexiones = async (usuario: string) => (await bd.q(`select c.id, c.nombre, c.destino, c.permisos, c.creada, c.ultimo_uso from conexiones c
    where c.usuario_id = $1 and c.revocada is null and exists (select 1 from oauth_tokens t where t.conexion_id = c.id and t.caduca > now()) order by coalesce(c.ultimo_uso, c.creada) desc`, [usuario]))
    .map((c) => ({ id: c.id, nombre: c.nombre, destino: NOMBRE_DESTINO[c.destino as Destino], escribe: c.permisos.split(' ').includes(ESCRIBIR), sincroniza: c.permisos.split(' ').includes(SINCRONIZAR), creada: c.creada, ultimoUso: c.ultimo_uso }));
  async function desconectar(usuario: string, id: string) {
    await bd.tx(async (q) => {
      const [c] = await q('select id from conexiones where id = $1 and usuario_id = $2 and revocada is null', [id, usuario]);
      if (!c) throw new Fallo(404, 'Ese agente ya no está conectado.');
      await cortar(q, id);
    });
  }

  // --- rutas públicas -------------------------------------------------------------------------------------------

  /** /.well-known/… y /oauth/…; null si la ruta no es de aquí. */
  async function atender(req: Request, ruta: string, base: string, ip: string): Promise<Response | null> {
    const m = req.method;
    const conocida: Record<string, [string, () => Response | Promise<Response>]> = {
      '/.well-known/oauth-authorization-server': ['GET', () => publicar(metadatos(base))],
      '/.well-known/oauth-protected-resource': ['GET', () => publicar(metadatosRecurso(base))],
      '/.well-known/oauth-protected-resource/mcp': ['GET', () => publicar(metadatosRecurso(base))],
      '/oauth/registro': ['POST', () => registrar(req, ip)],
      '/oauth/token': ['POST', () => token(req, base)],
      '/oauth/revocar': ['POST', () => revocarToken(req)],
    };
    const r = Object.hasOwn(conocida, ruta) ? conocida[ruta] : null;
    if (!r) return ruta.startsWith('/oauth/') || ruta.startsWith('/.well-known/') ? responder({ error: 'not_found' }, 404) : null;
    if (m === 'OPTIONS') return preflight();
    if (m !== r[0]) return responder({ error: 'invalid_request', error_description: `Usa ${r[0]}.` }, 405, { allow: r[0] });
    try { return await r[1](); } catch (e) {
      if (e instanceof ErrorOAuth) return responder({ error: e.codigo, error_description: e.message }, e.estado, e.estado === 401 ? { 'www-authenticate': 'Basic realm="oauth"' } : {});
      if (e instanceof Fallo) return responder({ error: 'invalid_request', error_description: e.message }, e.estado);
      throw e;
    }
  }

  return { solicitud, describir, decidir, acceso, conexiones, desconectar, atender, recursoDe, recursoSincronizar };
}
