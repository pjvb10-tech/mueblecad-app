// Tipos de server/huella.cjs (lo usan también el servidor en línea y las pruebas).
declare const h: {
  canonico(v: unknown): string;
  catalogoUsado<T extends { id: string }>(project: object, catalogo: T[]): T[];
  huella(project: object, catalogo: { id: string }[]): string;
  sha(d: string | Uint8Array): string;
  texturasDe(project: object): { ids: string[]; imagenes: string[] };
};
export default h;
