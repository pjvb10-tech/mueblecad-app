import { drawingToDxf } from '../dxfDrawing';
import type { Drawing } from '../types';
import { toArrayBuffer, type FormatAssets } from './assets';

/** DWG de AutoCAD. Leer: LibreDWG (WebAssembly, GPL) y, si falla, acad-ts (MIT). Escribir: acad-ts a partir de nuestro DXF. */

const DWG_NAMES: Record<string, string> = { AC1009: 'R11/R12', AC1012: 'R13', AC1014: 'R14', AC1015: '2000', AC1018: '2004', AC1021: '2007', AC1024: '2010', AC1027: '2013', AC1032: '2018' };
export const isDwg = (b: Uint8Array): boolean => b.length > 6 && b[0] === 0x41 && b[1] === 0x43 && /^(AC1\.\d|AC2\.\d|AC10\d\d)/.test(String.fromCharCode(...b.subarray(0, 6)));
export function dwgVersion(b: Uint8Array): string { const v = String.fromCharCode(...b.subarray(0, 6)); return DWG_NAMES[v] ? `${DWG_NAMES[v]} (${v})` : v; }

async function viaLibreDwg(bytes: Uint8Array, assets: FormatAssets): Promise<string> {
  const { createModule } = await import('@mlightcad/libredwg-web');
  const lib = await (createModule as unknown as (o: object) => Promise<{ FS: { writeFile(n: string, d: Uint8Array): void; readFile(n: string): Uint8Array; analyzePath(n: string): { exists: boolean } }; dwg_write_dxf(i: string, o: string): number }>)({ wasmBinary: await assets.wasm('libredwg'), print: () => {}, printErr: () => {} });
  lib.FS.writeFile('in.dwg', bytes);
  const code = lib.dwg_write_dxf('in.dwg', 'out.dxf'); // los códigos < 128 son avisos: el DXF se escribe igual
  if (code >= 128 || !lib.FS.analyzePath('out.dxf').exists) throw new Error(`LibreDWG no pudo leerlo (código ${code})`);
  const dxf = lib.FS.readFile('out.dxf');
  if (dxf.length < 100) throw new Error('LibreDWG no produjo contenido');
  const { decodeDxfBytes } = await import('./dxfBytes');
  return decodeDxfBytes(dxf);
}

async function viaAcadTs(bytes: Uint8Array): Promise<string> {
  const A = await import('@node-projects/acad-ts');
  const doc = A.DwgReader.readFromStream(toArrayBuffer(bytes));
  const out: string[] = [];
  A.DxfWriter.writeToStream({ write: (v: string) => { out.push(v); } }, doc, false);
  return out.join('');
}

/** DWG -> texto DXF. `check` decide si el resultado sirve ('vacio' = se lee pero no trae nada); si no, se prueba el segundo motor. */
export async function dwgToDxf(bytes: Uint8Array, assets: FormatAssets, check: (dxf: string) => 'bien' | 'vacio' | 'mal' = () => 'bien'): Promise<{ dxf: string; motor: string }> {
  if (!isDwg(bytes)) throw new Error('El archivo no es un DWG válido (no empieza por la marca ACxxxx).');
  const errors: string[] = [];
  let weak: { dxf: string; motor: string } | null = null;
  for (const [motor, run] of [['LibreDWG', () => viaLibreDwg(bytes, assets)], ['acad-ts', () => viaAcadTs(bytes)]] as const) {
    try {
      const dxf = await run();
      const c = check(dxf);
      if (c === 'bien') return { dxf, motor };
      if (c === 'vacio') weak ??= { dxf, motor }; else errors.push(`${motor}: el contenido está incompleto`);
    } catch (e) { errors.push(`${motor}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  if (weak) return weak;
  throw new Error(`No pude leer el DWG (versión ${dwgVersion(bytes)}). ${errors.join('; ')}. El archivo parece dañado; si se abre en AutoCAD o en un visor, guárdalo desde ahí como DXF o como DWG 2013.`);
}

export type DwgVersion = '2000' | '2004' | '2010' | '2013' | '2018';
const DWG_CODES: Record<DwgVersion, string> = { 2000: 'AC1015', 2004: 'AC1018', 2010: 'AC1024', 2013: 'AC1027', 2018: 'AC1032' };

/** Escribe uno o varios dibujos como DWG (por omisión 2013) y comprueba el resultado releyéndolo. */
export async function drawingToDwg(input: Drawing | Drawing[], version: DwgVersion = '2013'): Promise<Uint8Array> {
  const A = await import('@node-projects/acad-ts');
  const doc = A.DxfReader.readFromStream(new TextEncoder().encode(drawingToDxf(input)));
  (doc.header as unknown as { version: unknown }).version = (A.ACadVersion as unknown as Record<string, unknown>)[DWG_CODES[version]];
  doc.header!.splineType = 6; // AutoCAD solo admite 5 o 6; 0 sale como error en AUDIT
  for (const b of doc.blockRecords ?? []) { b.canScale = false; b.isExplodable = true; } // en el DWG `canScale` significa «solo escala uniforme»
  const bytes = A.DwgWriter.writeToBuffer(doc);
  const count = (d: typeof doc): number => { let n = 0; for (const _ of d.modelSpace?.entities ?? []) n++; return n; };
  const back = A.DwgReader.readFromStream(toArrayBuffer(bytes));
  if (count(back) !== count(doc)) throw new Error('El DWG generado no pasó la comprobación (faltan entidades). Exporta en DXF.');
  return bytes;
}
