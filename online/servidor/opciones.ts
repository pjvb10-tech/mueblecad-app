import { LIMITES, type Limites } from './limites';

/** Direcciones de Google (OpenID Connect). Las pruebas usan un Google simulado. */
export interface Google { id: string; secreto: string; autorizar: string; token: string; claves: string; emisores: string[] }
export const GOOGLE = {
  autorizar: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  claves: 'https://www.googleapis.com/oauth2/v3/certs',
  emisores: ['https://accounts.google.com', 'accounts.google.com'],
};

export interface Opciones {
  limites: Limites;
  /** Dirección pública fija (sin barra final). Sin ella se usa la de cada petición. */
  url?: string;
  google?: Google;
  registro: 'abierto' | 'lista';
  /** Correos que pueden crear cuenta con Google cuando el registro es por lista, además de los invitados desde el panel. En minúsculas. */
  correos: string[];
  /** Dónde escribir a quien administra la plataforma; sin él, las páginas legales enlazan al repositorio. */
  contacto?: string;
  /** Avisos por correo a quien administra (Resend). También hace falta `url`: la dirección que va en el correo no puede salir de la petición. */
  correo?: { clave: string; para: string; de: string };
  /** Para leer los documentos de los clientes OAuth y enviar correos. */
  buscar: typeof fetch;
}

export const opciones = (o: Partial<Opciones> = {}): Opciones => ({ limites: LIMITES, registro: 'lista', correos: [], buscar: fetch, ...o });

export function opcionesDeEntorno(env: Record<string, string | undefined> = process.env): Opciones {
  const v = (k: string) => env[k]?.trim() || undefined;
  const maximo = Number(v('MAX_USUARIOS'));
  const id = v('GOOGLE_CLIENT_ID'), secreto = v('GOOGLE_CLIENT_SECRET');
  // la dirección de producción fija evita que una vista previa o un alias se presente como otro servidor de autorización
  const url = v('URL_PUBLICA') ?? (v('VERCEL_PROJECT_PRODUCTION_URL') && `https://${v('VERCEL_PROJECT_PRODUCTION_URL')}`);
  const resend = v('RESEND_API_KEY'), para = v('AVISOS_PARA');
  return opciones({
    limites: { ...LIMITES, ...(Number.isInteger(maximo) && maximo > 0 ? { usuarios: maximo } : {}) },
    url: url?.replace(/\/+$/, ''),
    google: id && secreto ? { id, secreto, ...GOOGLE } : undefined,
    registro: v('REGISTRO') === 'abierto' ? 'abierto' : 'lista',
    correos: (v('CORREOS_PERMITIDOS') ?? '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean),
    contacto: v('CONTACTO_PUBLICO'),
    correo: resend && para ? { clave: resend, para, de: v('AVISOS_DE') ?? 'MuebleCAD <onboarding@resend.dev>' } : undefined,
  });
}
