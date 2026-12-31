const { contextBridge, ipcRenderer } = require('electron');

// Puente mínimo: la web puede pedir guardar la pestaña actual como PDF.
contextBridge.exposeInMainWorld('muebleApp', {
  savePdf: (name) => ipcRenderer.invoke('save-pdf', name),
  // Archivos .mcad: abrir (diálogo), guardar (en la ruta conocida o con diálogo), archivo pendiente del doble clic y aviso de apertura posterior.
  openMcad: () => ipcRenderer.invoke('mcad-open'),
  saveMcad: (file, name, text, forceDialog) => ipcRenderer.invoke('mcad-save', file, name, text, !!forceDialog),
  takePendingMcad: () => ipcRenderer.invoke('mcad-take-pending'),
  onOpenMcad: (cb) => ipcRenderer.on('open-mcad', (_e, payload) => cb(payload)),
  // Imagen realista: se calcula en un proceso aparte (fotos.cjs).
  foto: {
    calcular: (trabajo) => ipcRenderer.invoke('foto-calcular', trabajo),
    detener: (descartar) => ipcRenderer.invoke('foto-detener', !!descartar),
    alAvisar: (cb) => ipcRenderer.on('foto-aviso', (_e, m) => cb(m)),
  },
  // Actualizaciones del programa (actualizar.cjs): nada se descarga ni se instala sin que la persona lo pida.
  actualizaciones: {
    estado: () => ipcRenderer.invoke('act-estado'),
    buscar: () => ipcRenderer.invoke('act-buscar'),
    descargar: () => ipcRenderer.invoke('act-descargar'),
    agentes: () => ipcRenderer.invoke('act-agentes'),
    instalar: () => ipcRenderer.invoke('act-instalar'),
    automaticas: (si) => ipcRenderer.invoke('act-automaticas', !!si),
    alCambiar: (cb) => ipcRenderer.on('act-cambio', (_e, s) => cb(s)),
  },
});
