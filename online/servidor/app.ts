import { gunzipSync } from 'node:zlib';
import { checkDesign } from '../../src/core/designCheck';
import { parseCatalog } from '../../src/core/finish';
import { isTextureName } from '../../src/core/floor';
import { mcadFileName } from '../../src/core/mcad';
import { leerNotas, murosPorHabitacion, texturasUsadas } from '../publico';
import { crearAvisos } from './avisos';
import type { BD } from './bd';
import { crearComentarios, leerPermiso, type Acceso as AccesoComentarios } from './comentarios';
import { claveIp, contar, direccion, Fallo, json, leerCuerpo, leerJson, limpiar, mismoSitio } from './comun';
import { crearCompartidos } from './compartidos';
import { crearCuentas, datosCuenta } from './cuentas';
import { crearSesion } from './dueno';
import { crearGoogle, ErrorGoogle, paginaDePaso, volverSeguro } from './google';
import type { Limites } from './limites';
import { CORS, crearOAuth, ESCRIBIR, LEER, preflight } from './oauth';
import { opciones, type Opciones } from './opciones';
import { crearEdicion } from './edicion';
import { abrirMcad, crearProyectos, UUID } from './proyectos';
import { crearSincronizar, tipoImagen } from './sincronizar';
import { fichaCsrf, FORMA_SECRETO, iguales, resumen } from './seguridad';

const COOKIE = '__Host-mcad'; // el prefijo obliga al navegador a exigir Secure, Path=/ y este mismo sitio

export type App = (req: Request, ip: string) => Promise<Response>;
interface Sesion { usuario: string; sesion: string }

/** Toda la API. No depende de Vercel ni del tipo de base: recibe una petición estándar y devuelve una respuesta estándar. */
export function crearApp(bd: BD, parcial: Partial<Opciones> & { limites?: Limites } = {}): App {
  const op = opciones(parcial), lim = op.limites;
  const proyectos = crearProyectos(bd, lim), edicion = crearEdicion(bd, lim, proyectos), compartidos = crearCompartidos(bd, proyectos), cuentas = crearCuentas(bd, op, proyectos), google = crearGoogle(bd, op), oauth = crearOAuth(bd, op), sincronizar = crearSincronizar(bd, lim, proyectos, oauth);
  const comentarios = crearComentarios(bd, lim, proyectos, compartidos), avisos = crearAvisos(bd, op);
  // el servidor MCP solo se carga cuando llega un agente: el visor y el panel arrancan más rápido
  let mcp: Promise<ReturnType<typeof import('./mcp').crearMcp>> | undefined;
  const cargarMcp = () => (mcp ??= import('./mcp').then((m) => m.crearMcp(bd, lim, proyectos, compartidos, comentarios)));

  // --- sesión ---------------------------------------------------------------------------------------

  const galleta = (valor: string, segundos: number) => `${COOKIE}=${valor}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${segundos}`;
  const rechazo = () => new Fallo(403, 'Petición rechazada por seguridad. Recarga la página.');

  async function entrar(req: Request, ip: string): Promise<Response> {
    if (!mismoSitio(req)) throw rechazo();
    const { clave } = await leerJson(req, 2048);
    const quien = claveIp('entrar', ip);
    if (await contar(bd.q, quien, lim.ventanaIntentosMin * 60) > lim.intentos) throw new Fallo(429, `Demasiados intentos. Espera ${lim.ventanaIntentosMin} minutos y vuelve a probar.`);
    const [u] = typeof clave === 'string' && FORMA_SECRETO.test(clave.trim()) ? await bd.q('select id, suspendido from usuarios where clave_hash = $1', [resumen(clave.trim())]) : [];
    if (!u) throw new Fallo(401, 'La clave no es correcta.');
    cuentas.activo(u);
    await bd.q('delete from intentos where clave = $1', [quien]);
    await limpiar(bd.q);
    return json({ ok: true }, 200, { 'set-cookie': galleta(await crearSesion(bd.q, u.id, lim.sesionDias), lim.sesionDias * 86400) });
  }

  async function buscarSesion(req: Request): Promise<Sesion | null> {
    const sesion = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(req.headers.get('cookie') ?? '')?.[1];
    const [u] = sesion ? await bd.q('select u.id from sesiones s join usuarios u on u.id = s.usuario_id where s.hash = $1 and s.caduca > now() and u.suspendido is null', [resumen(sesion)]) : [];
    return u ? { usuario: u.id, sesion: sesion! } : null;
  }
  async function sesionDe(req: Request): Promise<Sesion> {
    const s = await buscarSesion(req);
    if (!s) throw new Fallo(401, 'Entra a tu cuenta para continuar.');
    // además de SameSite=Strict: toda escritura debe venir de este sitio y traer la ficha de la sesión
    if (req.method !== 'GET' && !(mismoSitio(req) && iguales(req.headers.get('x-csrf') ?? '', fichaCsrf(s.sesion)))) throw rechazo();
    return s;
  }

  // --- Google ---------------------------------------------------------------------------------------

  async function empezarGoogle(req: Request, ip: string, base: string): Promise<Response> {
    if (!mismoSitio(req)) throw rechazo();
    const { vincular, volver } = await leerJson(req, 8192);
    if (await contar(bd.q, claveIp('google', ip), 3600) > 60) throw new Fallo(429, 'Demasiados intentos. Espera un rato y vuelve a probar.');
    const s = vincular ? await sesionDe(req) : null;
    // desde el visor: se resuelve aquí el enlace y se guarda su id en la base. El secreto no va a Google, ni en la dirección ni en una galleta
    const token = req.headers.get('x-enlace'), enlace = token === null ? null : await compartidos.porToken(token);
    if (token !== null && !enlace) return noDisponible();
    const r = await google.iniciar(base, { modo: s ? 'vincular' : 'entrar', volver: volverSeguro(volver), ...(s ? { usuario: s.usuario, sesion: resumen(s.sesion) } : {}), ...(enlace ? { enlace: enlace.id } : {}) });
    return json({ url: r.url }, 200, { 'set-cookie': r.galleta });
  }

  /** Vuelta de Google: siempre termina en una página propia, con el aviso que corresponda. */
  async function terminarGoogle(req: Request, ip: string, base: string): Promise<Response> {
    // el aviso va en una galleta y no en la dirección: así nadie puede preparar un enlace que muestre un mensaje suyo en nuestra página
    const aviso = (texto: string) => `__Host-mcad-aviso=${encodeURIComponent(texto)}; Path=/; Secure; SameSite=Strict; Max-Age=60`;
    let volver = '/';
    try {
      const { flujo, identidad } = await google.terminar(base, req);
      volver = flujo.volver;
      if (flujo.modo === 'vincular') {
        // la sesión que lo pidió debe seguir abierta
        const [s] = await bd.q('select 1 from sesiones where hash = $1 and usuario_id = $2 and caduca > now()', [flujo.sesion, flujo.usuario]);
        if (!s) throw new Fallo(401, 'Tu sesión se cerró antes de terminar. Entra otra vez y repite.');
        await cuentas.vincular(flujo.usuario!, identidad);
        return paginaDePaso(volver, [aviso('Tu cuenta de Google quedó vinculada.')]);
      }
      const { usuario, sesion } = await cuentas.entrarConGoogle(identidad, ip, !!flujo.enlace), galletas = [galleta(sesion, lim.sesionDias * 86400)];
      await limpiar(bd.q);
      if (flujo.enlace) {
        volver = '/';
        galletas.push(aviso(await compartidos.agregar(usuario, flujo.enlace).then((n) => `«${n}» está en Compartidos conmigo. Conecta tu agente para consultarlo.`, (e) => { if (e instanceof Fallo) return e.message; throw e; })));
      }
      return paginaDePaso(volver, galletas);
    } catch (e) {
      if (!(e instanceof Fallo)) throw e;
      if (e.estado === 403) await avisos.avisar(); // pudo quedar una solicitud nueva
      return paginaDePaso(e instanceof ErrorGoogle ? e.volver : volver, [aviso(e.message)]);
    }
  }

  // --- visitante ------------------------------------------------------------------------------------

  /** La misma respuesta para un enlace mal escrito, inexistente, caducado o revocado: no se da ninguna pista. */
  const noDisponible = () => json({ error: 'Este enlace no está disponible. Pide uno nuevo a quien te lo envió.' }, 404);

  /**
   * El navegador guarda copia pero debe preguntar siempre antes de usarla (no-cache) y la respuesta 304 pasa por esta misma comprobación:
   * así se ahorra transferencia y la revocación rige desde la siguiente apertura.
   */
  const cacheable = (etag: string) => ({ etag, 'cache-control': 'private, no-cache', vary: 'X-Enlace, Cookie, Accept-Encoding' });

  /** Versión pública de un proyecto, o una de sus texturas. Quien llama ya comprobó el permiso. */
  async function entregar(req: Request, proyecto: string, hash?: string, mas: Record<string, string> = {}): Promise<Response> {
    const tiene = req.headers.get('if-none-match')?.replace(/^W\//, '') ?? null;
    if (hash) {
      if (tiene === `"${hash}"`) return new Response(null, { status: 304, headers: cacheable(`"${hash}"`) });
      const [t] = await bd.q('select tipo, datos from texturas where proyecto_id = $1 and hash = $2 limit 1', [proyecto, hash]);
      return t ? new Response(Buffer.from(t.datos), { headers: { 'content-type': t.tipo, ...cacheable(`"${hash}"`) } }) : noDisponible();
    }
    const p = await proyectos.publicado(proyecto, tiene);
    if (!p) return noDisponible();
    if (!p.cuerpo || p.etag === tiene) return new Response(null, { status: 304, headers: { ...cacheable(p.etag), ...mas } });
    const comprimido = /\bgzip\b/.test(req.headers.get('accept-encoding') ?? '');
    return new Response(new Uint8Array(comprimido ? p.cuerpo : gunzipSync(p.cuerpo)), { headers: { 'content-type': 'application/json; charset=utf-8', ...(comprimido ? { 'content-encoding': 'gzip' } : {}), ...cacheable(p.etag), ...mas } });
  }
  async function ver(req: Request, hash?: string): Promise<Response> {
    const e = await compartidos.porToken(req.headers.get('x-enlace'));
    return e ? entregar(req, e.proyecto_id, hash, { ...(e.copia ? { 'x-copia': '1' } : {}), ...(e.comentarios === 'leer' || e.comentarios === 'escribir' ? { 'x-comentarios': '1' } : {}) }) : noDisponible();
  }

  // --- comentarios ----------------------------------------------------------------------------------

  /** Las mismas rutas para el dueño, para quien lo recibió en su cuenta y para quien abre un enlace: solo cambia el acceso. `partes`: vacío, o el id de un comentario. */
  async function comentar(req: Request, a: AccesoComentarios, partes: string[]): Promise<Response> {
    const [id] = partes, m = req.method;
    if (!partes.length && m === 'GET') {
      const datos = await comentarios.ver(a), etag = `"${resumen(JSON.stringify(datos)).slice(0, 32)}"`, cab = { etag, 'cache-control': 'no-store' };
      return req.headers.get('if-none-match')?.replace(/^W\//, '') === etag ? new Response(null, { status: 304, headers: cab }) : json(datos, 200, cab);
    }
    if (!partes.length && m === 'POST') {
      const nuevo = await comentarios.escribir(a, await leerJson(req, 16 * 1024));
      if (a.papel !== 'dueno') await avisos.avisar();
      return json({ ...(await comentarios.ver(a)), nuevo }, 201);
    }
    if (partes.length !== 1 || !UUID.test(id) || (m !== 'PUT' && m !== 'DELETE')) throw new Fallo(404, 'No existe.');
    if (m === 'PUT') await comentarios.resolver(a, id, (await leerJson(req, 1024)).resuelto === true);
    else await comentarios.borrar(a, id);
    return json(await comentarios.ver(a));
  }

  // --- agentes --------------------------------------------------------------------------------------

  async function agente(req: Request, base: string): Promise<Response> {
    if (req.method === 'OPTIONS') return preflight();
    const a = await oauth.acceso(req, base);
    if (!a) {
      const error = req.headers.has('authorization') ? 'error="invalid_token", error_description="El token no es válido o venció", ' : '';
      return json({ jsonrpc: '2.0', error: { code: -32001, message: 'Hace falta autorizar la conexión.' }, id: null }, 401, { ...CORS, 'www-authenticate': `Bearer ${error}resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="${LEER} ${ESCRIBIR}"` });
    }
    return (await cargarMcp())(req, a);
  }

  /** Pantalla de autorización: describe lo que pide un agente y recibe la decisión. Se revisa todo otra vez al aceptar. */
  async function autorizacion(req: Request, ip: string, base: string): Promise<Response> {
    const s = await sesionDe(req);
    const d = req.method === 'POST' ? await leerJson(req) : null;
    if (await contar(bd.q, claveIp('autorizar', ip), 3600) > 120) throw new Fallo(429, 'Demasiados intentos. Espera un rato y vuelve a probar.');
    const r = await oauth.solicitud(d ? String(d.consulta ?? '') : new URL(req.url).search.slice(1), base);
    if ('redirigir' in r) return json({ url: r.redirigir });
    if (!d) return json({ solicitud: oauth.describir(r), cuenta: (await datosCuenta(bd.q, s.usuario)).nombre, csrf: fichaCsrf(s.sesion) });
    return json({ url: await oauth.decidir(s.usuario, r, { aceptar: d.aceptar === true, escribir: d.escribir === true }, base) });
  }

  // --- rutas ------------------------------------------------------------------------------------------

  async function atender(req: Request, ip: string): Promise<Response> {
    const url = new URL(req.url), base = direccion(req, op), m = req.method;
    if (url.pathname === '/mcp') return agente(req, base);
    const publica = await oauth.atender(req, url.pathname, base, ip);
    if (publica) return publica;

    let partes: string[];
    try { partes = url.pathname.split('/').slice(2).map(decodeURIComponent); } catch { throw new Fallo(400, 'La dirección no es válida.'); }
    const [seccion, id, sub, extra] = partes;
    const es = (metodo: string, largo: number) => m === metodo && partes.length === largo;

    if (seccion === 'ver') {
      if (es('GET', 1)) return ver(req);
      if (id === 'comentarios') {
        if (m !== 'GET' && !mismoSitio(req)) throw rechazo();
        return comentar(req, await comentarios.comoVisita(req.headers.get('x-enlace'), ip), partes.slice(2));
      }
      if (es('GET', 3) && id === 'texturas' && /^[0-9a-f]{64}$/.test(sub)) return ver(req, sub);
      return noDisponible();
    }
    if (seccion === 'entrada' && es('GET', 1)) return json({ google: !!op.google, contacto: op.contacto ?? null, solicitud: op.registro !== 'abierto' });
    if (seccion === 'entrar' && es('POST', 1)) return entrar(req, ip);
    if (seccion === 'google' && id === 'iniciar' && es('POST', 2)) return empezarGoogle(req, ip, base);
    if (seccion === 'google' && id === 'callback' && es('GET', 2)) return terminarGoogle(req, ip, base);
    if (seccion === 'autorizar' && (es('GET', 1) || es('POST', 1))) return autorizacion(req, ip, base);

    if (seccion === 'sincronizar') return sincronizar(req, base, partes.slice(1)); // el programa de escritorio, con su propio token

    const { usuario, sesion } = await sesionDe(req);
    const huella = (h: string | undefined) => (h && /^[0-9a-f]{64}$/.test(h) ? h : undefined);
    if (seccion === 'sesion' && es('GET', 1)) {
      const cuenta = await datosCuenta(bd.q, usuario);
      return json({ cuenta, csrf: fichaCsrf(sesion), limites: { ...lim, porUsuario: await proyectos.topeDe(bd.q, usuario) }, google: !!op.google, mcp: oauth.recursoDe(base) });
    }
    if (seccion === 'salir' && es('POST', 1)) {
      const { todas } = await leerJson(req, 1024).catch(() => ({ todas: false }));
      await bd.q(todas === true ? 'delete from sesiones where usuario_id = $2 or hash = $1' : 'delete from sesiones where hash = $1 and usuario_id = $2', [resumen(sesion), usuario]);
      return json({ ok: true }, 200, { 'set-cookie': galleta('', 0) });
    }
    if (seccion === 'google' && es('DELETE', 1)) { await cuentas.desvincular(usuario); return json({ ok: true }); }
    if (seccion === 'cuenta' && es('DELETE', 1)) {
      if ((await leerJson(req, 1024)).confirmar !== 'BORRAR') throw new Fallo(400, 'Escribe BORRAR para confirmar.');
      await cuentas.borrar(usuario);
      return json({ ok: true }, 200, { 'set-cookie': galleta('', 0) });
    }
    if (seccion === 'admin') {
      if (es('GET', 1)) return json({ ...(await cuentas.estadisticas(usuario)), avisos: await avisos.estado() });
      if (es('PUT', 2) && id === 'avisos') { await cuentas.administrar(usuario); await avisos.activar((await leerJson(req, 1024)).activo === true); return json({ avisos: await avisos.estado() }); }
      if (es('POST', 2) && id === 'invitados') return json(await cuentas.invitar(usuario, await leerJson(req, 4096)), 201);
      if (es('DELETE', 3) && id === 'invitados' && UUID.test(sub)) { await cuentas.quitarInvitado(usuario, sub); return json({ ok: true }); }
      if (id === 'solicitudes' && UUID.test(sub)) {
        if (es('POST', 4) && extra === 'aprobar') return json(await cuentas.aprobar(usuario, sub));
        if (es('POST', 4) && extra === 'rechazar') { await cuentas.rechazar(usuario, sub); return json({ ok: true }); }
        if (es('DELETE', 3)) { await cuentas.eliminarSolicitud(usuario, sub); return json({ ok: true }); }
      }
      if (es('PUT', 2) && UUID.test(id)) { await cuentas.suspender(usuario, id, (await leerJson(req, 1024)).suspender === true); return json(await cuentas.estadisticas(usuario)); }
    }
    if (seccion === 'agentes') {
      if (es('GET', 1)) return json({ agentes: await oauth.conexiones(usuario) });
      if (es('DELETE', 2) && UUID.test(id)) { await oauth.desconectar(usuario, id); return json({ ok: true }); }
    }
    if (seccion === 'compartidos') {
      if (es('GET', 1)) return json({ compartidos: await compartidos.listar(usuario) });
      if (es('POST', 1)) {
        const e = await compartidos.porToken(req.headers.get('x-enlace'));
        return e ? json({ nombre: await compartidos.agregar(usuario, e.id) }, 201) : noDisponible();
      }
      if (id && UUID.test(id)) {
        if (es('DELETE', 2)) { await compartidos.quitar(usuario, id); return json({ ok: true }); }
        if (sub === 'comentarios') return comentar(req, await comentarios.comoCuenta(usuario, id), partes.slice(3));
        if (sub === 'copia' && es('POST', 3)) return json({ proyecto: await proyectos.uno(usuario, await compartidos.copiar(usuario, id)) }, 201);
        if (sub === 'ver' && (es('GET', 3) || (es('GET', 4) && huella(extra)))) {
          const e = await compartidos.exigir(usuario, id);
          return entregar(req, e.proyecto_id, huella(extra), e.comentarios === 'no' ? {} : { 'x-comentarios': '1' });
        }
      }
    }
    if (seccion === 'proyectos') {
      const uno = async (pid: string, estado = 200, mas = {}) => json({ ...mas, proyecto: await proyectos.uno(usuario, pid) }, estado);
      if (es('GET', 1)) {
        // el panel abierto repite esta consulta con la huella de lo que ya tiene: sin cambios, la respuesta va vacía
        const datos = { proyectos: await proyectos.listar(usuario), solicitudes: await cuentas.solicitudesPendientes(usuario) }, etag = `"${resumen(JSON.stringify(datos)).slice(0, 32)}"`;
        return req.headers.get('if-none-match')?.replace(/^W\//, '') === etag ? new Response(null, { status: 304, headers: { etag, 'cache-control': 'no-store' } }) : json(datos, 200, { etag });
      }
      if (es('POST', 1)) return uno(await proyectos.crear(usuario, { project: abrirMcad(await leerCuerpo(req, lim.cuerpo), lim), catalogo: [], notas: [] }), 201);
      if (es('POST', 2) && id === 'nuevo') return uno(await edicion.nuevo(usuario, (await leerJson(req, 4096)).nombre), 201);
      if (id && UUID.test(id)) {
        // el panel manda la revisión que está mostrando; sin ella se acepta, como en la primera versión
        const vista = Number(req.headers.get('x-revision')), revision = Number.isInteger(vista) && vista > 0 ? vista : undefined;
        if (es('PUT', 2)) {
          const nuevo = abrirMcad(await leerCuerpo(req, lim.cuerpo), lim);
          await proyectos.modificar(usuario, id, { revision, motivo: 'Reemplazar el archivo', siempre: true }, (e) => { e.project = nuevo; });
          return uno(id);
        }
        if (es('DELETE', 2)) { await proyectos.borrar(usuario, id); return json({ ok: true }); }
        if (sub === 'ver' && (es('GET', 3) || (es('GET', 4) && huella(extra)))) {
          await proyectos.exigir(usuario, id);
          const r = await entregar(req, id, huella(extra), { 'x-comentarios': '1' });
          // solo a quien es dueño: quien mira por un enlace no sabe si hay agentes de por medio
          if (r.status === 200 && !extra && await proyectos.ultimoDeAgente(id)) r.headers.set('x-cambio', 'agente');
          return r;
        }
        if (sub === 'edicion' && es('GET', 3)) return edicion.abrir(req, usuario, id);
        if (sub === 'edicion' && es('POST', 3)) return json(await edicion.guardar(usuario, id, await leerJson(req, lim.cuerpo)));
        if (sub === 'revision' && es('GET', 3)) return json(checkDesign((await proyectos.leer(usuario, id)).project));
        if (sub === 'comentarios') return comentar(req, await comentarios.comoDueno(usuario, id), partes.slice(3));
        if (sub === 'muros' && es('GET', 3)) return json({ habitaciones: murosPorHabitacion((await proyectos.leer(usuario, id)).project.plan) });
        if (sub === 'notas' && es('PUT', 3)) {
          const notas = leerNotas((await leerJson(req)).notas, lim);
          if (typeof notas === 'string') throw new Fallo(422, notas);
          await proyectos.modificar(usuario, id, { revision, motivo: 'Notas' }, (e) => { e.notas = notas; });
          return uno(id);
        }
        if (sub === 'catalogo' && es('PUT', 3)) {
          const nuevo = parseCatalog(await leerJson(req, 1024 * 1024));
          await proyectos.modificar(usuario, id, { motivo: 'Texturas' }, (e) => {
            const { usadas } = texturasUsadas(e.project, []);
            e.catalogo = [...nuevo.filter((c) => usadas.includes(c.id)), ...e.catalogo.filter((c) => !nuevo.some((n) => n.id === c.id))];
          });
          return uno(id);
        }
        if (sub === 'texturas' && es('PUT', 4)) {
          if (!isTextureName(extra)) throw new Fallo(422, 'El nombre de la imagen no es válido.');
          const datos = await leerCuerpo(req, lim.imagen), tipo = tipoImagen(datos);
          if (!tipo) throw new Fallo(422, `«${extra}» no es una imagen PNG, JPG o WebP.`);
          await proyectos.textura(usuario, id, { archivo: extra, tipo, datos });
          return uno(id);
        }
        if (sub === 'archivo' && es('GET', 3)) {
          const a = await proyectos.archivo(usuario, id), nombre = mcadFileName(a.nombre);
          return new Response(new Uint8Array(a.datos), { headers: { 'content-type': 'application/octet-stream', 'content-encoding': 'gzip', 'content-disposition': `attachment; filename="proyecto.mcad"; filename*=UTF-8''${encodeURIComponent(nombre).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`, 'cache-control': 'no-store' } });
        }
        if (sub === 'versiones' && es('GET', 3)) return json({ versiones: await proyectos.versiones(usuario, id) });
        if (sub === 'versiones' && es('POST', 3)) { await proyectos.restaurar(usuario, id, Number((await leerJson(req)).version), { revision }); return uno(id); }
        if (sub === 'enlaces' && es('POST', 3)) {
          const { etiqueta, dias, copia, comentarios: permiso } = await leerJson(req);
          if (!(dias === null || (Number.isInteger(dias) && dias >= 1 && dias <= 3650))) throw new Fallo(400, 'La caducidad debe ser un número de días entre 1 y 3650, o ninguna.');
          return uno(id, 201, { token: await proyectos.crearEnlace(usuario, id, { etiqueta: typeof etiqueta === 'string' ? etiqueta.trim().slice(0, 60) : '', dias, copia: copia === true, comentarios: leerPermiso(permiso) }) });
        }
      }
    }
    if (seccion === 'enlaces' && es('DELETE', 2) && UUID.test(id)) { await proyectos.revocarEnlace(usuario, id); return json({ ok: true }); }
    throw new Fallo(404, 'No existe.');
  }

  return async (req, ip) => {
    try { const r = await atender(req, ip); await avisos.revisar(); return r; } catch (e) {
      if (e instanceof Fallo) return json({ error: e.message }, e.estado);
      // sin datos de la petición: los errores pueden acabar en un registro
      console.error('Error interno:', (e as Error).name, (e as { code?: string }).code ?? '', (e as Error).message);
      return json({ error: 'El servicio no está disponible por ahora. Inténtalo de nuevo en unos minutos.' }, 503);
    }
  };
}
