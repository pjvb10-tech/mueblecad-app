// Conexión del programa de escritorio con la cuenta en línea: OAuth con PKCE en el navegador del sistema y vuelta a 127.0.0.1.
// En disco solo queda el token de renovación, cifrado por el sistema; el de acceso (una hora) vive en memoria. Nada de esto llega a la ventana,
// a los proyectos, a los registros ni al servidor MCP.
const fs = require('node:fs');
const http = require('node:http');
const { createHash, randomBytes } = require('node:crypto');
const { escribirSeguro } = require('./candado.cjs');

const PERMISO = 'proyectos:sincronizar offline_access', VUELTA = '/mueblecad-vuelta';
const ESPERA_AUTORIZAR = 10 * 60_000;
const NOMBRE = { win32: 'MuebleCAD para Windows', darwin: 'MuebleCAD para Mac' }[process.platform] ?? 'MuebleCAD de escritorio';

/** Falla de red o del servicio: se reintenta. `espera`: segundos que pidió el servidor. */
class ErrorRed extends Error { constructor(espera = 0) { super('Sin conexión con la página.'); this.espera = espera; } }
/** La autorización ya no vale: hay que volver a conectar. */
class Desconectado extends Error { constructor() { super('Este PC ya no está conectado a la cuenta. Vuelve a conectarlo.'); } }
/** Respuesta con un motivo que la persona puede entender. */
class ErrorPagina extends Error { constructor(estado, datos) { super(datos?.error || `La página respondió ${estado}.`); this.estado = estado; this.datos = datos ?? {}; } }

/** Solo https, o este mismo equipo para probar. Devuelve el origen, sin ruta. */
function origenValido(sitio) {
  const u = new URL(sitio);
  if (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) return u.origin;
  throw new Error('La dirección de la página debe ser https.');
}
const secreto = () => randomBytes(32).toString('base64url');

const pagina = (titulo, texto) => `<!doctype html><html lang="es"><meta charset="utf-8"><title>MuebleCAD</title><body style="font:16px system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem"><h1 style="font-size:1.4rem">${titulo}</h1><p>${texto}</p>`;

/**
 * `archivo`: dónde guardar la conexión · `cifrar(texto)→Buffer` y `descifrar(Buffer)→texto`: del sistema · `abrir(url)`: navegador del sistema ·
 * `onCambio()`: avisa que cambió el estado de la conexión.
 */
module.exports = function crearCuenta({ archivo, sitio, cifrar, descifrar, abrir, onCambio = () => {}, buscar = fetch }) {
  const origen = origenValido(sitio), recurso = `${origen}/api/sincronizar`;
  let datos = null; // { cliente, refresco, cuenta }
  let acceso = null, renovando = null, conectando = null, revocada = false;

  try {
    const g = JSON.parse(fs.readFileSync(archivo, 'utf8'));
    if (g.sitio === origen) datos = JSON.parse(descifrar(Buffer.from(g.datos, 'base64')));
  } catch { /* sin conexión guardada, o de otro usuario de Windows: se conecta de nuevo */ }

  const guardar = () => escribirSeguro(archivo, JSON.stringify({ version: 1, sitio: origen, datos: cifrar(JSON.stringify(datos)).toString('base64') }));
  const olvidar = () => { datos = acceso = null; try { fs.unlinkSync(archivo); } catch { /* no estaba */ } };

  async function ir(ruta, o = {}, ms = 30_000) {
    let r;
    try { r = await buscar(origen + ruta, { ...o, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(ms), ...(o.signal ? [o.signal] : [])]) }); } catch { throw new ErrorRed(); }
    if (r.status >= 500 && r.status !== 507 || r.status === 429) { await r.body?.cancel().catch(() => {}); throw new ErrorRed(Number(r.headers.get('retry-after')) || (r.status === 429 ? 60 : 0)); }
    return r;
  }
  const leer = async (r) => { try { return await r.json(); } catch { throw new ErrorRed(); } };
  const formulario = (d) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(d).toString() });

  /** Token de acceso vigente; las peticiones simultáneas comparten una sola renovación (el de renovación cambia en cada uso). */
  function token(usado) {
    if (!datos) throw new Desconectado();
    if (acceso && acceso !== usado) return acceso;
    return (renovando ??= (async () => {
      const r = await ir('/oauth/token', formulario({ grant_type: 'refresh_token', refresh_token: datos.refresco, client_id: datos.cliente, resource: recurso }));
      const j = await leer(r);
      if (!r.ok) {
        if (j.error === 'invalid_grant' || j.error === 'invalid_client') { revocada = true; olvidar(); onCambio(); throw new Desconectado(); }
        throw new ErrorRed();
      }
      if (!datos) throw new Desconectado(); // se desconectó mientras tanto
      datos.refresco = j.refresh_token;
      guardar();
      return (acceso = j.access_token);
    })().finally(() => { renovando = null; }));
  }

  /** Petición autenticada a /api/sincronizar. Devuelve la respuesta si salió bien o es 304; si no, lanza uno de los errores de arriba. */
  async function pedir(metodo, ruta, { cuerpo, cabeceras, ms } = {}) {
    let t = await token();
    for (let intento = 0; ; intento++) {
      const r = await ir(`/api/sincronizar${ruta}`, { method: metodo, headers: { ...cabeceras, authorization: `Bearer ${t}` }, body: cuerpo }, ms);
      if (r.status === 401) {
        await r.body?.cancel().catch(() => {});
        if (intento) { revocada = true; olvidar(); onCambio(); throw new Desconectado(); }
        t = await token(t);
        continue;
      }
      if (r.ok || r.status === 304) return r;
      throw new ErrorPagina(r.status, await r.json().catch(() => null));
    }
  }

  async function registrar() {
    const r = await ir('/oauth/registro', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: NOMBRE, redirect_uris: [`http://127.0.0.1${VUELTA}`], token_endpoint_auth_method: 'none' }) });
    const j = await leer(r);
    if (!r.ok || typeof j.client_id !== 'string') throw new Error('La página no aceptó la conexión. Inténtalo más tarde.');
    return j.client_id;
  }

  /** Espera una sola vuelta válida del navegador en un puerto libre de este equipo. */
  function esperarVuelta(estado, senal) {
    let direccion;
    const s = http.createServer();
    const codigo = new Promise((ok, mal) => {
      const fin = (f, v) => { senal.removeEventListener('abort', cancelar); f(v); setTimeout(() => { s.close(); s.closeAllConnections(); }, 500).unref(); };
      const cancelar = () => fin(mal, new Error('Se canceló la conexión.'));
      senal.addEventListener('abort', cancelar);
      s.on('request', (req, res) => {
        const responder = (codigoHttp, titulo, texto) => { res.writeHead(codigoHttp, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", connection: 'close' }); res.end(pagina(titulo, texto)); };
        let u = null;
        try { u = new URL(req.url, direccion); } catch { /* abajo */ }
        const p = u?.searchParams;
        // cualquier programa o página puede llamar a este puerto: sin el estado secreto se ignora y se sigue esperando
        if (req.method !== 'GET' || req.headers.host !== new URL(direccion).host || u?.pathname !== VUELTA || p.get('state') !== estado || p.get('iss') !== origen) return responder(400, 'Esto no corresponde a una conexión', 'Vuelve a MuebleCAD y pulsa «Conectar» otra vez.');
        if (!p.get('code')) { responder(200, 'No se conectó', 'Puedes cerrar esta pestaña y volver a MuebleCAD.'); return fin(mal, new Error('No se autorizó la conexión.')); }
        responder(200, 'Listo: MuebleCAD quedó conectado', 'Puedes cerrar esta pestaña y volver al programa.');
        fin(ok, p.get('code'));
      });
    });
    codigo.catch(() => {});
    return new Promise((ok, mal) => { s.once('error', mal); s.listen(0, '127.0.0.1', () => { direccion = `http://127.0.0.1:${s.address().port}${VUELTA}`; ok({ direccion, codigo }); }); });
  }

  async function flujo(senal) {
    const cliente = await registrar(), verificador = secreto(), estado = secreto();
    const { direccion, codigo } = await esperarVuelta(estado, senal);
    await abrir(`${origen}/autorizar?${new URLSearchParams({
      response_type: 'code', client_id: cliente, redirect_uri: direccion, state: estado, scope: PERMISO, resource: recurso,
      code_challenge: createHash('sha256').update(verificador).digest('base64url'), code_challenge_method: 'S256',
    })}`);
    const r = await ir('/oauth/token', formulario({ grant_type: 'authorization_code', code: await codigo, client_id: cliente, redirect_uri: direccion, code_verifier: verificador, resource: recurso }));
    const j = await leer(r);
    if (!r.ok || !j.refresh_token || !String(j.scope).split(' ').includes('proyectos:sincronizar')) throw new Error('No se pudo terminar la conexión. Inténtalo de nuevo.');
    datos = { cliente, refresco: j.refresh_token, cuenta: null };
    acceso = j.access_token;
    revocada = false;
    guardar();
  }

  return {
    ErrorPagina, ErrorRed, Desconectado, origen, pedir,
    get conectada() { return !!datos; },
    get conectando() { return !!conectando; },
    /** Se cortó desde el panel, venció o se usó en otra parte. */
    get revocada() { return revocada; },
    get cuenta() { return datos?.cuenta ?? null; },
    /** Recuerda de quién es la cuenta (para mostrarla sin conexión). */
    anotarCuenta(c) { if (datos && JSON.stringify(datos.cuenta) !== JSON.stringify(c)) { datos.cuenta = c; guardar(); } },
    async conectar() {
      if (datos || conectando) return;
      const c = conectando = new AbortController(), plazo = setTimeout(() => c.abort(), ESPERA_AUTORIZAR);
      onCambio();
      try { await flujo(c.signal); } finally { clearTimeout(plazo); conectando = null; onCambio(); }
    },
    cancelar() { conectando?.abort(); },
    /** Corta el acceso en la página (si hay red) y olvida la conexión en este PC. No toca ningún proyecto. */
    async desconectar() {
      const d = datos;
      olvidar(); revocada = false; onCambio();
      if (d) try { await ir('/oauth/revocar', formulario({ token: d.refresco, client_id: d.cliente }), 8000); return true; } catch { return false; }
      return true;
    },
  };
};
module.exports.origenValido = origenValido;
