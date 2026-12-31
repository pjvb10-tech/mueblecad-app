import fs from 'node:fs';
import path from 'node:path';
import type { Kit } from './mcpKit';
import { registerCutToolsWith } from './mcpCutTools';
import { atomicWrite, type Store } from './store';
import { parseLibrary, type CutLibrary } from '../src/core/cutProfiles';

/** Ajustes de corte por MCP con los perfiles en perfiles-corte.json. Las herramientas están en mcpCutTools.ts. */
export function registerCutTools(kit: Kit, store: Store): void {
  const file = path.join(store.dataDir, 'perfiles-corte.json');
  const readLib = (): CutLibrary => {
    if (!fs.existsSync(file)) return parseLibrary(null);
    try { return parseLibrary(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { throw new Error('perfiles-corte.json no es un JSON válido; no se modificó nada. Corrígelo o bórralo para empezar de nuevo.'); }
  };
  const editLib = <T>(fn: (lib: CutLibrary) => T): T => { const lib = readLib(); const r = fn(lib); fs.mkdirSync(store.dataDir, { recursive: true }); atomicWrite(file, JSON.stringify(lib, null, 2)); return r; };
  registerCutToolsWith(kit, store, { read: readLib, edit: editLib });
}
