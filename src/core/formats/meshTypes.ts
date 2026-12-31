import type { RawObject } from '../meshImport';

/** Resultado de leer un modelo 3D, antes de convertirlo en piezas. Las coordenadas son las del archivo. */
export interface ParsedMesh {
  objs: RawObject[];
  /** Factor a mm que declara el archivo (falta si el formato no lo guarda). */
  toMm?: number;
  /** Eje vertical declarado o propio del formato (falta si no se sabe). */
  up?: 'x' | 'y' | 'z';
  avisos: string[];
}

/** Matriz 4×4 por columnas (como glTF y three.js). */
export type M4 = number[];
export const I4: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function mul4(a: M4, b: M4): M4 {
  const o = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const det3 = (m: M4): number => m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);

/** Agrega triángulos a un objeto aplicando una matriz; si la matriz es un espejo invierte el sentido de las caras. */
export function addTris(o: RawObject, pos: ArrayLike<number>, idx: ArrayLike<number> | null, m?: M4): void {
  const base = o.pos.length / 3;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (m) o.pos.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
    else o.pos.push(x, y, z);
  }
  const n = idx ? idx.length : Math.floor(pos.length / 3);
  const flip = !!m && det3(m) < 0;
  for (let i = 0; i + 2 < n; i += 3) {
    const a = idx ? idx[i] : i, b = idx ? idx[i + 1] : i + 1, c = idx ? idx[i + 2] : i + 2;
    if (flip) o.idx.push(base + a, base + c, base + b); else o.idx.push(base + a, base + b, base + c);
  }
}
const h2 = (v: number): string => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
/** Color "#rrggbb" de componentes 0..1. */
export const rgbHex = (r: number, g: number, b: number): string => `#${h2(r)}${h2(g)}${h2(b)}`;
/** Color lineal (glTF, three.js) a sRGB. */
export const linHex = (r: number, g: number, b: number): string => { const s = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055); return rgbHex(s(r), s(g), s(b)); };
