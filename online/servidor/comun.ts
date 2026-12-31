import type { Consulta } from './bd';
import type { Opciones } from './opciones';
import { resumen } from './seguridad';

/** Error previsto, con un mensaje para mostrar tal cual. */
export class Fallo extends Error { constructor(readonly estado: number, mensaje: string) { super(mensaje); } }

export const mb = (b: number) => `${(b / 1048576).toLocaleString('es', { maximumFractionDigits: 1 })} MB`;
export const json = (datos: unknown, estado = 200, cabeceras: Record<string, string> = {}) =>
  new Response(JSON.stringify(datos), { status: estado, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cabeceras } });
export const escaparHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Lee el cuerpo sin guardar nunca más del tope, diga lo que diga Content-Length. */
export async function leerCuerpo(req: Request, max: number): Promise<Buffer> {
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
export async function leerJson(req: Request, max = 64 * 1024): Promise<any> {
  const b = await leerCuerpo(req, max);
  try {
    const v = JSON.parse(b.toString('utf8'));
    if (v && typeof v === 'object') return v;
  } catch { /* abajo */ }
  throw new Fallo(400, 'La petición no es válida.');
}

export const mismoSitio = (req: Request) => {
  try { return new URL(req.headers.get('origin') ?? '').host === req.headers.get('host'); } catch { return false; }
};

/** Dirección pública de la plataforma. */
export function direccion(req: Request, op: Opciones): string {
  if (op.url) return op.url;
  const host = req.headers.get('host') ?? 'localhost';
  return `${/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) ? 'http' : 'https'}://${host}`;
}

/**
 * Suma uno a un contador por ventana de tiempo y devuelve cuánto va. Una sola sentencia: las peticiones simultáneas no se saltan el tope,
 * y se cuenta antes de atender. Las direcciones IP entran como resumen.
 */
export async function contar(q: Consulta, clave: string, segundos: number): Promise<number> {
  const [{ cuenta }] = await q(
    `insert into intentos (clave) values ($1) on conflict (clave) do update set
       cuenta = case when intentos.desde < now() - $2 * interval '1 second' then 1 else intentos.cuenta + 1 end,
       desde = case when intentos.desde < now() - $2 * interval '1 second' then now() else intentos.desde end
     returning cuenta`, [clave, segundos]);
  return cuenta;
}
export const claveIp = (que: string, ip: string) => `${que}:${resumen(ip).slice(0, 32)}`;

/** Borra lo vencido. Se llama al entrar, al registrar clientes y al autorizar agentes: no hace falta una tarea programada. */
export async function limpiar(q: Consulta) {
  await q('delete from sesiones where caduca < now()', []);
  await q('delete from google_flujos where caduca < now()', []);
  await q('delete from solicitudes where caduca < now()', []);
  await q("delete from intentos where desde < now() - interval '2 days'", []);
  await q("delete from oauth_codigos where caduca < now() - interval '1 day'", []);
  await q('delete from oauth_tokens where caduca < now()', []);
  await q("delete from conexiones c where (c.revocada < now() - interval '7 days' or c.creada < now() - interval '1 day') and not exists (select 1 from oauth_tokens t where t.conexion_id = c.id)", []);
  await q("delete from oauth_clientes c where c.creado < now() - interval '30 days' and c.leido < now() - interval '30 days' and not exists (select 1 from conexiones x where x.cliente_id = c.id)", []);
}

/** Candado global de una transacción: ordena las altas y las comprobaciones del espacio total. */
export const candadoGlobal = (q: Consulta) => q('select pg_advisory_xact_lock(7203119)', []);
