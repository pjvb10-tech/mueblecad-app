/**
 * Lee un correo escrito a mano. Devuelve null si no lo es. Se quitan los espacios de los extremos y los caracteres invisibles que suelen venir al pegar desde el
 * teléfono; no se admiten letras fuera de ASCII, que permitirían imitar a otro correo.
 */
export function leerCorreo(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 400) return null;
  const c = v.replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]+/g, '').trim().replace(/^mailto:/i, '').toLowerCase();
  return c.length <= 254 && /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(c) && c.indexOf('@') <= 64 ? c : null;
}

/** Forma en que se comparan dos correos. En Gmail los puntos y lo que sigue a un «+» no distinguen cuentas, así que se ignoran. */
export function claveCorreo(correo: string): string {
  const c = correo.trim().toLowerCase(), i = c.lastIndexOf('@'), local = c.slice(0, i), dominio = c.slice(i + 1);
  return dominio === 'gmail.com' || dominio === 'googlemail.com' ? `${local.split('+')[0].replaceAll('.', '')}@gmail.com` : c;
}
