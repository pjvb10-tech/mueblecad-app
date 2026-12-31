import type { Consulta } from './bd';
import { resumen, secreto } from './seguridad';

/** Crea el usuario o, si ya existe, le cambia la clave y cierra sus sesiones. Devuelve la clave, que no se vuelve a poder leer. */
export async function nuevaClave(q: Consulta, nombre: string): Promise<string> {
  const clave = secreto();
  const [u] = await q('insert into usuarios (nombre, clave_hash) values ($1, $2) on conflict (nombre) do update set clave_hash = excluded.clave_hash returning id', [nombre, resumen(clave)]);
  await q('delete from sesiones where usuario_id = $1', [u.id]);
  return clave;
}

export async function crearSesion(q: Consulta, usuarioId: string, dias: number): Promise<string> {
  const sesion = secreto();
  await q("insert into sesiones (hash, usuario_id, caduca) values ($1, $2, now() + $3 * interval '1 day')", [resumen(sesion), usuarioId, dias]);
  return sesion;
}
