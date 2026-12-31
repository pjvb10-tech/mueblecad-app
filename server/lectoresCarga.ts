import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/** true solo dentro de dist-mcp/mcp.cjs (lo define build/build-mcp.cjs). */
declare const __MUEBLECAD_BUNDLE__: boolean | undefined;
const bundled = typeof __MUEBLECAD_BUNDLE__ !== 'undefined';

type Formats = typeof import('./lectores');
let loading: Promise<Formats> | null = null;

/** Carpetas donde puede estar formatos.cjs: junto a mcp.cjs, o dentro de la app instalada (mcp.cjs se copia a la carpeta de datos). */
function packedDirs(): string[] {
  const exe = path.dirname(process.execPath);
  return [process.env.MUEBLECAD_FORMATOS, import.meta.dirname, path.join(exe, 'resources', 'app.asar', 'dist-mcp'), path.join(exe, '..', 'Resources', 'app.asar', 'dist-mcp')].filter((d): d is string => !!d);
}

export function loadFormats(): Promise<Formats> {
  // stdout es el canal del protocolo MCP: algunas librerías escriben avisos con console.log
  console.log = console.info = console.debug = (...a: unknown[]) => console.error(...a);
  loading ??= (async () => {
    if (!bundled) return import('./lectores');
    const file = packedDirs().map((d) => path.join(d, 'formatos.cjs')).find((f) => fs.existsSync(f));
    if (!file) throw new Error('No se encontró el módulo de formatos (formatos.cjs). Actualiza o reinstala MuebleCAD y vuelve a copiar la configuración desde «Conectar agente».');
    return createRequire(file)(file) as Formats;
  })();
  loading.catch(() => { loading = null; });
  return loading;
}
