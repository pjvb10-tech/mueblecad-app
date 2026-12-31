import type { BD, Consulta, Fila } from './bd';
import { claveIp, contar, Fallo } from './comun';
import type { Compartidos } from './compartidos';
import type { Limites } from './limites';
import { UUID, type Proyectos } from './proyectos';
import { groupOf } from '../../src/core/furniture';
import type { Vec3 } from '../../src/core/types';

/** Quién mira y desde dónde. Lo arma quien ya comprobó el permiso; al escribir se vuelve a comprobar dentro de la transacción. */
export interface Acceso { proyecto: string; papel: 'dueno' | 'agente' | 'cuenta' | 'visita'; usuario?: string; enlace?: string; escribe: boolean; ip?: string; programa?: string }

export interface Comentario { id: string; papel: Acceso['papel']; nombre: string; mio: boolean; borrable: boolean; texto: string; creado: string }
export interface Hilo extends Comentario { pieza: { id: string; nombre: string } | null; donde: Vec3 | null; resuelto: boolean; respuestas: Comentario[] }
export interface Conversacion { escribe: boolean; decide: boolean; pideNombre: boolean; nombre: string; hilos: Hilo[] }

/** Permisos de un enlace. «cuentas»: solo quien lo agregó a su cuenta; con «leer» y «escribir», también quien abre el enlace sin entrar. */
export type PermisoComentarios = 'no' | 'cuentas' | 'leer' | 'escribir';
export const leerPermiso = (v: unknown): PermisoComentarios => {
  if (v === undefined) return 'cuentas';
  if (v === 'no' || v === 'cuentas' || v === 'leer' || v === 'escribir') return v;
  throw new Fallo(400, 'El permiso de comentarios no es válido.');
};

// los caracteres de control y los que invierten el sentido del texto servirían para disfrazar un nombre
const INVISIBLES = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const limpiarTexto = (v: unknown) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(INVISIBLES, '').replace(/\n{3,}/g, '\n\n').trim() : '');
const limpiarNombre = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(INVISIBLES, '').trim() : '');

export type Comentarios = ReturnType<typeof crearComentarios>;

/** Comentarios de un proyecto. No tocan el proyecto ni su revisión. Todo se devuelve como texto plano, sin correos ni identificadores de personas. */
export function crearComentarios(bd: BD, lim: Limites, proyectos: Proyectos, compartidos: Compartidos) {
  async function comoDueno(usuario: string, proyecto: string): Promise<Acceso> {
    await proyectos.exigir(usuario, proyecto);
    return { proyecto, papel: 'dueno', usuario, escribe: true };
  }
  const cerrado = () => new Fallo(404, 'Los comentarios de este proyecto no están disponibles.');
  async function comoCuenta(usuario: string, compartido: string): Promise<Acceso> {
    const e = await compartidos.exigir(usuario, compartido);
    if (e.comentarios === 'no') throw cerrado();
    return { proyecto: e.proyecto_id, papel: 'cuenta', usuario, enlace: e.id, escribe: true };
  }
  async function comoVisita(token: string | null, ip: string): Promise<Acceso> {
    const e = await compartidos.porToken(token);
    if (!e || (e.comentarios !== 'leer' && e.comentarios !== 'escribir')) throw cerrado();
    return { proyecto: e.proyecto_id, papel: 'visita', enlace: e.id, escribe: e.comentarios === 'escribir', ip };
  }

  async function ver(a: Acceso, q: Consulta = bd.q): Promise<Conversacion> {
    const filas = await q('select id, hilo_id, autor_id, papel, nombre, texto, pieza, pieza_nombre, donde, resuelto, creado from comentarios where proyecto_id = $1 order by creado, id', [a.proyecto]);
    const dueno = a.papel === 'dueno' || a.papel === 'agente';
    const uno = (f: Fila): Comentario => {
      const mio = !!a.usuario && f.autor_id === a.usuario;
      return {
        id: f.id, mio, borrable: !!f.texto && (dueno || mio), texto: f.texto, creado: new Date(f.creado).toISOString(),
        // igual que en el visor: que hay un agente de por medio solo lo sabe quien es dueño
        ...(f.papel === 'agente' && !dueno ? { papel: 'dueno' as const, nombre: '' } : { papel: f.papel, nombre: f.nombre }),
      };
    };
    const [ultimo] = a.papel === 'cuenta' ? await q("select nombre from comentarios where autor_id = $1 and papel = 'cuenta' and nombre <> '' order by creado desc limit 1", [a.usuario]) : [];
    return {
      escribe: a.escribe, decide: a.papel !== 'visita', pideNombre: !dueno, nombre: ultimo?.nombre ?? '',
      hilos: filas.filter((f) => !f.hilo_id).map((f) => ({ ...uno(f), pieza: f.pieza ? { id: f.pieza, nombre: f.pieza_nombre ?? '' } : null, donde: f.donde ?? null, resuelto: !!f.resuelto, respuestas: filas.filter((r) => r.hilo_id === f.id).map(uno) })),
    };
  }

  /** Ordena las escrituras del proyecto y comprueba otra vez el permiso: revocar el enlace a la vez que alguien escribe no deja pasar nada. */
  async function asegurar(q: Consulta, a: Acceso) {
    await q('select pg_advisory_xact_lock(hashtextextended($1, 6))', [a.proyecto]);
    const ok = a.enlace
      ? await q(`select 1 from enlaces e join proyectos p on p.id = e.proyecto_id join usuarios d on d.id = p.usuario_id where e.id = $1 and e.revocado is null and (e.caduca is null or e.caduca > now())
          and d.suspendido is null and e.comentarios = any($2::text[]) for share of e`, [a.enlace, a.papel === 'cuenta' ? ['cuentas', 'leer', 'escribir'] : ['escribir']])
      : await q('select 1 from proyectos where id = $1 and usuario_id = $2', [a.proyecto, a.usuario]);
    if (!ok.length) throw cerrado();
    if (a.papel === 'cuenta' && !(await q('select 1 from compartidos where usuario_id = $1 and enlace_id = $2', [a.usuario, a.enlace])).length) throw cerrado();
  }

  async function frecuencia(a: Acceso) {
    const mucho = () => new Fallo(429, 'Se enviaron demasiados comentarios seguidos. Espera un rato y vuelve a probar.');
    if (a.usuario) { if (await contar(bd.q, `comentar:${a.usuario}`, 3600) > lim.comentariosPorHora) throw mucho(); return; }
    if (await contar(bd.q, claveIp('comentar', a.ip ?? ''), 3600) > lim.comentariosVisitaPorHora) throw mucho();
    if (await contar(bd.q, `comentare:${a.enlace}`, 86400) > lim.comentariosEnlacePorDia) throw mucho();
  }

  /** Escribe un comentario nuevo o una respuesta (`hilo`). Responder a algo resuelto lo reabre: si no, nadie lo vería. */
  async function escribir(a: Acceso, d: { texto?: unknown; nombre?: unknown; pieza?: unknown; donde?: unknown; hilo?: unknown }): Promise<string> {
    if (!a.escribe) throw new Fallo(403, 'Con este enlace los comentarios solo se pueden leer.');
    const texto = limpiarTexto(d.texto), ajeno = a.papel === 'cuenta' || a.papel === 'visita';
    const nombre = a.papel === 'agente' ? limpiarNombre(a.programa).slice(0, lim.nombreComentario) : ajeno ? limpiarNombre(d.nombre) : '';
    if (!texto) throw new Fallo(422, 'Escribe el comentario.');
    if (texto.length > lim.textoComentario) throw new Fallo(422, `Cada comentario puede tener hasta ${lim.textoComentario} caracteres.`);
    if (ajeno && !nombre) throw new Fallo(422, 'Escribe tu nombre para que se sepa quién comenta.');
    if (ajeno && nombre.length > lim.nombreComentario) throw new Fallo(422, `El nombre puede tener hasta ${lim.nombreComentario} caracteres.`);
    if (ajeno && /\S@\S+\.\S/.test(nombre)) throw new Fallo(422, 'Pon un nombre y no tu correo: lo verán las demás personas.');
    const hilo = d.hilo === undefined || d.hilo === null ? null : typeof d.hilo === 'string' && UUID.test(d.hilo) ? d.hilo : '';
    if (hilo === '') throw new Fallo(404, 'Ese comentario ya no existe.');
    await frecuencia(a);
    // la pieza y su nombre salen de la versión pública, no de lo que mande el navegador
    const pieza = hilo || typeof d.pieza !== 'string' ? null : (await compartidos.publico(a.proyecto)).piezas.find((p) => p.id === d.pieza);
    if (pieza === undefined) throw new Fallo(409, 'Esa pieza ya no está en el diseño. Elige otra.');
    const donde = pieza && Array.isArray(d.donde) && d.donde.length === 3 && d.donde.every((v) => Number.isFinite(v)) ? d.donde.map((v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000) : null;
    return bd.tx(async (q) => {
      await asegurar(q, a);
      const [{ n }] = await q('select count(*)::int as n from comentarios where proyecto_id = $1', [a.proyecto]);
      if (n >= lim.comentarios) throw new Fallo(409, `Este proyecto ya tiene ${n} comentarios, el máximo. Quien es dueño del proyecto puede borrar los que ya no sirvan.`);
      if (hilo && !(await q('update comentarios set resuelto = null where id = $1 and proyecto_id = $2 and hilo_id is null returning id', [hilo, a.proyecto])).length) throw new Fallo(404, 'Ese comentario ya no existe.');
      const [c] = await q('insert into comentarios (proyecto_id, hilo_id, autor_id, papel, nombre, texto, pieza, pieza_nombre, donde, avisado) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10) returning id',
        [a.proyecto, hilo, a.usuario ?? null, a.papel, nombre, texto, pieza?.id ?? null, pieza ? nombrePieza(pieza) : null, donde && JSON.stringify(donde), !ajeno]);
      return c.id as string;
    });
  }

  async function resolver(a: Acceso, id: string, si: boolean) {
    if (a.papel === 'visita') throw new Fallo(403, 'Para resolver o reabrir comentarios, entra con tu cuenta.');
    await bd.tx(async (q) => {
      await asegurar(q, a);
      if (!(await q('update comentarios set resuelto = case when $3 then coalesce(resuelto, now()) end where id = $1 and proyecto_id = $2 and hilo_id is null returning id', [id, a.proyecto, si])).length) throw new Fallo(404, 'Ese comentario ya no existe.');
    });
  }

  /** Quien es dueño borra cualquiera, con sus respuestas. Las demás personas, solo lo suyo: si otras respondieron, queda el hueco. */
  async function borrar(a: Acceso, id: string) {
    if (a.papel === 'visita') throw new Fallo(403, 'Sin cuenta no se pueden borrar comentarios. Pídeselo a quien te envió el enlace.');
    await bd.tx(async (q) => {
      await asegurar(q, a);
      const [c] = await q('select autor_id, texto from comentarios where id = $1 and proyecto_id = $2', [id, a.proyecto]);
      if (!c) throw new Fallo(404, 'Ese comentario ya no existe.');
      if (a.papel === 'dueno') { await q('delete from comentarios where id = $1', [id]); return; }
      if (c.autor_id !== a.usuario) throw new Fallo(403, 'Solo puedes borrar tus comentarios.');
      await quitarPropios(q, a.usuario!, id);
    });
  }

  return { comoDueno, comoCuenta, comoVisita, ver, escribir, resolver, borrar };
}

/** Borra lo que escribió alguien (todo, o solo `id`). Donde otras personas respondieron queda el hueco, sin texto ni nombre. */
export async function quitarPropios(q: Consulta, usuario: string, id: string | null = null) {
  const suyo = 'c.autor_id = $1 and ($2::uuid is null or c.id = $2::uuid)';
  await q(`delete from comentarios c where ${suyo} and c.hilo_id is not null`, [usuario, id]);
  await q(`delete from comentarios c where ${suyo} and not exists (select 1 from comentarios r where r.hilo_id = c.id)`, [usuario, id]);
  await q(`update comentarios c set texto = '', nombre = '', avisado = true where ${suyo}`, [usuario, id]);
}

/** «Mesón base · cajón 1 frente»: el mueble y la pieza, como se ven en el visor. */
function nombrePieza(p: { name: string; group?: string }) {
  const g = p.group ?? groupOf(p as never), resto = p.name.startsWith(g) ? p.name.slice(g.length).trim() : p.name;
  return (resto && resto !== g ? `${g} · ${resto}` : g).slice(0, 200);
}
