// Lado de la aplicación: lanza el proceso que calcula (foto.cjs), le pasa la escena y reenvía sus avisos a la ventana. De a una imagen.
const { spawn } = require('node:child_process');
const path = require('node:path');

/** Motores gráficos que se prueban en orden. En Windows, OpenGL primero: ver foto.cjs. */
const MOTORES = process.platform === 'win32' ? ['gl', 'd3d11'] : [null];

function conectarFotos({ app, handle, ventana, origen }) {
  let hijo = null, trabajo = null, motor = 0, detenido = false;
  const avisar = (m) => { const w = ventana(); if (w && !w.isDestroyed()) w.webContents.send('foto-aviso', m); };
  const cerrar = () => { const h = hijo; hijo = null; if (h) { h.removeAllListeners(); h.kill(); } };
  const fallar = (m) => {
    cerrar();
    if (!trabajo) return;
    if (m.reintentar && !detenido && motor + 1 < MOTORES.length) { motor++; return lanzar(); }
    trabajo = null;
    if (m.reintentar) motor = 0;
    avisar({ ...m, tipo: 'error' });
  };
  function lanzar() {
    const env = { ...process.env, MUEBLECAD_FOTO_ORIGEN: origen() }, angle = MOTORES[motor];
    delete env.ELECTRON_RUN_AS_NODE;
    // perfil propio y estable: no choca con el de la aplicación y conserva el programa ya compilado para la próxima imagen
    const args = [...(app.isPackaged ? [] : [app.getAppPath()]), '--mueblecad-foto', `--user-data-dir=${path.join(app.getPath('userData'), 'foto')}`, ...(angle ? [`--use-angle=${angle}`] : [])];
    const h = hijo = spawn(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', windowsHide: true });
    h.on('error', () => { if (h === hijo) fallar({ mensaje: 'No se pudo iniciar el cálculo de la imagen.', reintentar: false, cancelada: false }); });
    h.on('exit', (codigo) => {
      if (h !== hijo) return;
      if (!detenido) console.error('Imagen realista: el proceso terminó con código', codigo);
      fallar({ mensaje: 'La tarjeta gráfica dejó de responder. Prueba con un tamaño menor o actualiza su controlador.', reintentar: true, cancelada: detenido });
    });
    h.on('message', (m) => {
      if (h !== hijo) return;
      if (m.tipo === 'lista') return void h.send({ tipo: 'trabajo', trabajo });
      if (m.tipo === 'error') return fallar(m);
      if (m.tipo === 'fin') { trabajo = hijo = null; h.disconnect(); } // se cierra solo y conserva lo compilado
      avisar(m);
    });
  }
  handle('foto-calcular', (_e, t) => {
    if (trabajo) throw new Error('Ya se está calculando una imagen.');
    if (!t || !t.doc || !(t.width > 0 && t.width <= 8192 && t.height > 0 && t.height <= 8192)) throw new Error('Datos no válidos.');
    trabajo = t; detenido = false;
    lanzar();
  });
  /** `descartar`: no interesa lo calculado. Sin él, se entrega lo que haya. */
  handle('foto-detener', (_e, descartar) => {
    if (!trabajo) return;
    detenido = true;
    if (descartar || !hijo?.connected) return fallar({ mensaje: '', reintentar: false, cancelada: true });
    hijo.send({ tipo: 'detener' });
  });
  app.on('will-quit', () => { trabajo = null; cerrar(); });
}

module.exports = { conectarFotos };
