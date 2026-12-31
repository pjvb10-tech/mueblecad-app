export const MAX_BYTES: number;
export function leerPlantillas(dataDir: string): Record<string, unknown>[];
export function guardarPlantilla(dataDir: string, id: string, t: unknown): void;
export function borrarPlantilla(dataDir: string, id: string): boolean;
