/** Motores WebAssembly que se cargan solo cuando hacen falta. Cada entorno (navegador, Node, .exe) dice de dónde salen, siempre en local. */
export type WasmName = 'libredwg' | 'occt' | 'ifc';
export interface FormatAssets {
  /** Contenido del .wasm. */
  wasm(name: WasmName): Promise<Uint8Array>;
  /** Ruta o URL del .wasm, para el motor IFC (que lo abre él mismo). */
  wasmPath(name: WasmName): Promise<string>;
}
/** Copia ajustada como ArrayBuffer propio. */
export const toArrayBuffer = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
