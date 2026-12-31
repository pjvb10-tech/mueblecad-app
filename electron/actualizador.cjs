// Buscar, descargar e instalar versiones nuevas con electron-updater, que aquí solo transporta y ejecuta: qué versión hay, desde dónde y con qué
// huella lo dice el manifiesto firmado (firma.cjs), nunca latest.yml. Sin Electron, para poder probarlo con un servidor local.
const { comparar, comprobarArchivo, ErrorActualizacion, leerManifiesto } = require('./firma.cjs');

const MANIFIESTO = 'actualizacion.json';
const PUBLICACIONES = 'https://github.com/pjvb10-tech/mueblecad-app/releases';

/**
 * Estados: 'desactivada' (sin clave pública o en un sistema no admitido), 'quieta', 'buscando', 'al-dia', 'disponible', 'descargando', 'lista',
 * 'instalando' y 'error'. `updater`: un NsisUpdater de electron-updater. `alCambiar(estado)` se llama con cada cambio. `antesDeInstalar()`: se espera
 * antes de lanzar el instalador, que cierra el programa a la fuerza.
 */
function crearActualizador({ updater, version, claves, base = PUBLICACIONES, alCambiar = () => {}, antesDeInstalar = async () => {} }) {
  let estado = { fase: claves.length && updater ? 'quieta' : 'desactivada', version }, manifiesto = null, ficha = null, ocupado = false;
  const poner = (e) => { estado = { version, ...e }; alCambiar(estado); return estado; };
  const oferta = () => ({ nueva: manifiesto.version, fecha: manifiesto.fecha, notas: manifiesto.notas, bytes: manifiesto.bytes });
  const explicar = (e) => {
    if (e instanceof ErrorActualizacion) return e.message;
    const t = `${e?.code ?? ''} ${e?.message ?? e}`;
    if (/ERR_CHECKSUM_MISMATCH|sha512/i.test(t)) return 'La descarga llegó dañada o alterada. No se instaló; vuelve a intentarlo.';
    if (/404/.test(t)) return 'No hay información de actualizaciones publicada.';
    if (/ERR_INTERNET|ERR_NAME|ERR_NETWORK|ERR_CONNECTION|ERR_PROXY|ERR_TIMED|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|EPIPE|socket hang up|aborted|net::/i.test(t)) return 'No se pudo conectar. Revisa tu conexión y vuelve a intentarlo.';
    return 'No se pudo actualizar. Vuelve a intentarlo más tarde.';
  };
  const fallo = (e, silencioso) => { console.error('Actualización:', e?.message ?? e); return poner(silencioso ? { fase: 'quieta' } : { fase: 'error', mensaje: explicar(e), ...(manifiesto ? oferta() : {}) }); };

  if (updater) {
    updater.autoDownload = updater.autoInstallOnAppQuit = false; // nada sin que la persona lo acepte
    updater.allowDowngrade = updater.allowPrerelease = false;
    updater.disableDifferentialDownload = updater.disableWebInstaller = true;
    updater.logger = { info() {}, debug() {}, warn: (m) => console.warn('Actualización:', m), error: (m) => console.error('Actualización:', String(m).slice(0, 500)) };
    updater.on('error', () => {}); // ya llega por la promesa; sin esto, Node lo trata como excepción sin atender
    updater.on('download-progress', (p) => { if (estado.fase === 'descargando') poner({ ...estado, avance: Math.min(1, p.percent / 100) }); });
    updater.setFeedURL({
      provider: 'custom',
      updateProvider: class {
        constructor(_o, _u, opciones) { this.ejecutor = opciones.executor; this.isUseMultipleRangeRequest = false; this.fileExtraDownloadHeaders = null; }
        setRequestHeaders() {}
        async getLatestVersion() {
          const u = new URL(`${base}/latest/download/${MANIFIESTO}`);
          const texto = await this.ejecutor.request({ protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: u.pathname, headers: { accept: 'application/json', 'cache-control': 'no-cache' }, timeout: 20000 });
          const m = manifiesto = leerManifiesto(texto, claves);
          return { version: m.version, files: [{ url: m.archivo, sha512: m.sha512, size: m.bytes }], path: m.archivo, sha512: m.sha512, releaseDate: m.fecha };
        }
        // la dirección lleva la versión firmada: si entretanto se publica otra, no se mezclan
        resolveFiles(info) { return [{ url: new URL(`${base}/download/v${info.version}/${info.files[0].url}`), info: info.files[0] }]; }
      },
    });
  }

  /** Una cosa a la vez; en 'desactivada' no se hace nada. */
  const solo = async (f) => {
    if (estado.fase === 'desactivada' || ocupado) return estado;
    ocupado = true;
    try { return await f(); } finally { ocupado = false; }
  };

  return {
    estado: () => estado,
    /** `silencioso`: la búsqueda automática al abrir no molesta si no hay internet o no hay novedades. */
    buscar: ({ silencioso = false } = {}) => solo(async () => {
      if (estado.fase === 'lista') return estado;
      manifiesto = ficha = null;
      if (!silencioso) poner({ fase: 'buscando' });
      try {
        await updater.checkForUpdates();
        if (!manifiesto) throw new Error('sin manifiesto');
        return poner(comparar(manifiesto.version, version) > 0 ? { fase: 'disponible', ...oferta() } : { fase: silencioso ? 'quieta' : 'al-dia' });
      } catch (e) { manifiesto = null; return fallo(e, silencioso); }
    }),
    descargar: () => solo(async () => {
      if (!manifiesto || comparar(manifiesto.version, version) <= 0) return estado;
      const m = manifiesto;
      poner({ fase: 'descargando', avance: 0, ...oferta() });
      try {
        const [archivo] = await updater.downloadUpdate();
        await comprobarArchivo(archivo, m);
        ficha = { archivo, m };
        return poner({ fase: 'lista', ...oferta() });
      } catch (e) { return fallo(e); }
    }),
    /** Termina lo pendiente y comprueba otra vez el archivo justo antes de ejecutarlo: pudo cambiar en el disco desde la descarga. */
    instalar: () => solo(async () => {
      if (!ficha) return estado;
      try {
        if (comparar(ficha.m.version, version) <= 0) throw new ErrorActualizacion('version', 'Esa versión no es más nueva que la instalada.');
        if (updater.installerPath !== ficha.archivo) throw new ErrorActualizacion('archivo', 'El instalador descargado cambió. Vuelve a descargarlo.');
        await comprobarArchivo(ficha.archivo, ficha.m);
        poner({ fase: 'instalando', ...oferta() });
        await Promise.race([Promise.resolve().then(antesDeInstalar).catch((e) => console.error('Antes de instalar:', e?.message)), new Promise((r) => setTimeout(r, 8000).unref?.())]);
        await comprobarArchivo(ficha.archivo, ficha.m);
        updater.quitAndInstall(true, true); // en silencio y volviendo a abrir el programa
        return estado;
      } catch (e) { ficha = null; return fallo(e); }
    }),
  };
}

module.exports = { crearActualizador, MANIFIESTO, PUBLICACIONES };
