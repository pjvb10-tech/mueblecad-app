import { gunzipSync, gzipSync } from 'node:zlib';
import { parseCatalog, type TextureItem } from '../../src/core/finish';
import { isTextureName } from '../../src/core/floor';
import { MCAD_FORMAT, MCAD_VERSION, McadError, parseMcad } from '../../src/core/mcad';
import { validatePart } from '../../src/core/solids';
import type { Project } from '../../src/core/types';
import { aPublico, leerNotas, murosPorHabitacion, texturasUsadas, VERSION_PUBLICO, type Nota } from '../publico';
import type { BD, Consulta, Fila } from './bd';
import { crearSesion } from './dueno';
import { LIMITES, type Limites } from './limites';
import { fichaCsrf, FORMA_SECRETO, iguales, resumen, secreto } from './seguridad';

const COOKIE = '__Host-mcad'; // el prefijo obliga al navegador a exigir Secure, Path=/ y este mismo sitio
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Error previsto, con un mensaje para mostrar tal cual. */
class Fallo extends Error { constructor(readonly estado: number, mensaje: string) { super(mensaje); } }

const mb = (b: number) => `${(b / 1048576).toLocaleString('es', { maximumFractionDigits: 1 })} MB`;
const json = (datos: unknown, estado = 200, cabeceras: Record<string, string> = {}) =>
  new Response(JSON.stringify(datos), { status: estado, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cabeceras } });

/** Lee el cuerpo sin pasar nunca del tope, diga lo que diga Content-Length. */
async function leerCuerpo(req: Request, max: number): Promise<Buffer> {
  const grande = () => new Fallo(413, `El archivo es demasiado grande: el máximo es ${mb(max)} (comprimido).`);
  if (Number(req.headers.get('content-length') ?? 0) > max) throw grande();
  const trozos: Uint8Array[] = [];
  let n = 0;
  if (req.body) for await (const t of req.body as unknown as AsyncIterable<Uint8Array>) {
    // lo que sobra se lee y se tira: cortar la conexión a mitad impediría que el navegador reciba el mensaje
    if ((n += t.length) <= max) trozos.push(t); else if (n > max + 8 * 1024 * 1024) break;
  }
  if (n > max) throw grande();
  return Buffer.concat(trozos);
}
async function leerJson(req: Request, max = 64 * 1024): Promise<any> {
  const b = await leerCuerpo(req, max);
  try {
    const v = JSON.parse(b.toString('utf8'));
    if (v && typeof v === 'object') return v;
  } catch { /* abajo */ }
  throw new Fallo(400, 'La petición no es válida.');
}

/** Lee y valida un .mcad (con o sin gzip) usando el mismo lector que la aplicación. */
function abrirMcad(cuerpo: Buffer, lim: Limites): Project {
  let texto = cuerpo;
  if (cuerpo[0] === 0x1f && cuerpo[1] === 0x8b) {
    try { texto = gunzipSync(cuerpo, { maxOutputLength: lim.mcad }); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new Fallo(413, `El proyecto es demasiado grande: el máximo es ${mb(lim.mcad)} sin comprimir.`);
      throw new Fallo(422, 'El archivo está dañado y no se pudo descomprimir.');
    }
  }
  let p: Project;
  try { p = parseMcad(texto.toString('utf8')); } catch (e) {
    throw new Fallo(422, e instanceof McadError ? e.message : 'El archivo no es un proyecto de MuebleCAD.');
  }
  for (const q of p.parts) {
    const error = !q || typeof q !== 'object' || typeof q.name !== 'string' ? 'hay una pieza sin nombre' : validatePart(q);
    if (error) throw new Fallo(422, `El proyecto tiene una pieza no válida: ${error}`);
  }
  if (p.materials.some((m) => !m || typeof m.id !== 'string' || typeof m.name !== 'string')) throw new Fallo(422, 'El proyecto tiene un material no válido.');
  if (p.plan?.rooms?.some((r) => !(r.x1 - r.x0 <= 200_000 && r.z1 - r.z0 <= 200_000))) throw new Fallo(422, 'El plano tiene una habitación con medidas no válidas.');
  return p;
}
const guardable = (project: Project) => gzipSync(JSON.stringify({ formato: MCAD_FORMAT, version: MCAD_VERSION, project }), { level: 9 });
const leerGuardado = (b: Uint8Array): Project => parseMcad(gunzipSync(b).toString('utf8'));

/** Lo derivado de un proyecto: la versión para visitantes y las texturas que faltan. */
function derivar(project: Project, catalogo: TextureItem[], notas: Nota[], texturas: { archivo: string; hash: string }[], actualizado: Date) {
  try {
    const t = texturasUsadas(project, catalogo);
    const texto = JSON.stringify(aPublico(project, { catalogo, notas, texturas, actualizado }));
    return {
      publico: gzipSync(texto, { level: 9 }), etag: `"${resumen(texto).slice(0, 32)}"`,
      faltan: { usadas: t.usadas, sinCatalogo: t.sinCatalogo, archivos: t.archivos.filter((a) => !texturas.some((x) => x.archivo === a)) },
    };
  } catch (e) {
    console.error('No se pudo preparar un proyecto:', (e as Error).name);
    throw new Fallo(422, 'El proyecto tiene datos que no se pudieron leer. Ábrelo en MuebleCAD, guárdalo otra vez y vuelve a subirlo.');
  }
}

/** Tipo de una imagen por sus primeros bytes (no se confía en el nombre). */
function tipoImagen(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export type App = (req: Request, ip: string) => Promise<Response>;

/** Toda la API. No depende de Vercel ni del tipo de base: recibe una petición estándar y devuelve una respuesta estándar. */
export function crearApp(bd: BD, lim: Limites = LIMITES): App {
  // --- sesión del dueño ---------------------------------------------------------------------------

  const mismoSitio = (req: Request) => {
    try { return new URL(req.headers.get('origin') ?? '').host === req.headers.get('host'); } catch { return false; }
  };
  const galleta = (valor: string, segundos: number) => `${COOKIE}=${valor}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${segundos}`;

  async function entrar(req: Request, ip: string): Promise<Response> {
    if (!mismoSitio(req)) throw new Fallo(403, 'Petición rechazada por seguridad. Recarga la página.');
    const { clave } = await leerJson(req, 2048);
    const quien = `entrar:${resumen(ip).slice(0, 32)}`;
    const ventana = `${lim.ventanaIntentosMin} minutes`;
    // se cuenta antes de comprobar, en una sola sentencia: las peticiones simultáneas no se saltan el tope
    const [{ cuenta }] = await bd.q(
      `insert into intentos (clave) values ($1) on conflict (clave) do update set
         cuenta = case when intentos.desde < now() - $2::interval then 1 else intentos.cuenta + 1 end,
         desde = case when intentos.desde < now() - $2::interval then now() else intentos.desde end
       returning cuenta`, [quien, ventana]);
    if (cuenta > lim.intentos) throw new Fallo(429, `Demasiados intentos. Espera ${lim.ventanaIntentosMin} minutos y vuelve a probar.`);
    const [u] = typeof clave === 'string' && FORMA_SECRETO.test(clave.trim()) ? await bd.q('select id from usuarios where clave_hash = $1', [resumen(clave.trim())]) : [];
    if (!u) throw new Fallo(401, 'La clave no es correcta.');
    await bd.q('delete from intentos where clave = $1 or desde < now() - $2::interval', [quien, ventana]);
    await bd.q('delete from sesiones where caduca < now()', []);
    const sesion = await crearSesion(bd.q, u.id, lim.sesionDias);
    return json({ ok: true }, 200, { 'set-cookie': galleta(sesion, lim.sesionDias * 86400) });
  }

  async function sesionDe(req: Request): Promise<{ usuario: string; nombre: string; sesion: string }> {
    const sesion = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`).exec(req.headers.get('cookie') ?? '')?.[1];
    const [u] = sesion ? await bd.q('select u.id, u.nombre from sesiones s join usuarios u on u.id = s.usuario_id where s.hash = $1 and s.caduca > now()', [resumen(sesion)]) : [];
    if (!u) throw new Fallo(401, 'Entra con tu clave para continuar.');
    // además de SameSite=Strict: toda escritura debe venir de este sitio y traer la ficha de la sesión
    if (req.method !== 'GET' && !(mismoSitio(req) && iguales(req.headers.get('x-csrf') ?? '', fichaCsrf(sesion!)))) throw new Fallo(403, 'Petición rechazada por seguridad. Recarga la página.');
    return { usuario: u.id, nombre: u.nombre, sesion: sesion! };
  }

  // --- proyectos ------------------------------------------------------------------------------------

  /** Bloquea al usuario hasta el final de la transacción: sus subidas pasan de a una y los topes se comprueban sobre datos ya escritos. */
  const bloquear = (q: Consulta, usuario: string) => q('select id from usuarios where id = $1 for no key update', [usuario]);

  async function propio(q: Consulta, usuario: string, id: string, campos: string): Promise<Fila> {
    const [p] = await q(`select ${campos} from proyectos where id = $1 and usuario_id = $2`, [id, usuario]);
    if (!p) throw new Fallo(404, 'Ese proyecto no existe.');
    return p;
  }

  const pesos = (q: Consulta, usuario: string) => q(
    `select p.id, (octet_length(p.contenido) + octet_length(p.publico) + coalesce((select sum(octet_length(t.datos)) from texturas t where t.proyecto_id = p.id), 0))::int as bytes
     from proyectos p where p.usuario_id = $1`, [usuario]);

  /** Se llama tras escribir y dentro de la transacción: si algo se pasa, se deshace todo. */
  async function comprobarEspacio(q: Consulta, usuario: string, id: string) {
    const filas = await pesos(q, usuario);
    if (filas.find((f) => f.id === id)!.bytes > lim.porProyecto) throw new Fallo(413, `El proyecto pasa de ${mb(lim.porProyecto)} con sus texturas. No se guardó el cambio.`);
    if (filas.reduce((s, f) => s + f.bytes, 0) > lim.porUsuario) throw new Fallo(413, `No queda espacio: tus proyectos pueden ocupar ${mb(lim.porUsuario)} en total. Borra alguno e inténtalo de nuevo.`);
  }

  /** Aplica un cambio a un proyecto propio y rehace lo que ven los visitantes. */
  async function cambiar(usuario: string, id: string, cambio: { project?: Project; catalogo?: TextureItem[]; notas?: Nota[]; textura?: { archivo: string; tipo: string; datos: Buffer } }) {
    await bd.tx(async (q) => {
      await bloquear(q, usuario);
      const p = await propio(q, usuario, id, 'contenido, catalogo, notas');
      const project = cambio.project ?? leerGuardado(p.contenido);
      const t = cambio.textura;
      if (t) {
        if (!texturasUsadas(project, parseCatalog(p.catalogo)).archivos.includes(t.archivo)) throw new Fallo(422, 'El proyecto no usa esa textura.');
        await q('insert into texturas (proyecto_id, archivo, hash, tipo, datos) values ($1, $2, $3, $4, $5) on conflict (proyecto_id, archivo) do update set hash = excluded.hash, tipo = excluded.tipo, datos = excluded.datos', [id, t.archivo, resumen(t.datos), t.tipo, t.datos]);
      }
      let catalogo = parseCatalog(p.catalogo);
      if (cambio.catalogo) {
        const { usadas } = texturasUsadas(project, []);
        catalogo = [...cambio.catalogo.filter((c) => usadas.includes(c.id)), ...catalogo.filter((c) => !cambio.catalogo!.some((n) => n.id === c.id))];
      }
      const notas = cambio.notas ?? (p.notas as Nota[]);
      const ahora = new Date();
      const d = derivar(project, catalogo, notas, (await q('select archivo, hash from texturas where proyecto_id = $1', [id])) as { archivo: string; hash: string }[], ahora);
      await q(
        `update proyectos set nombre = $2, catalogo = $3::jsonb, notas = $4::jsonb, faltan = $5::jsonb, publico = $6, publico_etag = $7, publico_version = $8, actualizado = $9, revision = revision + 1 where id = $1`,
        [id, nombreDe(project), JSON.stringify(catalogo), JSON.stringify(notas), JSON.stringify(d.faltan), d.publico, d.etag, VERSION_PUBLICO, ahora.toISOString()]);
      if (cambio.project) await q('update proyectos set contenido = $2 where id = $1', [id, guardable(project)]);
      await comprobarEspacio(q, usuario, id);
    });
    return json({ proyecto: (await listar(usuario, id))[0] });
  }
  const nombreDe = (p: Project) => p.name.trim().slice(0, 120) || 'Proyecto sin nombre';

  async function crear(usuario: string, project: Project): Promise<Response> {
    const contenido = guardable(project), ahora = new Date(), d = derivar(project, [], [], [], ahora);
    const id = await bd.tx(async (q) => {
      await bloquear(q, usuario);
      const [{ n }] = await q('select count(*)::int as n from proyectos where usuario_id = $1', [usuario]);
      if (n >= lim.proyectos) throw new Fallo(409, `Ya tienes ${n} proyectos en línea y el máximo es ${lim.proyectos}. Borra uno que no necesites o reemplaza uno existente; no se ha borrado nada.`);
      const [p] = await q(
        `insert into proyectos (usuario_id, nombre, contenido, faltan, publico, publico_etag, publico_version, creado, actualizado) values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $8) returning id`,
        [usuario, nombreDe(project), contenido, JSON.stringify(d.faltan), d.publico, d.etag, VERSION_PUBLICO, ahora.toISOString()]);
      await comprobarEspacio(q, usuario, p.id);
      return p.id as string;
    });
    return json({ proyecto: (await listar(usuario, id))[0] }, 201);
  }

  async function listar(usuario: string, id?: string) {
    const filas = await bd.q('select id, nombre, notas, faltan, actualizado from proyectos where usuario_id = $1 and ($2::uuid is null or id = $2::uuid) order by actualizado desc', [usuario, id ?? null]);
    const enlaces = await bd.q('select e.id, e.proyecto_id, e.etiqueta, e.creado, e.caduca, (e.caduca is not null and e.caduca <= now()) as caducado from enlaces e join proyectos p on p.id = e.proyecto_id where p.usuario_id = $1 and e.revocado is null order by e.creado desc', [usuario]);
    const bytes = new Map((await pesos(bd.q, usuario)).map((f) => [f.id, f.bytes]));
    return filas.map((p) => ({
      id: p.id, nombre: p.nombre, notas: p.notas, faltan: p.faltan, actualizado: p.actualizado, bytes: bytes.get(p.id) ?? 0,
      enlaces: enlaces.filter((e) => e.proyecto_id === p.id).map(({ proyecto_id: _, ...e }) => e),
    }));
  }

  async function crearEnlace(usuario: string, id: string, req: Request): Promise<Response> {
    const { etiqueta, dias } = await leerJson(req);
    if (!(dias === null || (Number.isInteger(dias) && dias >= 1 && dias <= 3650))) throw new Fallo(400, 'La caducidad debe ser un número de días entre 1 y 3650, o ninguna.');
    const token = secreto();
    await bd.tx(async (q) => {
      await bloquear(q, usuario);
      await propio(q, usuario, id, 'id');
      const [{ n }] = await q('select count(*)::int as n from enlaces where proyecto_id = $1 and revocado is null', [id]);
      if (n >= lim.enlaces) throw new Fallo(409, `Este proyecto ya tiene ${n} enlaces. Revoca alguno antes de crear otro.`);
      await q("insert into enlaces (proyecto_id, token_hash, etiqueta, caduca) values ($1, $2, $3, now() + $4::int * interval '1 day')", [id, resumen(token), typeof etiqueta === 'string' ? etiqueta.trim().slice(0, 60) : '', dias]);
    });
    return json({ token, proyecto: (await listar(usuario, id))[0] }, 201);
  }

  // --- visitante ------------------------------------------------------------------------------------

  /** La misma respuesta para un enlace mal escrito, inexistente, caducado o revocado: no se da ninguna pista. */
  const noDisponible = () => json({ error: 'Este enlace no está disponible. Pide uno nuevo a quien te lo envió.' }, 404);

  /**
   * El navegador guarda copia pero debe preguntar siempre antes de usarla (no-cache) y la respuesta 304 pasa por esta misma comprobación:
   * así se ahorra transferencia y la revocación rige desde la siguiente apertura.
   */
  const cacheable = (etag: string) => ({ etag, 'cache-control': 'private, no-cache', vary: 'X-Enlace, Accept-Encoding' });

  async function ver(req: Request, hash?: string): Promise<Response> {
    const token = req.headers.get('x-enlace') ?? '';
    if (!FORMA_SECRETO.test(token)) return noDisponible();
    const [p] = await bd.q('select p.id, p.publico_etag, p.publico_version from enlaces e join proyectos p on p.id = e.proyecto_id where e.token_hash = $1 and e.revocado is null and (e.caduca is null or e.caduca > now())', [resumen(token)]);
    if (!p) return noDisponible();
    if (hash) {
      if (req.headers.get('if-none-match') === `"${hash}"`) return new Response(null, { status: 304, headers: cacheable(`"${hash}"`) });
      const [t] = await bd.q('select tipo, datos from texturas where proyecto_id = $1 and hash = $2 limit 1', [p.id, hash]);
      return t ? new Response(Buffer.from(t.datos), { headers: { 'content-type': t.tipo, ...cacheable(`"${hash}"`) } }) : noDisponible();
    }
    let etag: string = p.publico_etag, cuerpo: Buffer | undefined;
    if (p.publico_version !== VERSION_PUBLICO) { // la guardó una versión anterior del programa: se rehace con las reglas de hoy
      const [x] = await bd.q('select contenido, catalogo, notas, actualizado from proyectos where id = $1', [p.id]);
      const d = derivar(leerGuardado(x.contenido), parseCatalog(x.catalogo), x.notas, (await bd.q('select archivo, hash from texturas where proyecto_id = $1', [p.id])) as { archivo: string; hash: string }[], new Date(x.actualizado));
      await bd.q('update proyectos set publico = $2, publico_etag = $3, publico_version = $4 where id = $1 and actualizado = $5', [p.id, d.publico, d.etag, VERSION_PUBLICO, new Date(x.actualizado).toISOString()]);
      cuerpo = d.publico; etag = d.etag;
    }
    if (req.headers.get('if-none-match')?.replace(/^W\//, '') === etag) return new Response(null, { status: 304, headers: cacheable(etag) });
    if (!cuerpo) {
      const [x] = await bd.q('select publico, publico_etag from proyectos where id = $1', [p.id]);
      if (!x) return noDisponible();
      cuerpo = Buffer.from(x.publico); etag = x.publico_etag;
    }
    const comprimido = /\bgzip\b/.test(req.headers.get('accept-encoding') ?? '');
    return new Response(new Uint8Array(comprimido ? cuerpo : gunzipSync(cuerpo)), { headers: { 'content-type': 'application/json; charset=utf-8', ...(comprimido ? { 'content-encoding': 'gzip' } : {}), ...cacheable(etag) } });
  }

  // --- rutas ------------------------------------------------------------------------------------------

  async function atender(req: Request, ip: string): Promise<Response> {
    let partes: string[];
    try { partes = new URL(req.url).pathname.split('/').slice(2).map(decodeURIComponent); } catch { throw new Fallo(400, 'La dirección no es válida.'); }
    const [seccion, id, sub, extra] = partes, m = req.method;
    const es = (metodo: string, largo: number) => m === metodo && partes.length === largo;

    if (seccion === 'ver') {
      if (es('GET', 1)) return ver(req);
      if (es('GET', 3) && id === 'texturas' && /^[0-9a-f]{64}$/.test(sub)) return ver(req, sub);
      return noDisponible();
    }
    if (seccion === 'entrar' && es('POST', 1)) return entrar(req, ip);

    const { usuario, nombre, sesion } = await sesionDe(req);
    if (seccion === 'sesion' && es('GET', 1)) return json({ nombre, csrf: fichaCsrf(sesion), limites: lim });
    if (seccion === 'salir' && es('POST', 1)) {
      await bd.q('delete from sesiones where hash = $1', [resumen(sesion)]);
      return json({ ok: true }, 200, { 'set-cookie': galleta('', 0) });
    }
    if (seccion === 'proyectos') {
      if (es('GET', 1)) return json({ proyectos: await listar(usuario) });
      if (es('POST', 1)) return crear(usuario, abrirMcad(await leerCuerpo(req, lim.cuerpo), lim));
      if (id && UUID.test(id)) {
        if (es('PUT', 2)) return cambiar(usuario, id, { project: abrirMcad(await leerCuerpo(req, lim.cuerpo), lim) });
        if (es('DELETE', 2)) {
          if (!(await bd.q('delete from proyectos where id = $1 and usuario_id = $2 returning id', [id, usuario])).length) throw new Fallo(404, 'Ese proyecto no existe.');
          return json({ ok: true });
        }
        if (sub === 'muros' && es('GET', 3)) return json({ habitaciones: murosPorHabitacion(leerGuardado((await propio(bd.q, usuario, id, 'contenido')).contenido).plan) });
        if (sub === 'notas' && es('PUT', 3)) {
          const notas = leerNotas((await leerJson(req)).notas, lim);
          if (typeof notas === 'string') throw new Fallo(422, notas);
          return cambiar(usuario, id, { notas });
        }
        if (sub === 'catalogo' && es('PUT', 3)) return cambiar(usuario, id, { catalogo: parseCatalog(await leerJson(req, 1024 * 1024)) });
        if (sub === 'texturas' && es('PUT', 4)) {
          if (!isTextureName(extra)) throw new Fallo(422, 'El nombre de la imagen no es válido.');
          const datos = await leerCuerpo(req, lim.imagen), tipo = tipoImagen(datos);
          if (!tipo) throw new Fallo(422, `«${extra}» no es una imagen PNG, JPG o WebP.`);
          return cambiar(usuario, id, { textura: { archivo: extra, tipo, datos } });
        }
        if (sub === 'enlaces' && es('POST', 3)) return crearEnlace(usuario, id, req);
      }
    }
    if (seccion === 'enlaces' && es('DELETE', 2) && UUID.test(id)) {
      const r = await bd.q('update enlaces e set revocado = now() from proyectos p where p.id = e.proyecto_id and e.id = $1 and p.usuario_id = $2 and e.revocado is null returning e.id', [id, usuario]);
      if (!r.length) throw new Fallo(404, 'Ese enlace no existe.');
      return json({ ok: true });
    }
    throw new Fallo(404, 'No existe.');
  }

  return async (req, ip) => {
    try { return await atender(req, ip); } catch (e) {
      if (e instanceof Fallo) return json({ error: e.message }, e.estado);
      // sin datos de la petición: los errores pueden acabar en un registro
      console.error('Error interno:', (e as Error).name, (e as { code?: string }).code ?? '', (e as Error).message);
      return json({ error: 'El servicio no está disponible por ahora. Inténtalo de nuevo en unos minutos.' }, 503);
    }
  };
}
