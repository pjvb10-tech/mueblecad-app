import type { BD, Consulta, Fila } from './bd';
import { candadoGlobal, claveIp, contar, Fallo } from './comun';
import { crearSesion } from './dueno';
import { claveCorreo, leerCorreo } from './correos';
import { quitarPropios } from './comentarios';
import type { Opciones } from './opciones';
import { PESO, type Proyectos } from './proyectos';

/** Identidad de Google ya comprobada (firma, emisor, destinatario, vencimiento y nonce). */
export interface IdentidadGoogle { sub: string; correo: string; verificado: boolean }

export type Cuentas = ReturnType<typeof crearCuentas>;

export function crearCuentas(bd: BD, op: Opciones, proyectos: Proyectos) {
  const lim = op.limites;
  const fijos = new Map(op.correos.map((c) => [claveCorreo(c), c]));
  function comprobarCorreo(g: IdentidadGoogle) {
    if (!g.verificado || !g.correo) throw new Fallo(403, 'Tu cuenta de Google no tiene un correo verificado.');
  }
  /**
   * Único lugar que decide si alguien puede crear una cuenta: registro abierto, correo en CORREOS_PERMITIDOS o persona invitada desde el panel.
   * Las cuentas que ya existen no pasan por aquí: para cortarles el acceso se suspenden.
   */
  const puedeCrear = async (q: Consulta, g: IdentidadGoogle) =>
    op.registro === 'abierto' || fijos.has(claveCorreo(g.correo)) || (await q('select 1 from invitados where clave = $1', [claveCorreo(g.correo)])).length > 0;

  /**
   * Deja la solicitud de quien no está autorizado y devuelve lo que se le dice. No crea cuenta ni sesión. El mensaje solo lo ve quien demostró
   * ante Google que ese correo es suyo, así que no sirve para averiguar el estado de otra persona.
   */
  async function solicitar(g: IdentidadGoogle, ip: string, conEnlace: boolean): Promise<string> {
    const vigente = async (q: Consulta) => (await q('update solicitudes set correo = $2, clave = $3 where sub = $1 and caduca > now() returning estado', [g.sub, g.correo, claveCorreo(g.correo)]))[0]?.estado as string | undefined;
    const luego = `Cuando la aprueben, entra otra vez con «Continuar con Google»${conEnlace ? ' desde el enlace que te enviaron, para agregar el proyecto' : ''}.`;
    const respuesta = (estado: string) => (estado === 'rechazada'
      ? 'Tu solicitud de acceso no fue aprobada. Si crees que es un error, habla con quien administra este sitio.'
      : `Tu solicitud sigue pendiente. ${luego}`);
    const ya = await vigente(bd.q);
    if (ya) return respuesta(ya);
    // solo cuentan las nuevas: volver a mirar cómo va la propia no gasta el cupo de quienes comparten conexión
    if (await contar(bd.q, claveIp('solicitud', ip), 86400) > lim.solicitudesPorDia) throw new Fallo(429, 'Se enviaron demasiadas solicitudes desde esta conexión. Inténtalo mañana.');
    return bd.tx(async (q) => {
      await candadoGlobal(q); // el máximo se comprueba de a una
      const otra = await vigente(q);
      if (otra) return respuesta(otra);
      await q('delete from solicitudes where caduca <= now()', []);
      const [{ n }] = await q("select count(*)::int as n from solicitudes where estado = 'pendiente'", []);
      if (n >= lim.solicitudes) throw new Fallo(503, 'Por ahora no se reciben más solicitudes de acceso. Habla con quien administra este sitio.');
      await q("insert into solicitudes (sub, clave, correo, caduca) values ($1, $2, $3, now() + $4 * interval '1 day')", [g.sub, claveCorreo(g.correo), g.correo, lim.diasSolicitud]);
      return `Tu solicitud de acceso se envió a quien administra este sitio. ${luego}`;
    });
  }
  /** Siempre primero la fila del usuario y después el candado global, igual que al guardar proyectos: en otro orden se bloquearían entre sí. */
  const bloquear = (q: Consulta, usuario: string) => q('select id from usuarios where id = $1 for update', [usuario]);
  const activo = (u: Fila) => { if (u.suspendido) throw new Fallo(403, 'Esta cuenta está suspendida.'); };

  /** Entra con Google y, si es la primera vez y hay lugar, crea la cuenta. Se identifica por `sub`: el correo puede cambiar de dueño. */
  async function entrarConGoogle(g: IdentidadGoogle, ip: string, conEnlace = false): Promise<{ usuario: string; sesion: string }> {
    comprobarCorreo(g);
    let [u] = await bd.q('update usuarios set google_correo = $2 where google_sub = $1 returning id, suspendido', [g.sub, g.correo]);
    if (!u) {
      if (!await puedeCrear(bd.q, g)) throw new Fallo(403, await solicitar(g, ip, conEnlace));
      if (await contar(bd.q, claveIp('alta', ip), 86400) > lim.altasPorDia) throw new Fallo(429, 'Se crearon demasiadas cuentas desde esta conexión. Inténtalo mañana.');
      u = await bd.tx(async (q) => {
        await candadoGlobal(q); // las altas simultáneas se cuentan de a una
        const [ya] = await q('select id, suspendido from usuarios where google_sub = $1', [g.sub]);
        if (ya) return ya;
        if (!await puedeCrear(q, g)) return undefined!; // otra vez: pudieron quitarle la invitación mientras esperaba
        const [{ n }] = await q('select count(*)::int as n from usuarios', []);
        if (n >= lim.usuarios || await proyectos.pesoTotal(q) >= lim.global) throw new Fallo(503, 'Por ahora no se pueden crear más cuentas: la plataforma llegó a su capacidad. Las cuentas existentes siguen funcionando.');
        await q('delete from solicitudes where sub = $1', [g.sub]);
        return (await q('insert into usuarios (nombre, google_sub, google_correo) values ($1, $2, $3) returning id, suspendido', [`google:${g.sub}`, g.sub, g.correo]))[0];
      });
      if (!u) throw new Fallo(403, await solicitar(g, ip, conEnlace));
    }
    activo(u);
    return { usuario: u.id, sesion: await crearSesion(bd.q, u.id, lim.sesionDias) };
  }

  /** Agrega una cuenta de Google a quien ya entró. Nunca se vincula solo por coincidir el correo. */
  async function vincular(usuario: string, g: IdentidadGoogle) {
    comprobarCorreo(g);
    await bd.tx(async (q) => {
      await bloquear(q, usuario);
      await candadoGlobal(q);
      const [otro] = await q('select id from usuarios where google_sub = $1', [g.sub]);
      if (otro && otro.id !== usuario) throw new Fallo(409, 'Esa cuenta de Google ya está vinculada a otra cuenta de MuebleCAD.');
      const [u] = await q('select google_sub from usuarios where id = $1', [usuario]);
      if (u?.google_sub && u.google_sub !== g.sub) throw new Fallo(409, 'Ya tienes otra cuenta de Google vinculada. Desvincúlala primero.');
      await q('update usuarios set google_sub = $2, google_correo = $3 where id = $1', [usuario, g.sub, g.correo]);
      await q('delete from solicitudes where sub = $1', [g.sub]);
    });
  }
  async function desvincular(usuario: string) {
    const r = await bd.q('update usuarios set google_sub = null, google_correo = null where id = $1 and clave_hash is not null returning id', [usuario]);
    if (!r.length) throw new Fallo(409, 'Google es tu única forma de entrar: si lo desvincularas perderías el acceso a tu cuenta.');
  }

  /** Borra la cuenta y todo lo que cuelga de ella (proyectos, historial, texturas, enlaces, sesiones y agentes), y también su invitación. */
  async function borrar(usuario: string) {
    await bd.tx(async (q) => {
      await bloquear(q, usuario);
      await candadoGlobal(q);
      const [u] = await q('select admin, (select count(*)::int from usuarios where admin) as admins, google_correo from usuarios where id = $1', [usuario]);
      if (u?.admin && u.admins <= 1) throw new Fallo(409, 'Administras la plataforma y nadie más puede hacerlo, así que esta cuenta no se puede borrar desde aquí. Puedes borrar tus proyectos uno a uno.');
      await quitarPropios(q, usuario); // también lo que comentó en proyectos ajenos
      await q('delete from usuarios where id = $1', [usuario]);
      if (u?.google_correo) await q('delete from invitados where clave = $1', [claveCorreo(u.google_correo)]);
      await q('delete from intentos where clave = any($1::text[])', [[`mcpu:${usuario}`, `mcpd:${usuario}`, `invitar:${usuario}`, `comentar:${usuario}`, `editar:${usuario}`]]);
    });
  }

  // --- administración: cuentas y espacio, nunca el contenido ni los nombres de los proyectos ajenos ---

  async function administrar(admin: string) {
    const [u] = await bd.q('select admin from usuarios where id = $1', [admin]);
    if (!u?.admin) throw new Fallo(403, 'Solo puede hacerlo quien administra la plataforma.');
  }
  async function estadisticas(admin: string) {
    await administrar(admin);
    const filas = await bd.q(`select u.id, coalesce(u.google_correo, u.nombre) as nombre, u.creado, u.admin, u.suspendido is not null as suspendida, count(p.id)::int as proyectos, coalesce(sum(${PESO}), 0)::float8 as bytes
      from usuarios u left join proyectos p on p.usuario_id = u.id group by u.id order by u.creado`, []);
    return { cuentas: filas, maximo: lim.usuarios, bytes: await proyectos.pesoTotal(bd.q), tope: lim.global, registro: op.registro, ...(await listaInvitados()),
      solicitudes: await bd.q("select id, correo, estado, creado from solicitudes where caduca > now() order by estado, creado, id", []) };
  }

  /** Invitados del panel y correos fijos de CORREOS_PERMITIDOS, con la cuenta que ya creó cada uno. Un correo que está en los dos sale una vez, como fijo. */
  async function listaInvitados() {
    const cuentas = new Map((await bd.q('select id, google_correo, admin, suspendido is not null as suspendida from usuarios where google_correo is not null', [])).map((c) => [claveCorreo(c.google_correo), { id: c.id, admin: c.admin, suspendida: c.suspendida }]));
    const filas = await bd.q('select id, clave, correo, nota, creado from invitados order by creado desc', []);
    return {
      invitados: filas.filter((f) => !fijos.has(f.clave)).map(({ clave, ...f }) => ({ ...f, cuenta: cuentas.get(clave) ?? null })),
      fijos: [...fijos].map(([clave, correo]) => ({ correo, cuenta: cuentas.get(clave) ?? null })),
      maximoInvitados: lim.invitados,
    };
  }

  /** Invita a alguien. Repetirlo no es un error: se avisa y, si trae nota, se actualiza. */
  async function invitar(admin: string, d: { correo?: unknown; nota?: unknown }): Promise<{ correo: string; resultado: 'nueva' | 'repetida' | 'fija' | 'con cuenta' }> {
    await administrar(admin);
    if (await contar(bd.q, `invitar:${admin}`, 3600) > lim.invitacionesPorHora) throw new Fallo(429, 'Demasiadas invitaciones seguidas. Espera un rato y vuelve a probar.');
    const correo = leerCorreo(d.correo), nota = typeof d.nota === 'string' ? d.nota.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 80) : '';
    if (!correo) throw new Fallo(422, 'Revisa el correo: debe tener la forma nombre@ejemplo.com.');
    const clave = claveCorreo(correo);
    return bd.tx(async (q) => {
      await candadoGlobal(q); // el máximo se comprueba de a una
      await q('delete from solicitudes where clave = $1', [clave]); // invitarla ya es la respuesta
      if (fijos.has(clave)) return { correo, resultado: 'fija' as const };
      const [ya] = await q("update invitados set nota = case when $2 = '' then nota else $2 end where clave = $1 returning correo", [clave, nota]);
      if (ya) return { correo: ya.correo as string, resultado: 'repetida' as const };
      if ((await q('select google_correo from usuarios where google_correo is not null', [])).some((c) => claveCorreo(c.google_correo) === clave)) return { correo, resultado: 'con cuenta' as const };
      await agregarInvitado(q, admin, clave, correo, nota);
      return { correo, resultado: 'nueva' as const };
    });
  }
  /** Dentro de una transacción que ya tiene el candado global. */
  async function agregarInvitado(q: Consulta, admin: string, clave: string, correo: string, nota = '') {
    const [{ n }] = await q('select count(*)::int as n from invitados', []);
    if (n >= lim.invitados) throw new Fallo(409, `Ya hay ${n} personas invitadas, el máximo. Quita alguna antes de invitar a otra.`);
    await q('insert into invitados (clave, correo, nota, invitado_por) values ($1, $2, $3, $4)', [clave, correo, nota, admin]);
  }

  const yaResuelta = () => new Fallo(404, 'Esa solicitud ya se resolvió o venció.');
  /** Cuántas esperan respuesta; `undefined` para quien no administra, que no debe saber ni que existen. */
  async function solicitudesPendientes(usuario: string): Promise<number | undefined> {
    const [r] = await bd.q("select (select count(*)::int from solicitudes where estado = 'pendiente' and caduca > now()) as n from usuarios where id = $1 and admin", [usuario]);
    return r && (op.registro === 'abierto' ? 0 : r.n);
  }
  /** Aprobar equivale a invitar: la persona entra otra vez con Google y ahí se crea su cuenta. `lleno`: aprobada, pero hoy no queda lugar para crearla. */
  async function aprobar(admin: string, id: string): Promise<{ correo: string; lleno: boolean }> {
    await administrar(admin);
    return bd.tx(async (q) => {
      await candadoGlobal(q);
      const [s] = await q('select clave, correo from solicitudes where id = $1 and caduca > now()', [id]);
      if (!s) throw yaResuelta();
      if (!fijos.has(s.clave) && !(await q('select 1 from invitados where clave = $1', [s.clave])).length) await agregarInvitado(q, admin, s.clave, s.correo);
      await q('delete from solicitudes where clave = $1', [s.clave]);
      const [{ n }] = await q('select count(*)::int as n from usuarios', []);
      return { correo: s.correo as string, lleno: n >= lim.usuarios || await proyectos.pesoTotal(q) >= lim.global };
    });
  }
  /** Se recuerda un tiempo para que insistir no la devuelva a la lista de pendientes. */
  async function rechazar(admin: string, id: string) {
    await administrar(admin);
    if (!(await bd.q("update solicitudes set estado = 'rechazada', caduca = now() + $2 * interval '1 day' where id = $1 and estado = 'pendiente' and caduca > now() returning id", [id, lim.diasRechazo])).length) throw yaResuelta();
  }
  /** Olvida un rechazo: la persona puede volver a solicitar. */
  async function eliminarSolicitud(admin: string, id: string) {
    await administrar(admin);
    if (!(await bd.q("delete from solicitudes where id = $1 and estado = 'rechazada' returning id", [id])).length) throw yaResuelta();
  }

  /** Quita la invitación: evita que se cree una cuenta nueva y no toca la que ya exista ni sus proyectos. */
  async function quitarInvitado(admin: string, id: string) {
    await administrar(admin);
    if (!(await bd.q('delete from invitados where id = $1 returning id', [id])).length) throw new Fallo(404, 'Esa invitación ya no existe.');
  }

  /** Suspender corta la entrada, los agentes y los enlaces de esa cuenta; no borra nada y se puede deshacer. */
  async function suspender(admin: string, id: string, si: boolean) {
    await administrar(admin);
    const r = await bd.q('update usuarios set suspendido = case when $2 then coalesce(suspendido, now()) end where id = $1 and not admin returning id', [id, si]);
    if (!r.length) throw new Fallo(404, 'Esa cuenta no existe o administra la plataforma.');
  }

  return { administrar, entrarConGoogle, vincular, desvincular, activo, borrar, estadisticas, suspender, invitar, quitarInvitado, solicitudesPendientes, aprobar, rechazar, eliminarSolicitud };
}

export const datosCuenta = async (q: Consulta, usuario: string) => {
  const [u] = await q('select nombre, google_correo, google_sub is not null as google, clave_hash is not null as clave, admin from usuarios where id = $1', [usuario]);
  return { nombre: u.google_correo ?? u.nombre, google: u.google as boolean, correo: u.google_correo as string | null, clave: u.clave as boolean, admin: u.admin as boolean };
};
