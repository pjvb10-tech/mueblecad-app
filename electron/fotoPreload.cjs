const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('muebleFoto', {
  avisar: (m) => ipcRenderer.send('foto-aviso', m),
  alTrabajo: (cb) => ipcRenderer.on('foto-trabajo', (_e, j) => cb(j)),
  alDetener: (cb) => ipcRenderer.on('foto-detener', () => cb()),
});
