import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

// Con el electron-updater de verdad y un servidor local que hace de GitHub; lo único simulado es la aplicación y la ejecución del instalador.
const req = createRequire(import.meta.url);
const firma = req('../electron/firma.cjs');
const { crearActualizador } = req('../electron/actualizador.cjs');
const { NsisUpdater } = req('electron-updater/out/NsisUpdater');
const { NodeHttpExecutor } = req('builder-util/out/nodeHttpExecutor');
const { ElectronHttpExecutor } = req('electron-updater/out/electronHttpExecutor');
const root = path.resolve(import.meta.dirname, '..');

const par = () => { const k = crypto.generateKeyPairSync('ed25519'); return { privada: k.privateKey, publica: Buffer.from(k.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64') }; };
const buena = par(), otra = par();
const INSTALADOR = crypto.randomBytes(300_000), sha = (b: Buffer) => crypto.createHash('sha512').update(b).digest('base64');
const contenido = (mas = {}) => ({ esquema: 1, producto: 'MuebleCAD', plataforma: 'win32', arquitectura: 'x64', version: '0.3.0', archivo: 'MuebleCAD-Setup.exe', bytes: INSTALADOR.length, sha512: sha(INSTALADOR), fecha: '2026-12-31', notas: 'Novedades', ...mas });

interface Sitio { manifiesto?: string; archivo?: Buffer; cortar?: boolean }
async function montar(t: { after(f: () => unknown): void }, sitio: Sitio, mas: Record<string, unknown> = {}) {
  const pedidos: string[] = [], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-act-'));
  const srv = http.createServer((rq, rs) => {
    pedidos.push(rq.url!);
    if (rq.url === '/latest/download/actualizacion.json' && sitio.manifiesto) return void rs.end(sitio.manifiesto);
    if (/^\/download\/v[\d.]+\/MuebleCAD-Setup\.exe$/.test(rq.url!) && sitio.archivo) {
      rs.setHeader('content-length', sitio.archivo.length);
      if (sitio.cortar) { rs.write(sitio.archivo.subarray(0, 50_000)); return void setTimeout(() => rs.destroy(), 50); }
      return void rs.end(sitio.archivo);
    }
    rs.statusCode = 404; rs.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  t.after(() => { srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const updater = new NsisUpdater(null, { version: '0.2.1', name: 'mueblecad', isPackaged: true, appUpdateConfigPath: '', userDataPath: dir, baseCachePath: dir, whenReady: async () => {}, quit() {}, relaunch() {}, onQuit() {} });
  updater.httpExecutor = Object.assign(new NodeHttpExecutor(), { download: ElectronHttpExecutor.prototype.download }); // el descargador de Electron, con la red de Node
  updater.updateConfigPath = path.join(root, 'electron', 'actualizar.yml');
  const instalados: unknown[][] = [];
  updater.quitAndInstall = (...a: unknown[]) => { instalados.push(a); };
  const fases: string[] = [];
  const act = crearActualizador({ updater, version: '0.2.1', claves: [firma.clavePublica(buena.publica)], base, alCambiar: (e: { fase: string }) => fases.push(e.fase), ...mas });
  return { act, updater, pedidos, instalados, fases, srv, dir };
}
const callar = (t: { mock: { method(o: object, m: string, f: () => void): unknown } }) => { t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {}); };

test('actualizar: avisa, y solo descarga e instala cuando se pide', async (t) => {
  const s = await montar(t, { manifiesto: firma.firmar(contenido(), buena.privada), archivo: INSTALADOR });
  let e = await s.act.buscar();
  assert.deepEqual([e.fase, e.nueva, e.notas, e.bytes], ['disponible', '0.3.0', 'Novedades', INSTALADOR.length]);
  assert.deepEqual(s.pedidos, ['/latest/download/actualizacion.json']); // nada se descarga solo
  assert.equal((await s.act.instalar()).fase, 'disponible'); // sin descargar no instala
  e = await s.act.descargar();
  assert.equal(e.fase, 'lista');
  assert.equal(s.pedidos.at(-1), '/download/v0.3.0/MuebleCAD-Setup.exe'); // la dirección lleva la versión firmada
  assert.deepEqual(s.instalados, []);
  assert.equal((await s.act.buscar()).fase, 'lista'); // buscar otra vez no la pierde
  await s.act.instalar();
  assert.deepEqual(s.instalados, [[true, true]]);
  assert.equal(s.updater.autoInstallOnAppQuit, false);
});

test('actualizar: con una firma falsa, de otra clave o sin firma no se descarga nada', async (t) => {
  callar(t);
  const bueno = JSON.parse(firma.firmar(contenido(), buena.privada)), cambiado = Buffer.from(JSON.stringify(contenido({ sha512: sha(Buffer.from('malo')) }))).toString('base64');
  const datos = Buffer.from(JSON.stringify(contenido()));
  const malos = [
    firma.firmar(contenido(), otra.privada),
    JSON.stringify({ ...bueno, contenido: cambiado }),
    JSON.stringify({ contenido: bueno.contenido }),
    JSON.stringify({ contenido: datos.toString('base64'), firma: crypto.sign(null, datos, buena.privada).toString('base64') }), // la clave correcta, pero firmado para otra cosa
    JSON.stringify(contenido()), '<html>', '',
  ];
  for (const manifiesto of malos) {
    const s = await montar(t, { manifiesto, archivo: INSTALADOR });
    assert.equal((await s.act.buscar()).fase, 'error', manifiesto.slice(0, 40));
    await s.act.descargar(); await s.act.instalar();
    assert.deepEqual(s.instalados, []);
    assert.ok(!s.pedidos.some((p) => p.includes('.exe')));
  }
});

test('actualizar: un instalador distinto del firmado se rechaza al descargar y también si cambia después en el disco', async (t) => {
  callar(t);
  const alterado = Buffer.from(INSTALADOR); alterado[1234] ^= 1;
  const a = await montar(t, { manifiesto: firma.firmar(contenido(), buena.privada), archivo: alterado });
  await a.act.buscar();
  const e = await a.act.descargar();
  assert.equal(e.fase, 'error'); assert.match(e.mensaje, /alterada/);
  await a.act.instalar();
  assert.deepEqual(a.instalados, []);

  const b = await montar(t, { manifiesto: firma.firmar(contenido(), buena.privada), archivo: INSTALADOR });
  await b.act.buscar(); await b.act.descargar();
  fs.writeFileSync(b.updater.installerPath, alterado);
  assert.match((await b.act.instalar()).mensaje, /no coincide/);
  assert.deepEqual(b.instalados, []);

  // cambia mientras se termina lo pendiente, justo antes de ejecutarlo
  const c = await montar(t, { manifiesto: firma.firmar(contenido(), buena.privada), archivo: INSTALADOR }, { antesDeInstalar: async () => { fs.writeFileSync(c.updater.installerPath, alterado); } });
  await c.act.buscar(); await c.act.descargar();
  assert.equal((await c.act.instalar()).fase, 'error');
  assert.deepEqual(c.instalados, []);
});

test('actualizar: nunca ofrece la misma versión ni una anterior, aunque estén bien firmadas', async (t) => {
  callar(t);
  for (const version of ['0.2.1', '0.2.0', '0.1.9']) {
    const s = await montar(t, { manifiesto: firma.firmar(contenido({ version }), buena.privada), archivo: INSTALADOR });
    assert.equal((await s.act.buscar()).fase, 'al-dia', version);
    await s.act.descargar(); await s.act.instalar();
    assert.deepEqual([s.instalados.length, s.pedidos.length], [0, 1]);
  }
  for (const mal of [{ version: '0.3.0-beta' }, { version: 'x' }, { producto: 'Otro' }, { arquitectura: 'arm64' }, { plataforma: 'darwin' }, { archivo: '../otro.exe' }, { bytes: 0 }, { sha512: 'abc' }, { esquema: 2 }]) {
    const s = await montar(t, { manifiesto: firma.firmar(contenido(mal), buena.privada) });
    assert.equal((await s.act.buscar()).fase, 'error', JSON.stringify(mal));
  }
  assert.ok(firma.comparar('0.10.0', '0.9.9') > 0);
});

test('actualizar: descarga cortada, sin internet y sin publicación', async (t) => {
  callar(t);
  const sitio: Sitio = { manifiesto: firma.firmar(contenido(), buena.privada), archivo: INSTALADOR, cortar: true }, s = await montar(t, sitio);
  await s.act.buscar();
  const e = await s.act.descargar();
  assert.equal(e.fase, 'error'); assert.equal(e.nueva, '0.3.0');
  await s.act.instalar();
  assert.deepEqual(s.instalados, []);
  sitio.cortar = false;
  assert.equal((await s.act.descargar()).fase, 'lista'); // reintentar funciona

  const sin = await montar(t, {}, { base: 'http://127.0.0.1:9' });
  assert.match((await sin.act.buscar()).mensaje, /conectar/);
  sin.fases.length = 0;
  assert.equal((await sin.act.buscar({ silencioso: true })).fase, 'quieta'); // al abrir no molesta
  assert.deepEqual(sin.fases, ['quieta']);
  assert.match((await (await montar(t, {})).act.buscar()).mensaje, /publicada/);
});

test('actualizar: sin clave pública la función queda desactivada y no consulta nada', async (t) => {
  const s = await montar(t, { manifiesto: firma.firmar(contenido(), buena.privada), archivo: INSTALADOR }, { claves: [] });
  for (const f of ['buscar', 'descargar', 'instalar']) assert.equal((await s.act[f]()).fase, 'desactivada');
  assert.deepEqual(s.pedidos, []);
  for (const k of JSON.parse(fs.readFileSync(path.join(root, 'electron/claves-actualizacion.json'), 'utf8'))) assert.ok(firma.clavePublica(k)); // las que haya, válidas
  assert.throws(() => firma.clavePublica('abc'));
});

/** `alSalir` de verdad, con un Electron de mentira. */
function cierre(cerrar: () => Promise<void>) {
  const Module = req('node:module'), cargar = Module._load;
  Module._load = (id: string, ...r: unknown[]) => (id === 'electron' ? { safeStorage: {}, shell: {} } : cargar(id, ...r));
  let alSalir;
  try { ({ alSalir } = req('../electron/enLinea.cjs')); } finally { Module._load = cargar; }
  const app = Object.assign(new EventEmitter(), { salio: 0, quit() { let frenado = false; app.emit('before-quit', { preventDefault: () => { frenado = true; } }); if (!frenado) app.salio++; } });
  return { app, subir: alSalir(app, () => ({ cerrar })) as () => Promise<void> };
}

test('actualizar: antes del instalador se sube lo pendiente; después el cierre no espera otra vez ni se bloquea', async (t) => {
  callar(t);
  const orden: string[] = [];
  const { app, subir } = cierre(async () => { orden.push('sube'); await new Promise((r) => setTimeout(r, 80)); orden.push('subido'); });
  const s = await montar(t, { manifiesto: firma.firmar(contenido(), buena.privada), archivo: INSTALADOR }, { antesDeInstalar: subir });
  s.updater.quitAndInstall = () => { orden.push('instalador'); app.quit(); };
  await s.act.buscar(); await s.act.descargar(); await s.act.instalar();
  assert.deepEqual(orden, ['sube', 'subido', 'instalador']);
  assert.equal(app.salio, 1); // salió en el acto: el instalador solo espera alrededor de un segundo

  // si falla la subida, se instala igual (queda para la próxima vez)
  const f = cierre(async () => { throw new Error('sin internet'); });
  const u = await montar(t, { manifiesto: firma.firmar(contenido(), buena.privada), archivo: INSTALADOR }, { antesDeInstalar: f.subir });
  u.updater.quitAndInstall = () => f.app.quit();
  await u.act.buscar(); await u.act.descargar(); await u.act.instalar();
  assert.equal(f.app.salio, 1);
});

test('salir sin actualizar sigue esperando la subida, también si se cierra mientras se prepara la instalación', async () => {
  let fin = () => {}, veces = 0;
  const { app, subir } = cierre(() => { veces++; return new Promise<void>((r) => { fin = r; }); });
  const p = subir();
  await new Promise((r) => setTimeout(r, 5));
  app.quit();
  assert.equal(app.salio, 0);
  fin(); await p; await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual([app.salio, veces], [1, 1]);
});

test('firmar.cjs: la clave no puede quedar en el repositorio ni reemplazar otra, y no se imprime', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcad-clave-')), pem = path.join(dir, 'k.pem'), correr = (...a: string[]) => execFileSync(process.execPath, [path.join(root, 'build/firmar.cjs'), ...a], { encoding: 'utf8', stdio: 'pipe' });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const salida = correr('clave', pem), publica = /Clave pública: (\S+)/.exec(salida)![1];
  assert.doesNotMatch(salida, /PRIVATE/);
  assert.throws(() => correr('clave', pem));
  assert.throws(() => correr('clave', path.join(root, 'k.pem')));
  assert.ok(!fs.existsSync(path.join(root, 'k.pem')));
  const clave = crypto.createPrivateKey(fs.readFileSync(pem));
  assert.equal(firma.leerManifiesto(firma.firmar(contenido(), clave), [firma.clavePublica(publica)]).version, '0.3.0');
  assert.throws(() => correr('publicar', pem)); // su parte pública no está aceptada en el programa
});
