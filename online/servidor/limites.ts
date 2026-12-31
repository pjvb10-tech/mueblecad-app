/** Topes de la versión en línea. Único lugar donde se cambian; el servidor los aplica y el panel los muestra. */
export const MAX_PROYECTOS_POR_USUARIO = 10;

const MB = 1024 * 1024;

export interface Limites {
  proyectos: number;
  /** Cuerpo de una petición (Vercel corta en 4,5 MB). El .mcad viaja comprimido. */
  cuerpo: number;
  /** El .mcad ya descomprimido (también frena los archivos comprimidos maliciosos). */
  mcad: number;
  piezas: number;
  imagen: number;
  /** Lo que se guarda de un proyecto: contenido, versión para visitantes, texturas e historial. */
  porProyecto: number;
  /** Total de una cuenta, salvo que tenga su propio tope en usuarios.tope_bytes. */
  porUsuario: number;
  /** Total de quien instala la plataforma. */
  porDueno: number;
  /** Total de todas las cuentas. Deja margen en el 1 GB de Neon para índices y para su propio historial. */
  global: number;
  usuarios: number;
  /** Historial: las últimas versiones, más la primera de cada uno de los últimos días, sin pasar del espacio. */
  versiones: number;
  diasVersiones: number;
  historial: number;
  notas: number;
  textoNota: number;
  enlaces: number;
  /** Intentos fallidos de entrar por dirección IP en cada ventana. */
  intentos: number;
  ventanaIntentosMin: number;
  sesionDias: number;
  /** Agentes. */
  conexiones: number;
  cuerpoMcp: number;
  respuestaMcp: number;
  mcpPorMinuto: number;
  mcpPorMinutoUsuario: number;
  mcpPorDiaUsuario: number;
  registrosPorHora: number;
  registrosPorDia: number;
  altasPorDia: number;
  /** Personas invitadas desde el panel de administración. */
  invitados: number;
  invitacionesPorHora: number;
}

/** Pensados para lo gratuito de Neon: 1 GB, 5 GB de salida y 100 horas de cómputo al mes. */
export const LIMITES: Limites = {
  proyectos: MAX_PROYECTOS_POR_USUARIO,
  cuerpo: 4 * MB,
  mcad: 24 * MB,
  piezas: 10_000,
  imagen: 4 * MB,
  porProyecto: 15 * MB,
  porUsuario: 25 * MB,
  porDueno: 100 * MB,
  global: 700 * MB,
  usuarios: 30,
  versiones: 10,
  diasVersiones: 10,
  historial: 5 * MB,
  notas: 30,
  textoNota: 200,
  enlaces: 20,
  intentos: 10,
  ventanaIntentosMin: 15,
  sesionDias: 30,
  conexiones: 20,
  cuerpoMcp: 2 * MB,
  respuestaMcp: 80_000,
  mcpPorMinuto: 60,
  mcpPorMinutoUsuario: 100,
  mcpPorDiaUsuario: 3000,
  registrosPorHora: 30,
  registrosPorDia: 500,
  altasPorDia: 5,
  invitados: 100,
  invitacionesPorHora: 60,
};
