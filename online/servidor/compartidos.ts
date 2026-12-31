import { defaultHardware, type Project } from '../../src/core/types';
import { comoProyecto, type Publico } from '../publico';
import type { BD, Fila } from './bd';
import { Fallo } from './comun';
import { descomprimir, UUID, type Estado, type Leido, type Proyectos } from './proyectos';
import { FORMA_SECRETO, resumen } from './seguridad';

/** Condición de un enlace que sirve ahora mismo. Se comprueba en cada lectura: revocar, vencer o suspender al dueño corta el acceso al instante. */
const VIGENTE = 'e.revocado is null and (e.caduca is null or e.caduca > now()) and d.suspendido is null';
const TABLAS = 'enlaces e join proyectos p on p.id = e.proyecto_id join usuarios d on d.id = p.usuario_id';
const MAXIMO = 50;

export type Compartidos = ReturnType<typeof crearCompartidos>;

/**
 * Acceso a proyectos ajenos por enlace. Todo lo que sale de aquí es la versión pública ya filtrada, nunca el contenido original, y no hay
 * ninguna operación que escriba en el proyecto del dueño. Quien lo recibe lo identifica por el enlace, no por el proyecto.
 */
export function crearCompartidos(bd: BD, proyectos: Proyectos) {
  /** Enlace vigente a partir de su secreto, o null. */
  async function porToken(token: string | null): Promise<Fila | null> {
    if (!token || !FORMA_SECRETO.test(token)) return null;
    return (await bd.q(`select e.id, e.proyecto_id, e.copia, e.comentarios, p.usuario_id as dueno, p.nombre from ${TABLAS} where e.token_hash = $1 and ${VIGENTE}`, [resumen(token)]))[0] ?? null;
  }
  /** Proyecto compartido con un usuario, si el enlace con que lo recibió sigue vigente. */
  async function recibido(usuario: string, id: string): Promise<Fila | null> {
    if (!UUID.test(id)) return null;
    return (await bd.q(`select e.id, e.proyecto_id, e.copia, e.comentarios from compartidos c join ${TABLAS.replace('enlaces e', 'enlaces e on e.id = c.enlace_id')} where c.usuario_id = $1 and c.enlace_id = $2 and ${VIGENTE}`, [usuario, id]))[0] ?? null;
  }
  async function exigir(usuario: string, id: string): Promise<Fila> {
    const r = await recibido(usuario, id);
    if (!r) throw new Fallo(404, 'Ese proyecto no existe.');
    return r;
  }

  /** Agrega a la cuenta el proyecto de un enlace vigente. Devuelve su nombre. */
  async function agregar(usuario: string, enlace: string): Promise<string> {
    return bd.tx(async (q) => {
      const [e] = await q(`select e.id, p.usuario_id as dueno, p.nombre from ${TABLAS} where e.id = $1 and ${VIGENTE}`, [enlace]);
      if (!e) throw new Fallo(404, 'Este enlace no está disponible. Pide uno nuevo a quien te lo envió.');
      if (e.dueno === usuario) throw new Fallo(409, 'Este proyecto ya es tuyo: está en tu lista.');
      await q('select id from usuarios where id = $1 for no key update', [usuario]);
      const [{ n }] = await q('select count(*)::int as n from compartidos where usuario_id = $1 and enlace_id <> $2', [usuario, enlace]);
      if (n >= MAXIMO) throw new Fallo(409, `Ya tienes ${n} proyectos compartidos. Quita alguno antes de agregar otro.`);
      await q('insert into compartidos (usuario_id, enlace_id) values ($1, $2) on conflict do nothing', [usuario, enlace]);
      return e.nombre as string;
    });
  }
  const quitar = (usuario: string, id: string) => bd.q('delete from compartidos where usuario_id = $1 and enlace_id = $2', [usuario, id]);

  /** Lo compartido y vigente; si llegó por varios enlaces, una sola vez y con el que más permite. */
  const listar = async (usuario: string) => (await bd.q(
    `select * from (select distinct on (p.id) e.id, p.nombre, p.actualizado, e.copia, e.comentarios <> 'no' as comentarios, e.caduca from compartidos c join ${TABLAS.replace('enlaces e', 'enlaces e on e.id = c.enlace_id')}
       where c.usuario_id = $1 and ${VIGENTE} order by p.id, e.copia desc, e.comentarios <> 'no' desc, c.creado) x order by actualizado desc`, [usuario]))
    .map((x) => ({ id: x.id as string, nombre: x.nombre as string, actualizado: x.actualizado, copia: x.copia as boolean, comentarios: x.comentarios as boolean, caduca: x.caduca }));

  async function publico(proyecto: string): Promise<Publico> {
    const p = await proyectos.publicado(proyecto, null);
    if (!p?.cuerpo) throw new Fallo(404, 'Ese proyecto no existe.');
    return JSON.parse(descomprimir(p.cuerpo));
  }
  /** Las huellas de imagen de la versión pública, con nombre de archivo para que las acepte la biblioteca de texturas. */
  const conNombres = (p: Publico, ext: (huella: string) => string) => p.catalogo.map((c) => (c.archivo ? { ...c, archivo: `${c.archivo.slice(0, 20)}.${ext(c.archivo)}` } : c));

  /** Para las herramientas de lectura de los agentes. */
  async function leer(usuario: string, id: string): Promise<Omit<Leido, 'revision'>> {
    const r = await exigir(usuario, id), p = await publico(r.proyecto_id);
    return { id, nombre: p.nombre, actualizado: new Date(p.actualizado), project: comoProyecto(p), catalogo: conNombres(p, () => 'jpg'), notas: p.notas };
  }

  /** Copia editable en la cuenta de quien la recibió, hecha con la versión pública: sin precios, herrajes ni ajustes de corte del original. */
  async function copiar(usuario: string, id: string, nombre?: string): Promise<string> {
    const r = await exigir(usuario, id);
    if (!r.copia) throw new Fallo(403, 'Este proyecto se compartió en «Solo ver»: no se puede copiar. Pide un enlace que permita hacer una copia.');
    const p = await publico(r.proyecto_id), base = comoProyecto(p);
    const filas = await bd.q('select distinct on (hash) hash, tipo, datos from texturas where proyecto_id = $1 and hash = any($2::text[])', [r.proyecto_id, p.catalogo.flatMap((c) => c.archivo ?? [])]);
    const ext = (h: string) => ({ 'image/png': 'png', 'image/webp': 'webp' })[filas.find((f) => f.hash === h)?.tipo as string] ?? 'jpg';
    const project = JSON.parse(JSON.stringify({ ...base, name: nombre?.trim() || `${p.nombre} (copia)`.slice(0, 120), kerf: 3, hardware: defaultHardware(), materials: base.materials.map((m) => ({ ...m, sheetW: 2400, sheetH: 1200 })) })) as Project;
    const e: Estado = { project, catalogo: conNombres(p, ext), notas: p.notas };
    return proyectos.crear(usuario, e, filas.map((f) => ({ archivo: `${(f.hash as string).slice(0, 20)}.${ext(f.hash)}`, hash: f.hash, tipo: f.tipo, datos: f.datos })));
  }

  return { porToken, recibido, exigir, agregar, quitar, listar, leer, copiar, publico };
}
