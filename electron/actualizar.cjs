// Une el actualizador (actualizador.cjs) con la ventana: buscar al abrir, preferencia de la persona, y cerrar en orden antes de instalar.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { clavePublica } = require('./firma.cjs');
const { crearActualizador } = require('./actualizador.cjs');

const CADA = 12 * 3600 * 1000;

/** Claves públicas que se aceptan. Lista vacía = función desactivada. Puede haber dos mientras se cambia de clave. */
function leerClaves() {
  try { return require('./claves-actualizacion.json').map(clavePublica); } catch (e) { console.error('Claves de actualización:', e.message); return []; }
}

/** Agentes conectados por programa: corren con el mismo .exe y el instalador los cierra. -1 si no se pudo saber. */
function agentesAbiertos(exe) {
  const orden = `@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:MCAD_EXE -and $_.CommandLine -like '*mcp.cjs*' -and $_.CommandLine -notlike '*--http*' }).Count`;
  return new Promise((r) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', orden], { env: { ...process.env, MCAD_EXE: exe }, windowsHide: true, timeout: 8000 }, (e, out) => r(e || !/^\d+\s*$/.test(out) ? -1 : Number(out))));
}

/**
 * `antesDeInstalar()`: lo que hay que terminar antes de lanzar el instalador (subir lo pendiente). Va antes y no al salir, porque el instalador
 * espera poco más de un segundo y después cierra a la fuerza todo lo que use la carpeta del programa.
 */
function conectarActualizaciones({ app, handle, ventana, carpeta, antesDeInstalar }) {
  const archivo = path.join(carpeta, 'actualizaciones.json');
  let automaticas = true, updater = null;
  try { automaticas = JSON.parse(fs.readFileSync(archivo, 'utf8')).automaticas !== false; } catch { /* primera vez */ }
  const claves = app.isPackaged && process.platform === 'win32' && process.arch === 'x64' ? leerClaves() : [];
  if (claves.length) {
    try {
      const { NsisUpdater } = require('../dist-electron/electron-updater.cjs');
      updater = new NsisUpdater();
      updater.updateConfigPath = path.join(__dirname, 'actualizar.yml');
    } catch (e) { console.error('Actualizaciones no disponibles:', e.message); updater = null; }
  }
  const act = crearActualizador({
    updater, version: app.getVersion(), claves, antesDeInstalar,
    alCambiar: (e) => { const w = ventana(); if (w && !w.isDestroyed()) w.webContents.send('act-cambio', e); },
  });
  handle('act-estado', () => ({ ...act.estado(), automaticas }));
  handle('act-buscar', () => act.buscar());
  handle('act-descargar', () => act.descargar());
  handle('act-agentes', () => agentesAbiertos(process.execPath));
  handle('act-instalar', () => act.instalar());
  handle('act-automaticas', (_e, si) => { automaticas = si === true; fs.mkdirSync(carpeta, { recursive: true }); fs.writeFileSync(archivo, JSON.stringify({ automaticas })); return automaticas; });
  if (act.estado().fase === 'desactivada') return;
  const mirar = () => { if (automaticas && act.estado().fase === 'quieta') void act.buscar({ silencioso: true }); };
  setTimeout(mirar, 15000).unref();
  setInterval(mirar, CADA).unref();
}

module.exports = { conectarActualizaciones };
