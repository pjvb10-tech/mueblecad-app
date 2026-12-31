import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createStore, store as sharedStore, SCREENSHOT_FILE, DATA_DIR, type Store } from './store';
import { createLibrary } from './library';
import { fail, toolKit } from './mcpKit';
import { projectView, registerBudgetTools, registerFurnitureTools, registerProjectTools } from './mcpCore';
import { registerDesignTools } from './mcpDesign';
import { registerFinishTools } from './mcpFinish';
import { registerMeshTools } from './mcpMesh';
import { registerRoomTools } from './mcpRooms';
import { registerPartTools } from './mcpParts';
import { registerDrawingTools } from './mcpDrawing';
import { registerTrimExtendTools } from './mcpTrimExtend';
import { registerDrawingIoTools } from './mcpDrawingIO';
import { registerFormatTools } from './mcpFormats';
import { registerHatchBlockTools } from './mcpHatchBlocks';
import { registerExportViewTools } from './mcpExportView';
import { registerMcadTools } from './mcpMcad';
import { registerCutTools } from './mcpCuts';
import { registerCutExportTools } from './mcpCutExport';
import { dxf, gcode, gcodeWarnings, piecesCsv } from '../src/core/export';
import { nest } from '../src/core/nesting';

/**
 * Fábrica del servidor MCP: la usan el transporte stdio y cada sesión del transporte HTTP (server/mcpHttp.ts), así ambos ofrecen las mismas herramientas.
 * El cuerpo va sin sangría a propósito: registra aquí dentro las herramientas nuevas.
 */
function createMcpServer(store: Store = sharedStore): McpServer {
const server = new McpServer({ name: 'mueblecad', version: '0.4.0' });
const kit = toolKit(server, (call) => store.logActivity(call)); // cada llamada queda en actividad.json: la app la muestra en vivo
const lib = createLibrary(store);

const view = projectView(store);

// ---------------------------------------------------------------- proyecto

registerProjectTools(kit, store); // get_project, list_furniture (server/mcpCore.ts)

// ---------------------------------------------------------------- muebles y piezas

registerPartTools(kit, store); // add_part, update_part, batch_parts, list_parts, get_solids
registerFurnitureTools(kit, store); // set_edge_round, remove_*, move_furniture, add_material, set_kerf, add_cabinet, resize_furniture, fit_to_room, set_layer, clear_parts, set_room

// ---------------------------------------------------------------- cortes y presupuesto

registerBudgetTools(kit, store); // auto_edges, set_prices, calc_hardware, get_budget, get_cutlist, optimize_cuts

kit.files('export_files', 'Genera archivos de fabricación en la carpeta export/ de los datos: CSV de piezas, DXF de planchas y G-code para CNC. Devuelve las rutas. EN: write CSV/DXF/G-code files.',
  { toolDiameter: z.number().positive().optional().describe('Diámetro de la fresa del G-code (mm), 6 por defecto') },
  ({ toolDiameter }) => {
    const project = view();
    const result = nest(project);
    const dir = path.join(DATA_DIR, 'export');
    fs.mkdirSync(dir, { recursive: true });
    const base = project.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 80) || 'proyecto';
    const files: Record<string, string> = {
      [`${base}-piezas.csv`]: piecesCsv(project, result),
      [`${base}-planchas.dxf`]: dxf(project, result),
      [`${base}.nc`]: gcode(project, result, toolDiameter ? { toolDiameter } : {}),
    };
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    return { folder: dir, files: Object.keys(files), warnings: [...result.warnings, ...gcodeWarnings(result, toolDiameter)] };
  });

// ---------------------------------------------------------------- respaldos

kit.read('list_backups', 'Copias de respaldo de project.json hechas por el agente en respaldos/ (project-… antes de cada cambio, sesion-… antes del primer cambio de cada sesión). EN: list project backups.', {}, () => store.listBackups());
kit.write('restore_backup', 'Restaura una copia de respaldo (nombre de list_backups) como project.json; antes guarda el estado actual. Pierde los cambios posteriores a esa copia. EN: restore a backup.', { name: z.string() }, ({ name }) => store.restoreBackup(name));

// ---------------------------------------------------------------- acabados, habitaciones, captura

registerDesignTools(kit, store); // check_design, get_hardware_models, set_hardware_models (server/mcpDesign.ts)
registerFinishTools(kit, store, lib);
registerFormatTools(kit, store, DATA_DIR); // import_file, export_model, export_drawing, find_boards, convert_boards, list_formats (server/mcpFormats.ts)
registerMeshTools(kit, store, DATA_DIR); // import_mesh (OBJ/STL/glTF -> piezas form 'mesh')
registerRoomTools(kit, store);
registerDrawingIoTools(kit, store, DATA_DIR); // import_dxf, export_dxf, export_pdf (server/mcpDrawingIO.ts)
registerHatchBlockTools(kit, store); // sombreados y bloques: draw_hatch, block_*, insert_block, explode_insert (server/mcpHatchBlocks.ts)
registerExportViewTools(kit, store, DATA_DIR); // save_view, request_view_export, list_view_exports (server/mcpExportView.ts)
registerMcadTools(kit, store, DATA_DIR); // export_mcad, import_mcad (server/mcpMcad.ts)
registerCutTools(kit, store); // ajustes de corte, perfiles, planchas y retazos, pérdidas (server/mcpCuts.ts)
registerCutExportTools(kit, store, DATA_DIR); // list_cut_templates, preview_cut_export, export_cut_list (server/mcpCutExport.ts)
registerDrawingTools(kit, store); // dibujo 2D: draw_*, edición, capas, consultas, render, extrude_entity (server/mcpDrawing.ts)
registerTrimExtendTools(kit, store); // trim_entity, extend_entity (server/mcpTrimExtend.ts)

kit.read('get_screenshot', 'Devuelve la última captura del visor 3D. La app web/escritorio debe estar abierta en la pestaña 3D: es ella quien guarda latest.png; sin la app no hay captura (o es antigua). EN: last 3D viewport capture (needs the app open on the 3D tab).', {}, () => {
  if (!fs.existsSync(SCREENSHOT_FILE)) return fail('Aún no hay captura. Abre la app (MuebleCAD.exe o npm run dev) en la pestaña 3D.');
  const age = Math.round((Date.now() - fs.statSync(SCREENSHOT_FILE).mtimeMs) / 60000);
  return {
    content: [
      { type: 'text' as const, text: age > 5 ? `Aviso: la captura tiene ${age} min; puede no reflejar el estado actual (abre la app en la pestaña 3D).` : 'Captura reciente del visor 3D.' },
      { type: 'image' as const, data: fs.readFileSync(SCREENSHOT_FILE).toString('base64'), mimeType: 'image/png' },
    ],
  };
});

return server;
}

// Sin argumentos: stdio (lo lanza cada cliente). Con --http: servidor local en 127.0.0.1 (lo lanza la app; ver server/mcpHttpManager.cjs).
if (process.argv.includes('--http')) {
  import('./mcpHttp').then((m) => m.runHttpProcess(() => createMcpServer(createStore(DATA_DIR)), DATA_DIR)).catch((e) => { console.error(e); process.exit(1); });
} else {
  createMcpServer().connect(new StdioServerTransport()).catch((e) => { console.error(e); process.exit(1); });
}
