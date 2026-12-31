// Ventana de escritorio de MuebleCAD: sirve la web compilada (dist/) y la API local en un puerto interno.
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const createApi = require('../server/api.cjs');
const { CSP, enlaceAyuda, mismoOrigen, permisoAceptado } = require('./seguridad.cjs');
const { alSalir, opcionesEnLinea } = require('./enLinea.cjs');
const { conectarActualizaciones } = require('./actualizar.cjs');
const { conectarFotos } = require('./fotos.cjs');

const DIST = path.join(__dirname, '..', 'dist');
// Carpeta visible para el usuario; el agente (MCP) puede apuntar aquí con MUEBLECAD_DATA.
const DATA_DIR = process.env.MUEBLECAD_DATA || path.join(app.getPath('documents'), 'MuebleCAD');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm', '.mjs': 'text/javascript' };

/**
 * Cómo se lanza el MCP de esta instalación. Empaquetada: el propio .exe como Node (ELECTRON_RUN_AS_NODE=1) con dist-mcp/mcp.cjs,
 * que se copia a <datos>/mcp/ para tener una ruta estable.
 * Sin empaquetar (npm run app): node + tsx desde el repositorio.
 */
function mcpLaunch() {
  if (!app.isPackaged) {
    const root = path.join(__dirname, '..');
    return { command: 'node', args: [path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(root, 'server', 'mcp.ts')], env: { MUEBLECAD_DATA: DATA_DIR } };
  }
  const script = path.join(DATA_DIR, 'mcp', 'mcp.cjs');
  try {
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'dist-mcp', 'mcp.cjs'), script);
  } catch (e) { console.error('No se pudo copiar el MCP:', e); }
  return { command: process.execPath, args: [script], env: { MUEBLECAD_DATA: DATA_DIR, ELECTRON_RUN_AS_NODE: '1' } };
}

/** El mismo servidor MCP, en modo HTTP (solo 127.0.0.1): lo enciende el usuario en «Conectar agente». */
function mcpHttpLaunch() {
  const l = mcpLaunch();
  if (app.isPackaged) return { ...l, args: [...l.args, '--http'] };
  const root = path.join(__dirname, '..');
  // sin el lanzador de tsx: hace falta el canal directo con el proceso para apagarlo limpio
  return { ...l, args: ['--import', pathToFileURL(path.join(root, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href, path.join(root, 'server', 'mcp.ts'), '--http'] };
}

let mcpHttp = null;
let enLinea = null;

function startServer() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  // los tokens no van en Documentos (que suele sincronizarse con la nube), salvo que se haya pedido otra carpeta de datos
  const configDir = process.env.MUEBLECAD_DATA ? DATA_DIR : app.getPath('userData');
  const api = createApi(DATA_DIR, {
    mcpLaunch, mcpHttpLaunch, configDir, enLinea: opcionesEnLinea(configDir),
    seedFile: path.join(__dirname, '..', 'docs', 'ejemplos', 'porton.json'),
  });
  mcpHttp = api.mcpHttp;
  enLinea = api.enLinea;
  const server = http.createServer(async (req, res) => {
    if (await api(req, res)) return;
    const url = (req.url || '/').split('?')[0];
    const file = path.normalize(path.join(DIST, url === '/' ? 'index.html' : url));
    if (!file.startsWith(DIST + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.statusCode = 404;
      return res.end('no encontrado');
    }
    res.setHeader('content-type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.setHeader('x-content-type-options', 'nosniff');
    if (path.extname(file) === '.html') res.setHeader('content-security-policy', CSP);
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

/** PDF de la página actual con los estilos de impresión (sin menús ni paneles laterales). */
async function pageToPdf(win) {
  return win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
}

/** Origen de la propia app (http://127.0.0.1:puerto); se conoce al arrancar el servidor. */
let appOrigin = null;

/** Como ipcMain.handle, pero solo atiende al documento principal de la app: nada que llegue a cargarse en otro marco u origen puede leer o escribir archivos. */
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    const f = event.senderFrame;
    if (!f || f.parent || !mismoOrigen(f.url, appOrigin)) throw new Error('Petición no permitida.');
    return fn(event, ...args);
  });
}

handle('save-pdf', async (event, name) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const safe = String(name || 'MuebleCAD.pdf').replace(/[\\/:*?"<>|]/g, '_');
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), safe),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (canceled || !filePath) return null;
  fs.writeFileSync(filePath, await pageToPdf(win));
  return filePath;
});

// --- archivos .mcad (formato nativo): abrir con doble clic, «Abrir…», «Guardar» y «Guardar como…» ---

const MCAD_MAX = 200 * 1024 * 1024;
/** Rutas que el usuario eligió en un diálogo o abrió con doble clic: solo en ellas puede escribir «Guardar» sin preguntar. */
const allowedPaths = new Set();
/** Archivo recibido antes de que la ventana pueda recibirlo (arranque con doble clic). */
let pendingOpen = null;
let mainWin = null;
let winReady = false;

const isMcadArg = (a) => typeof a === 'string' && !a.startsWith('-') && /\.mcad$/i.test(a);
const mcadFromArgv = (argv) => argv.slice(app.isPackaged ? 1 : 2).find((a) => isMcadArg(a) && fs.existsSync(a)) || null;

function readMcadFile(file) {
  const full = path.resolve(file);
  const st = fs.statSync(full);
  if (!st.isFile() || st.size > MCAD_MAX) throw new Error('El archivo no es válido o es demasiado grande.');
  allowedPaths.add(full);
  return { path: full, text: fs.readFileSync(full, 'utf8') };
}

const readOrError = (file) => { try { return readMcadFile(file); } catch (e) { return { path: file, error: String(e.message || e) }; } };

/** Entrega el archivo a la ventana (o lo deja pendiente si aún no cargó). */
function openMcad(file) {
  const payload = readOrError(file);
  if (mainWin && winReady) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.focus();
    mainWin.webContents.send('open-mcad', payload);
  } else pendingOpen = payload;
}

handle('mcad-take-pending', () => { const p = pendingOpen; pendingOpen = null; winReady = true; return p; });

handle('mcad-open', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    defaultPath: app.getPath('documents'), properties: ['openFile'],
    filters: [{ name: 'Proyecto MuebleCAD', extensions: ['mcad', 'json'] }],
  });
  if (canceled || !filePaths[0]) return null;
  return readOrError(filePaths[0]);
});

/** Guarda el texto .mcad: en `file` si el usuario ya eligió esa ruta (y no se pide el diálogo); si no, abre el diálogo de guardar. */
handle('mcad-save', async (event, file, name, text, forceDialog) => {
  if (typeof text !== 'string' || text.length > MCAD_MAX) throw new Error('Contenido no válido.');
  let target = typeof file === 'string' && !forceDialog && allowedPaths.has(path.resolve(file)) ? path.resolve(file) : null;
  if (!target) {
    const win = BrowserWindow.fromWebContents(event.sender);
    const safe = String(name || 'proyecto.mcad').replace(/[\\/:*?"<>|]/g, '_');
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: typeof file === 'string' && file ? file : path.join(app.getPath('documents'), safe),
      filters: [{ name: 'Proyecto MuebleCAD', extensions: ['mcad'] }],
    });
    if (canceled || !filePath) return null;
    target = /\.mcad$/i.test(filePath) ? filePath : filePath + '.mcad';
    allowedPaths.add(path.resolve(target));
  }
  fs.writeFileSync(target, text);
  return target;
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', (_e, argv) => {
    const f = mcadFromArgv(argv);
    if (f) openMcad(f);
    else if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); }
  });
  // Mac: doble clic en un .mcad (puede llegar antes de que la app esté lista).
  app.on('open-file', (e, file) => { e.preventDefault(); if (isMcadArg(file)) openMcad(file); });
  const first = mcadFromArgv(process.argv);
  if (first) pendingOpen = readOrError(first);
}

/** En Mac hace falta un menú mínimo: sin él no funcionan Cmd+C, Cmd+V, Cmd+Z ni Cmd+Q. En Windows no se muestra menú. */
function setupMenu() {
  if (process.platform !== 'darwin') return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { label: 'Edición', submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'Ver', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]));
}

// La ventana solo muestra la app: ni navega a otro sitio, ni abre ventanas, ni incrusta <webview>.
app.on('web-contents-created', (_e, wc) => {
  const stay = (e) => { if (!mismoOrigen(e.url, appOrigin)) e.preventDefault(); };
  wc.on('will-navigate', stay);
  wc.on('will-redirect', stay);
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    if (enlaceAyuda(url)) void shell.openExternal(url); // en el navegador del usuario, no dentro de la app
    return { action: 'deny' };
  });
});

if (gotLock) app.whenReady().then(async () => {
  const port = await startServer();
  appOrigin = `http://127.0.0.1:${port}`;
  // Cámara, micrófono, ubicación, notificaciones, USB…: nada de eso se usa. Solo se permite copiar al portapapeles.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, d) => cb(permisoAceptado(permission, d.requestingUrl, appOrigin)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => permisoAceptado(permission, origin, appOrigin));
  session.defaultSession.setDevicePermissionHandler(() => false);
  setupMenu();
  const win = mainWin = new BrowserWindow({
    width: 1500, height: 900, title: 'MuebleCAD', backgroundColor: '#f3f5f8', autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  win.loadURL(`${appOrigin}/`);
});

const subirPendiente = alSalir(app, () => enLinea);
const ventana = () => mainWin;
conectarFotos({ app, handle, ventana, origen: () => appOrigin });
if (gotLock) conectarActualizaciones({ app, handle, ventana, carpeta: app.getPath('userData'), antesDeInstalar: subirPendiente });
app.on('will-quit', () => { if (mcpHttp) mcpHttp.dispose(); });
app.on('window-all-closed', () => app.quit());
