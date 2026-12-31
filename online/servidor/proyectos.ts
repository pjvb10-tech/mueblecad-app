import { gunzipSync, gzipSync } from 'node:zlib';
import { parseCatalog, type TextureItem } from '../../src/core/finish';
import { MCAD_FORMAT, MCAD_VERSION, McadError, parseMcad } from '../../src/core/mcad';
import { validatePart } from '../../src/core/solids';
import type { Project } from '../../src/core/types';
import { aPublico, texturasUsadas, VERSION_PUBLICO, type Nota } from '../publico';
import type { BD, Consulta, Fila } from './bd';
import { candadoGlobal, Fallo, mb } from './comun';
import type { Limites } from './limites';
import { resumen, secreto } from './seguridad';

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Lo que cambia de un proyecto. Las funciones de edición lo modifican en el sitio. */
export interface Estado { project: Project; catalogo: TextureItem[]; notas: Nota[] }
export interface Leido extends Estado { id: string; nombre: string; revision: number; actualizado: Date }

/** Comprueba un proyecto venga de un archivo o de un agente, con las reglas de la aplicación. */
function validar(p: Project, lim: Limites) {
  if (p.parts.length > lim.piezas) throw new Fallo(413, `El proyecto tiene ${p.parts.length} piezas y el máximo es ${lim.piezas}.`);
  for (const q of p.parts) {
    const error = !q || typeof q !== 'object' || typeof q.name !== 'string' ? 'hay una pieza sin nombre' : validatePart(q);
    if (error) throw new Fallo(422, `El proyecto tiene una pieza no válida: ${error}`);
  }
  if (p.materials.some((m) => !m || typeof m.id !== 'string' || typeof m.name !== 'string')) throw new Fallo(422, 'El proyecto tiene un material no válido.');
  // el contorno de cada habitación se calcula en una cuadrícula de 5 mm: una caja absurda agotaría la memoria del servidor
  const cajas = (p.plan?.rooms ?? []).map((r) => (r.x1 - r.x0) * (r.z1 - r.z0));
  if (cajas.length > 200 || cajas.some((a) => !(a > 0 && a <= 5e8)) || cajas.reduce((x, a) => x + a, 0) > 3e9 || (p.plan?.walls?.length ?? 0) > 5000) throw new Fallo(422, 'El plano tiene habitaciones con medidas no válidas o demasiado grandes (máximo 500 m² cada una).');
}

/** Lee y valida un .mcad (con o sin gzip) usando el mismo lector que la aplicación. */
export function abrirMcad(cuerpo: Buffer, lim: Limites): Project {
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
  validar(p, lim);
  return p;
}

const comoTexto = (project: Project) => JSON.stringify({ formato: MCAD_FORMAT, version: MCAD_VERSION, project });
const comprimir = (texto: string) => gzipSync(texto, { level: 9 });
export const descomprimir = (b: Uint8Array) => gunzipSync(b).toString('utf8');
const nombreDe = (p: Project) => p.name.trim().slice(0, 120) || 'Proyecto sin nombre';

/** Lo derivado de un proyecto: la versión para visitantes y las texturas que faltan. */
function derivar({ project, catalogo, notas }: Estado, texturas: { archivo: string; hash: string }[], actualizado: Date) {
  try {
    const t = texturasUsadas(project, catalogo);
    const texto = JSON.stringify(aPublico(project, { catalogo, notas, texturas, actualizado }));
    return {
      publico: comprimir(texto), etag: `"${resumen(texto).slice(0, 32)}"`,
      faltan: { usadas: t.usadas, sinCatalogo: t.sinCatalogo, archivos: t.archivos.filter((a) => !texturas.some((x) => x.archivo === a)) },
    };
  } catch (e) {
    console.error('No se pudo preparar un proyecto:', (e as Error).name);
    throw new Fallo(422, 'El proyecto tiene datos que no se pudieron leer. Ábrelo en MuebleCAD, guárdalo otra vez y vuelve a subirlo.');
  }
}

/** Lo que ocupa un proyecto `p`: contenido, versión pública, texturas e historial. */
export const PESO = `(octet_length(p.contenido) + octet_length(p.publico)
    + coalesce((select sum(octet_length(t.datos)) from texturas t where t.proyecto_id = p.id), 0)
    + coalesce((select sum(octet_length(v.contenido)) from versiones v where v.proyecto_id = p.id), 0))`;

export type Proyectos = ReturnType<typeof crearProyectos>;

/** Todo lo que lee o escribe proyectos: lo usan el panel y los agentes, con los mismos topes. Cada función recibe el usuario y solo alcanza lo suyo. */
export function crearProyectos(bd: BD, lim: Limites) {
  /** Bloquea al usuario hasta el final de la transacción: sus cambios pasan de a uno y los topes se comprueban sobre datos ya escritos. */
  const bloquear = async (q: Consulta, usuario: string) => {
    if (!(await q('select id from usuarios where id = $1 for no key update', [usuario])).length) throw new Fallo(401, 'Esta cuenta ya no existe.');
  };

  async function propio(q: Consulta, usuario: string, id: string, campos: string): Promise<Fila> {
    const [p] = UUID.test(id) ? await q(`select ${campos} from proyectos where id = $1 and usuario_id = $2`, [id, usuario]) : [];
    if (!p) throw new Fallo(404, 'Ese proyecto no existe.');
    return p;
  }

  const pesos = (q: Consulta, usuario: string) => q(`select p.id, ${PESO}::float8 as bytes from proyectos p where p.usuario_id = $1`, [usuario]);
  const pesoTotal = async (q: Consulta): Promise<number> => (await q(`select coalesce(sum(${PESO}), 0)::float8 as bytes from proyectos p`, []))[0].bytes;
  const topeDe = async (q: Consulta, usuario: string): Promise<number> => Number((await q('select tope_bytes from usuarios where id = $1', [usuario]))[0]?.tope_bytes ?? lim.porUsuario);

  /** Se llama tras escribir y dentro de la transacción: si algo se pasa, se deshace todo. */
  async function comprobarEspacio(q: Consulta, usuario: string, id: string) {
    const filas = await pesos(q, usuario), tope = await topeDe(q, usuario);
    if (filas.find((f) => f.id === id)!.bytes > lim.porProyecto) throw new Fallo(413, `El proyecto pasa de ${mb(lim.porProyecto)} con sus texturas y su historial. No se guardó el cambio.`);
    if (filas.reduce((s, f) => s + f.bytes, 0) > tope) throw new Fallo(413, `No queda espacio: tus proyectos pueden ocupar ${mb(tope)} en total. Borra alguno e inténtalo de nuevo.`);
    await candadoGlobal(q);
    if (await pesoTotal(q) > lim.global) throw new Fallo(507, 'La plataforma está llena por ahora. No se guardó el cambio; tus proyectos siguen disponibles.');
  }

  const texturasDe = async (q: Consulta, id: string) => (await q('select archivo, hash from texturas where proyecto_id = $1', [id])) as { archivo: string; hash: string }[];

  /** Guarda el estado que se deja atrás y recorta el historial: las últimas versiones, más la primera de cada día reciente, sin pasar del espacio. */
  async function archivar(q: Consulta, id: string, motivo: string) {
    await q(`insert into versiones (proyecto_id, revision, nombre, contenido, catalogo, notas, motivo, actualizado)
             select id, revision, nombre, contenido, catalogo, notas, $2, actualizado from proyectos where id = $1 on conflict do nothing`, [id, motivo.slice(0, 120)]);
    await q(
      `with v as (select revision, creada, row_number() over (order by revision desc) as orden,
                    row_number() over (partition by date_trunc('day', creada) order by revision) as del_dia,
                    sum(octet_length(contenido)) over (order by revision desc) as suma
                  from versiones where proyecto_id = $1),
            dias as (select revision, dense_rank() over (order by date_trunc('day', creada) desc) as dia from v where del_dia = 1)
       delete from versiones x using v left join dias d on d.revision = v.revision
       where x.proyecto_id = $1 and x.revision = v.revision and v.orden > 1
         and (v.suma > $4 or not (v.orden <= $2 or coalesce(d.dia <= $3, false)))`, [id, lim.versiones, lim.diasVersiones, lim.historial]);
  }

  /**
   * Si el historial ya guardó cómo estaba el proyecto al empezar una tanda de cambios con este mismo motivo. Todo cambio de otro origen archiva con
   * el suyo, así que si la última versión tiene este, desde entonces nadie más cambió nada.
   */
  const enTanda = async (q: Consulta, id: string, motivo: string, minutos: number): Promise<boolean> =>
    !!(await q("select motivo = $2 and creada > now() - $3 * interval '1 minute' as si from versiones where proyecto_id = $1 order by revision desc limit 1", [id, motivo, minutos]))[0]?.si;

  /**
   * Única puerta para cambiar un proyecto. Lee la última versión con el usuario bloqueado, comprueba que sea la que se vio (`revision`),
   * aplica `cambio`, archiva la anterior y guarda. Si `cambio` lanza, no se escribe nada; si no cambia nada, la revisión no avanza.
   */
  async function modificar<T>(usuario: string, id: string, o: { revision?: number; motivo: string; siempre?: boolean; /** Minutos en que los cambios seguidos con este motivo comparten una sola versión del historial. */ tanda?: number }, cambio: (e: Estado, q: Consulta) => T | Promise<T>): Promise<{ resultado: T; revision: number; cambiado: boolean }> {
    return bd.tx(async (q) => {
      await bloquear(q, usuario);
      const p = await propio(q, usuario, id, 'revision, contenido, catalogo, notas');
      if (o.revision !== undefined && o.revision !== p.revision) throw new Fallo(409, `El proyecto cambió: ahora está en la revisión ${p.revision} y tú partías de la ${o.revision}. No se guardó nada; vuelve a consultarlo y repite el cambio sobre lo actual.`);
      const antes = descomprimir(p.contenido);
      const e: Estado = { project: parseMcad(antes), catalogo: parseCatalog(p.catalogo), notas: p.notas };
      const catalogoAntes = JSON.stringify(e.catalogo), notasAntes = JSON.stringify(e.notas);
      let resultado: T;
      try { resultado = await cambio(e, q); } catch (x) { throw x instanceof Error && !('code' in x) && !(x instanceof Fallo) ? new Fallo(422, x.message) : x; }
      const texto = comoTexto(e.project), contenidoNuevo = texto !== antes;
      const cambiado = contenidoNuevo || JSON.stringify(e.catalogo) !== catalogoAntes || JSON.stringify(e.notas) !== notasAntes;
      if (!cambiado && !o.siempre) return { resultado, revision: p.revision, cambiado: false };
      if (contenidoNuevo) {
        if (Buffer.byteLength(texto) > lim.mcad) throw new Fallo(413, `El proyecto es demasiado grande: el máximo es ${mb(lim.mcad)} sin comprimir.`);
        validar(e.project, lim);
      }
      if (cambiado && !(o.tanda && await enTanda(q, id, o.motivo, o.tanda))) await archivar(q, id, o.motivo);
      const ahora = new Date(), d = derivar(e, await texturasDe(q, id), ahora);
      const [n] = await q(
        `update proyectos set nombre = $2, catalogo = $3::jsonb, notas = $4::jsonb, faltan = $5::jsonb, publico = $6, publico_etag = $7, publico_version = $8, actualizado = $9, revision = revision + 1 where id = $1 returning revision`,
        [id, nombreDe(e.project), JSON.stringify(e.catalogo), JSON.stringify(e.notas), JSON.stringify(d.faltan), d.publico, d.etag, VERSION_PUBLICO, ahora.toISOString()]);
      if (contenidoNuevo) {
        const contenido = comprimir(texto);
        if (contenido.length > lim.cuerpo) throw new Fallo(413, `El proyecto es demasiado grande: el máximo es ${mb(lim.cuerpo)} comprimido.`);
        await q('update proyectos set contenido = $2 where id = $1', [id, contenido]);
      }
      await comprobarEspacio(q, usuario, id);
      return { resultado, revision: n.revision, cambiado: true };
    });
  }

  /** Crea un proyecto si cabe en los topes, con sus texturas si es una copia. Con `idPropio`, repetir una petición cortada no crea dos. */
  async function crear(usuario: string, e: Estado, texturas: { archivo: string; hash: string; tipo: string; datos: Uint8Array }[] = [], idPropio?: string): Promise<string> {
    validar(e.project, lim);
    const contenido = comprimir(comoTexto(e.project)), ahora = new Date(), d = derivar(e, texturas, ahora);
    return bd.tx(async (q) => {
      await bloquear(q, usuario);
      const [{ n }] = await q('select count(*)::int as n from proyectos where usuario_id = $1', [usuario]);
      if (n >= lim.proyectos) throw new Fallo(409, `Ya tienes ${n} proyectos en línea y el máximo es ${lim.proyectos}. Borra uno que no necesites o reemplaza uno existente; no se ha borrado nada.`);
      const [p] = await q(
        `insert into proyectos (usuario_id, nombre, contenido, catalogo, notas, faltan, publico, publico_etag, publico_version, creado, actualizado, id) values ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8, $9, $10, $10, coalesce($11::uuid, gen_random_uuid())) returning id`,
        [usuario, nombreDe(e.project), contenido, JSON.stringify(e.catalogo), JSON.stringify(e.notas), JSON.stringify(d.faltan), d.publico, d.etag, VERSION_PUBLICO, ahora.toISOString(), idPropio ?? null]);
      for (const t of texturas) await q('insert into texturas (proyecto_id, archivo, hash, tipo, datos) values ($1, $2, $3, $4, $5)', [p.id, t.archivo, t.hash, t.tipo, t.datos]);
      await comprobarEspacio(q, usuario, p.id);
      return p.id as string;
    });
  }

  async function listar(usuario: string, id?: string) {
    const filas = await bd.q('select id, nombre, revision, notas, faltan, actualizado from proyectos where usuario_id = $1 and ($2::uuid is null or id = $2::uuid) order by actualizado desc', [usuario, id ?? null]);
    const enlaces = await bd.q('select e.id, e.proyecto_id, e.etiqueta, e.copia, e.comentarios, e.creado, e.caduca, (e.caduca is not null and e.caduca <= now()) as caducado from enlaces e join proyectos p on p.id = e.proyecto_id where p.usuario_id = $1 and e.revocado is null order by e.creado desc', [usuario]);
    const abiertos = new Map((await bd.q('select c.proyecto_id, count(*)::int as n from comentarios c join proyectos p on p.id = c.proyecto_id where p.usuario_id = $1 and c.hilo_id is null and c.resuelto is null group by 1', [usuario])).map((f) => [f.proyecto_id, f.n as number]));
    const bytes = new Map((await pesos(bd.q, usuario)).map((f) => [f.id, f.bytes]));
    return filas.map((p) => ({
      id: p.id, nombre: p.nombre, revision: p.revision, notas: p.notas, faltan: p.faltan, actualizado: p.actualizado, bytes: bytes.get(p.id) ?? 0, comentarios: abiertos.get(p.id) ?? 0,
      enlaces: enlaces.filter((e) => e.proyecto_id === p.id).map(({ proyecto_id: _, ...e }) => e),
    }));
  }
  /** Lista breve para los agentes. */
  const resumenDe = async (usuario: string) => (await bd.q('select id, nombre, revision, actualizado from proyectos where usuario_id = $1 order by actualizado desc', [usuario])).map((p) => ({ proyecto: p.id, nombre: p.nombre, revision: p.revision, actualizado: p.actualizado }));
  const uno = async (usuario: string, id: string) => (await listar(usuario, id))[0];

  /**
   * Contenidos leídos hace poco por esta instancia, por proyecto y revisión (que nunca cambian): un agente consulta muchas veces seguidas
   * y así no sale de Neon el mismo contenido una y otra vez. El permiso se comprueba siempre antes, en la base.
   */
  const recientes = new Map<string, Buffer>();
  const recordado = (clave: string) => { const b = recientes.get(clave); if (b) { recientes.delete(clave); recientes.set(clave, b); } return b; };
  const recordar = (clave: string, b: Buffer) => { recientes.set(clave, b); if (recientes.size > 16) recientes.delete(recientes.keys().next().value!); return b; };
  async function contenidoDe(id: string, revision: number): Promise<Buffer> {
    const clave = `${id}:${revision}`;
    const ya = recordado(clave);
    if (ya) return ya;
    const [p] = await bd.q('select contenido from proyectos where id = $1 and revision = $2', [id, revision]);
    if (!p) throw new Fallo(409, 'El proyecto cambió mientras se leía. Inténtalo de nuevo.');
    return recordar(clave, Buffer.from(p.contenido));
  }
  async function leer(usuario: string, id: string): Promise<Leido> {
    const p = await propio(bd.q, usuario, id, 'revision, nombre, catalogo, notas, actualizado');
    return { id, nombre: p.nombre, revision: p.revision, actualizado: p.actualizado, project: parseMcad(descomprimir(await contenidoDe(id, p.revision))), catalogo: parseCatalog(p.catalogo), notas: p.notas };
  }

  async function versiones(usuario: string, id: string) {
    await propio(bd.q, usuario, id, 'id');
    return bd.q('select revision, nombre, motivo, actualizado, creada as reemplazada from versiones where proyecto_id = $1 order by revision desc', [id]);
  }
  /** Si el último cambio lo hizo un agente: sus motivos llevan delante el nombre del programa («Claude: mover un mueble»); los del panel, no. */
  const ultimoDeAgente = async (id: string): Promise<boolean> => !!(await bd.q('select v.motivo from versiones v join proyectos p on p.id = v.proyecto_id and v.revision = p.revision - 1 where p.id = $1', [id]))[0]?.motivo.includes(': ');
  /** Vuelve a una versión anterior; la actual queda en el historial, así que también se puede deshacer. */
  const restaurar = (usuario: string, id: string, a: number, o: { revision?: number; motivo?: string } = {}) => modificar(usuario, id, { revision: o.revision, motivo: o.motivo ?? `Restaurar la revisión ${a}` }, async (e, q) => {
    const [v] = Number.isInteger(a) ? await q('select contenido, catalogo, notas from versiones where proyecto_id = $1 and revision = $2', [id, a]) : [];
    if (!v) throw new Fallo(404, `La revisión ${a} no está en el historial.`);
    Object.assign(e, { project: parseMcad(descomprimir(v.contenido)), catalogo: parseCatalog(v.catalogo), notas: v.notas });
  });

  const textura = (usuario: string, id: string, t: { archivo: string; tipo: string; datos: Buffer }, revision?: number) => modificar(usuario, id, { revision, motivo: 'Textura', siempre: true }, async (e, q) => {
    if (!texturasUsadas(e.project, e.catalogo).archivos.includes(t.archivo)) throw new Fallo(422, 'El proyecto no usa esa textura.');
    await q('insert into texturas (proyecto_id, archivo, hash, tipo, datos) values ($1, $2, $3, $4, $5) on conflict (proyecto_id, archivo) do update set hash = excluded.hash, tipo = excluded.tipo, datos = excluded.datos', [id, t.archivo, resumen(t.datos), t.tipo, t.datos]);
  });

  async function borrar(usuario: string, id: string) {
    if (!(await bd.q('delete from proyectos where id = $1 and usuario_id = $2 returning id', [id, usuario])).length) throw new Fallo(404, 'Ese proyecto no existe.');
  }

  async function crearEnlace(usuario: string, id: string, o: { etiqueta: string; dias: number | null; copia?: boolean; comentarios?: string }): Promise<string> {
    const token = secreto();
    await bd.tx(async (q) => {
      await bloquear(q, usuario);
      await propio(q, usuario, id, 'id');
      const [{ n }] = await q('select count(*)::int as n from enlaces where proyecto_id = $1 and revocado is null', [id]);
      if (n >= lim.enlaces) throw new Fallo(409, `Este proyecto ya tiene ${n} enlaces. Revoca alguno antes de crear otro.`);
      await q("insert into enlaces (proyecto_id, token_hash, etiqueta, caduca, copia, comentarios) values ($1, $2, $3, now() + $4::int * interval '1 day', $5, $6)", [id, resumen(token), o.etiqueta, o.dias, !!o.copia, o.comentarios ?? 'cuentas']);
    });
    return token;
  }
  async function revocarEnlace(usuario: string, id: string) {
    const r = await bd.q('update enlaces e set revocado = now() from proyectos p where p.id = e.proyecto_id and e.id = $1 and p.usuario_id = $2 and e.revocado is null returning e.id', [id, usuario]);
    if (!r.length) throw new Fallo(404, 'Ese enlace no existe.');
  }

  /** Versión publicada de un proyecto, rehecha si la guardó una versión anterior del programa. Quien llama ya comprobó el permiso. */
  async function publicado(id: string, etag: string | null): Promise<{ etag: string; cuerpo?: Buffer } | null> {
    const [p] = await bd.q('select publico_etag, publico_version from proyectos where id = $1', [id]);
    if (!p) return null;
    if (p.publico_version !== VERSION_PUBLICO) {
      const [x] = await bd.q('select contenido, catalogo, notas, actualizado from proyectos where id = $1', [id]);
      const d = derivar({ project: parseMcad(descomprimir(x.contenido)), catalogo: parseCatalog(x.catalogo), notas: x.notas }, await texturasDe(bd.q, id), new Date(x.actualizado));
      await bd.q('update proyectos set publico = $2, publico_etag = $3, publico_version = $4 where id = $1 and actualizado = $5', [id, d.publico, d.etag, VERSION_PUBLICO, new Date(x.actualizado).toISOString()]);
      return { etag: d.etag, cuerpo: d.publico };
    }
    if (etag === p.publico_etag) return { etag: p.publico_etag };
    const ya = recordado(`${id}:${p.publico_etag}`);
    if (ya) return { etag: p.publico_etag, cuerpo: ya };
    const [x] = await bd.q('select publico, publico_etag from proyectos where id = $1', [id]);
    return x ? { etag: x.publico_etag, cuerpo: recordar(`${id}:${x.publico_etag}`, Buffer.from(x.publico)) } : null;
  }

  /** El .mcad tal como está guardado (gzip), para descargarlo. */
  async function archivo(usuario: string, id: string): Promise<{ nombre: string; datos: Buffer }> {
    const p = await propio(bd.q, usuario, id, 'nombre, revision');
    return { nombre: p.nombre, datos: await contenidoDe(id, p.revision) };
  }
  /** Lo mismo, con su revisión y la huella de su versión pública: con eso empieza la edición en la página. */
  async function paraEditar(usuario: string, id: string): Promise<{ revision: number; huella: string; datos: Buffer }> {
    const p = await propio(bd.q, usuario, id, 'revision, publico_etag');
    return { revision: p.revision, huella: p.publico_etag, datos: await contenidoDe(id, p.revision) };
  }
  const huellaDe = async (id: string, revision: number): Promise<string> => (await bd.q('select publico_etag from proyectos where id = $1 and revision = $2', [id, revision]))[0]?.publico_etag ?? '';
  /** Lanza si el proyecto no es del usuario. */
  const exigir = (usuario: string, id: string) => propio(bd.q, usuario, id, 'id');

  return { modificar, crear, listar, texturasDe: (id: string) => texturasDe(bd.q, id), exigir, archivo, paraEditar, huellaDe, resumen: resumenDe, uno, leer, versiones, ultimoDeAgente, restaurar, textura, borrar, crearEnlace, revocarEnlace, publicado, topeDe, pesoTotal };
}
