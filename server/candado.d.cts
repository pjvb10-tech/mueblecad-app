// Tipos de server/candado.cjs (se importa desde TypeScript y entra al paquete del MCP con esbuild).
declare const c: { conCandado<T>(dir: string, fn: () => T): T; escribirSeguro(file: string, data: string | Uint8Array): void };
export default c;
