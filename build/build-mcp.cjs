// Empaqueta el servidor MCP (server/mcp.ts y sus dependencias) en dist-mcp/mcp.cjs, y los lectores de formatos (server/lectores.ts) aparte en
// dist-mcp/formatos.cjs con sus WebAssembly en dist-mcp/wasm/: solo se cargan cuando el agente importa o exporta un archivo.
// La app de escritorio lo ejecuta con su propio Node (ELECTRON_RUN_AS_NODE=1), así que quien instala el .exe no necesita Node ni el repositorio.
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist-mcp');
const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  minify: true,
  define: { 'import.meta.dirname': '__dirname', 'import.meta.url': '__import_meta_url' },
  banner: { js: 'const __import_meta_url = require("node:url").pathToFileURL(__filename).href;' },
  logLevel: 'error',
};
buildSync({ ...common, external: ['./lectores'], legalComments: 'none', entryPoints: [path.join(root, 'server', 'mcp.ts')], outfile: path.join(out, 'mcp.cjs'), define: { ...common.define, __MUEBLECAD_BUNDLE__: 'true' } });
buildSync({ ...common, legalComments: 'external', entryPoints: [path.join(root, 'server', 'lectores.ts')], outfile: path.join(out, 'formatos.cjs') });

const wasm = { libredwg: '@mlightcad/libredwg-web/wasm/libredwg-web.wasm', occt: 'occt-import-js/dist/occt-import-js.wasm', ifc: 'web-ifc/web-ifc-node.wasm' };
fs.mkdirSync(path.join(out, 'wasm'), { recursive: true });
for (const [name, file] of Object.entries(wasm)) fs.copyFileSync(path.join(root, 'node_modules', file), path.join(out, 'wasm', `${name}.wasm`));
console.log('MCP empaquetado en dist-mcp/ (mcp.cjs, formatos.cjs y wasm/)');
