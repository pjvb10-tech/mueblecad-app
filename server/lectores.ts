import fs from 'node:fs';
import path from 'node:path';
import type { FormatAssets, WasmName } from '../src/core/formats/assets';

/**
 * Lectores y escritores de formatos para Node (MCP). Se carga solo cuando una herramienta lo pide; en la app empaquetada es un archivo
 * aparte (dist-mcp/formatos.cjs) para que el MCP arranque igual de rápido. Ver lectoresCarga.ts y build/build-mcp.cjs.
 */
export * from '../src/core/formats/engine';
export { scanBoxes, convertBoxes } from '../src/core/formats/boxes';

const DEV: Record<WasmName, string> = { libredwg: '@mlightcad/libredwg-web/wasm/libredwg-web.wasm', occt: 'occt-import-js/dist/occt-import-js.wasm', ifc: 'web-ifc/web-ifc-node.wasm' };
const fileOf = (n: WasmName): string => {
  const packed = path.join(import.meta.dirname, 'wasm', `${n}.wasm`), dev = path.resolve(import.meta.dirname, '..', 'node_modules', DEV[n]);
  const hit = [packed, dev].find((f) => fs.existsSync(f));
  if (!hit) throw new Error(`Falta un componente de la instalación (${n}.wasm). Reinstala MuebleCAD.`);
  return hit;
};
export const nodeAssets: FormatAssets = { wasm: async (n) => new Uint8Array(fs.readFileSync(fileOf(n))), wasmPath: async (n) => fileOf(n) };
