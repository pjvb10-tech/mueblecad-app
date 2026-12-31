import type { BD, Consulta } from './bd';
import { claveCorreo } from './correos';
import type { Limites } from './limites';
import type { Opciones } from './opciones';

/** Envío por Resend. Todo sale de variables de entorno; sin ellas no se envía nada. */
export interface Correo { clave: string; para: string; de: string; url: string }
export const RESEND = 'https://api.resend.com/emails';

const cuantos = (n: number, uno: string, varios: string) => (n ? [`${n} ${n === 1 ? uno : varios}`] : []);
const PACIENCIA = 8000, REVISAR = 5 * 60_000;

/** Deja una tarea para después de responder. En Vercel la función se congela al responder, salvo que se le pida esperar. */
async function despues(p: Promise<unknown>) {
  const ctx = (globalThis as any)[Symbol.for('@vercel/request-context')]?.get?.();
  if (typeof ctx?.waitUntil === 'function') { ctx.waitUntil(p); return; }
  // si Vercel cambiara ese mecanismo, se espera un momento para no perder el aviso
  if (process.env.VERCEL) await Promise.race([p, new Promise((ok) => { setTimeout(ok, 1500).unref(); })]);
}

export type Avisos = ReturnType<typeof crearAvisos>;

/**
 * Avisos por correo, solo a quien administra: cuántas solicitudes de acceso y cuántos comentarios nuevos en sus proyectos. Nunca de quién ni qué
 * dicen. El primero sale enseguida y los siguientes se agrupan. No hay tareas programadas: lo agrupado sale con la siguiente actividad del sitio.
 */
export function crearAvisos(bd: BD, op: Opciones) {
  const c: Correo | undefined = op.url && op.correo ? { ...op.correo, url: op.url } : undefined, lim: Limites = op.limites;

  /** Proyectos cuyos comentarios se avisan: los de la cuenta administradora con ese correo o, si ninguna lo tiene, los de la única que haya. */
  async function destinataria(q: Consulta): Promise<string | null> {
    const l = await q('select id, google_correo from usuarios where admin and suspendido is null', []);
    return (l.find((u) => u.google_correo && claveCorreo(u.google_correo) === claveCorreo(c!.para)) ?? (l.length === 1 ? l[0] : null))?.id ?? null;
  }

  async function enviar() {
    // lo que se va a contar se marca antes de enviar, con la fila bloqueada: dos instancias a la vez no mandan el mismo aviso
    const lote = await bd.tx(async (q) => {
      const [e] = await q(`select activo, (ultimo is not null and ultimo > now() - $1 * interval '1 minute') as pronto, (dia = current_date and enviados >= $2) as lleno from avisos_correo for update`, [lim.agruparAvisosMin, lim.avisosPorDia]);
      if (!e?.activo || e.pronto || e.lleno) return null;
      const s = await q("update solicitudes set avisado = true where not avisado and estado = 'pendiente' and caduca > now() returning id", []);
      const d = await destinataria(q);
      const m = d ? await q("update comentarios c set avisado = true from proyectos p where p.id = c.proyecto_id and p.usuario_id = $1 and not c.avisado and c.creado > now() - interval '2 days' returning c.id", [d]) : [];
      if (!s.length && !m.length) return null;
      await q('update avisos_correo set ultimo = now(), enviados = case when dia = current_date then enviados + 1 else 1 end, dia = current_date', []);
      return { s: s.map((x) => x.id as string), m: m.map((x) => x.id as string) };
    });
    if (!lote) return;
    const que = [...cuantos(lote.s.length, 'solicitud de acceso', 'solicitudes de acceso'), ...cuantos(lote.m.length, 'comentario nuevo', 'comentarios nuevos')].join(' y ');
    let estado: number | string;
    try {
      const r = await op.buscar(RESEND, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(PACIENCIA), headers: { authorization: `Bearer ${c!.clave}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: c!.de, to: [c!.para], subject: `MuebleCAD: ${que}`, text: `Tienes ${que}.\n\nRevísalo en tu panel:\n${c!.url}/\n\nPuedes apagar estos avisos en Administración → Avisos por correo.` }),
      });
      estado = r.status;
    } catch (e) { estado = (e as Error).name; } // sin el mensaje: podría traer datos de la petición
    const bien = typeof estado === 'number' && estado >= 200 && estado < 300;
    if (!bien) {
      console.error('No se pudo enviar un aviso por correo:', estado);
      // se vuelven a contar en el próximo
      await bd.q('update solicitudes set avisado = false where id = any($1::uuid[])', [lote.s]);
      await bd.q("update comentarios set avisado = false where id = any($1::uuid[]) and texto <> ''", [lote.m]);
    }
    await bd.q('update avisos_correo set fallo = $1', [!bien]);
  }

  /** Hay algo nuevo que avisar. Nunca lanza ni hace esperar a quien lo causó. */
  const avisar = async () => { if (c) await despues(enviar().catch((e) => console.error('Avisos por correo:', (e as Error).name))); };
  let revisado = 0;
  /** Con cualquier actividad, como mucho cada 5 minutos por instancia: saca lo que quedó agrupado. */
  const revisar = async () => { if (c && Date.now() - revisado > REVISAR) { revisado = Date.now(); await avisar(); } };

  async function estado() {
    const [e] = await bd.q('select activo, fallo from avisos_correo', []);
    return { configurado: !!c, activo: !!e?.activo, fallo: !!e?.fallo };
  }
  /** Al volver a encenderlos no se avisa de lo que pasó mientras estaban apagados. */
  const activar = (si: boolean) => bd.tx(async (q) => {
    const [antes] = await q('select activo from avisos_correo for update', []);
    if (si && !antes.activo) { await q('update solicitudes set avisado = true where not avisado', []); await q('update comentarios set avisado = true where not avisado', []); }
    await q('update avisos_correo set activo = $1, fallo = false', [si]);
  });

  return { avisar, revisar, estado, activar };
}
