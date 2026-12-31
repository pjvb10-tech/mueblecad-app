/** Topes de la versión en línea. Único lugar donde se cambian; el servidor los aplica y el panel los muestra. */
export const MAX_PROYECTOS_POR_USUARIO = 10;

const MB = 1024 * 1024;

export interface Limites {
  proyectos: number;
  /** Cuerpo de una petición (Vercel corta en 4,5 MB). El .mcad viaja comprimido. */
  cuerpo: number;
  /** El .mcad ya descomprimido (también frena los archivos comprimidos maliciosos). */
  mcad: number;
  imagen: number;
  /** Lo que se guarda de un proyecto: contenido, versión para visitantes y texturas. */
  porProyecto: number;
  porUsuario: number;
  notas: number;
  textoNota: number;
  enlaces: number;
  /** Intentos fallidos de entrar por dirección IP en cada ventana. */
  intentos: number;
  ventanaIntentosMin: number;
  sesionDias: number;
}

/** Pensados para Neon gratuito (1 GB): un usuario usa como mucho una décima parte. */
export const LIMITES: Limites = {
  proyectos: MAX_PROYECTOS_POR_USUARIO,
  cuerpo: 4 * MB,
  mcad: 24 * MB,
  imagen: 4 * MB,
  porProyecto: 15 * MB,
  porUsuario: 100 * MB,
  notas: 30,
  textoNota: 200,
  enlaces: 20,
  intentos: 10,
  ventanaIntentosMin: 15,
  sesionDias: 30,
};
