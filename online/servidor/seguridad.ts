import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Secreto de 256 bits, apto para una dirección web. */
export const secreto = () => randomBytes(32).toString('base64url');
export const FORMA_SECRETO = /^[A-Za-z0-9_-]{43}$/;

/**
 * Los secretos (clave del dueño, sesiones y enlaces) son aleatorios de 256 bits, no contraseñas elegidas por una persona:
 * no se pueden adivinar probando, así que basta SHA-256 y no hace falta una función lenta. En la base solo queda este resumen.
 */
export const resumen = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');

/** Ficha anti-CSRF: depende de la sesión y no permite deducirla. */
export const fichaCsrf = (sesion: string) => resumen(`csrf:${sesion}`);

export function iguales(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
