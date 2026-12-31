// Lo que la sincronización con la página (server/sincronizar.cjs) necesita de Electron: guardar la conexión cifrada y abrir el navegador.
const { safeStorage, shell } = require('electron');
const path = require('node:path');
const { origenValido } = require('../server/cuentaEnLinea.cjs');

/** Página con la que se sincroniza. Quien publique su propia copia la cambia con MUEBLECAD_SITIO. */
const SITIO = process.env.MUEBLECAD_SITIO || 'https://mueblecad-online.vercel.app';

/** Opciones para la API local, o null si el sistema no puede cifrar: antes que guardar el acceso en claro, no se ofrece. `carpeta`: ajustes de la app. */
function opcionesEnLinea(carpeta) {
  try {
    // en Linux sin llavero, Electron «cifra» con una clave conocida
    if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) return null;
    const sitio = origenValido(SITIO);
    return {
      sitio, archivo: path.join(carpeta, 'cuenta-en-linea.json'),
      cifrar: (t) => safeStorage.encryptString(t), descifrar: (b) => safeStorage.decryptString(b),
      abrir: (url) => { if (new URL(url).origin !== sitio) throw new Error('Dirección no permitida.'); return shell.openExternal(url); },
    };
  } catch (e) { console.error('Sincronización no disponible:', e.message); return null; }
}

/** Al salir espera unos segundos a que suba lo pendiente. Devuelve una función que hace esa espera por adelantado (antes de instalar una actualización). */
function alSalir(app, obtener) {
  let listo = false, cierre = null;
  const subir = () => (cierre ??= Promise.resolve().then(() => obtener()?.cerrar()).finally(() => { listo = true; }));
  app.on('before-quit', (e) => {
    if (listo || !obtener()) return;
    e.preventDefault();
    void subir().catch(() => {}).finally(() => app.quit());
  });
  return subir;
}

module.exports = { alSalir, opcionesEnLinea };
