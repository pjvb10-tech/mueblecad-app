// Proceso aparte que calcula una imagen realista. Aparte por tres razones: el programa de la GPU tarda en compilarse y detendría la ventana; si el
// controlador falla, no se lleva la aplicación; y puede usar otro motor gráfico (con Direct3D 11 y algunas GPU Intel, la imagen sale en blanco).
// Habla con la aplicación por el canal de Node y se cierra con ella.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('node:path');
const { mismoOrigen } = require('./seguridad.cjs');

const ORIGEN = process.env.MUEBLECAD_FOTO_ORIGEN;
if (!process.send || !/^http:\/\/127\.0\.0\.1:\d+$/.test(ORIGEN || '')) app.exit(1);
else {
  process.on('disconnect', () => app.quit());
  app.on('render-process-gone', () => app.exit(3));
  app.on('child-process-gone', (_e, d) => { if (d.type === 'GPU') app.exit(3); });
  app.on('web-contents-created', (_e, wc) => {
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('will-attach-webview', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    const win = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { preload: path.join(__dirname, 'fotoPreload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
    ipcMain.on('foto-aviso', (e, m) => { if (e.senderFrame && mismoOrigen(e.senderFrame.url, ORIGEN) && process.connected) process.send(m); });
    process.on('message', (m) => { if (!win.isDestroyed()) win.webContents.send(m.tipo === 'trabajo' ? 'foto-trabajo' : 'foto-detener', m.trabajo); });
    win.loadURL(`${ORIGEN}/foto.html`).catch(() => app.exit(4));
  });
}
