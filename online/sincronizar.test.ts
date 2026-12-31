import test, { after, before, beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../server/store';
import { createLibrary } from '../server/library';
import huellas from '../server/huella.cjs';
import { MCAD_VERSION, parseMcad } from '../src/core/mcad';
import { defaultProject, type Project } from '../src/core/types';
import { Edicion, type Leido } from './web/edicion';
import type { BD } from './servidor/bd';
import { LIMITES } from './servidor/limites';
import { abrirBase, autorizar, conectar, herramienta, levantar, llamarMcp, Navegador, pedirToken, pkce, registrar, vaciar, VUELTA, type Servidor } from './pruebas';

/** Punta a punta: el programa de escritorio (su API local, con sus archivos) contra la versión en línea real, con la red que se le quiera cortar. */
const requireCjs = createRequire(import.meta.url);
const createApi = requireCjs('../server/api.cjs') as (dir: string, opts: object) => ((q: http.IncomingMessage, r: http.ServerResponse) => Promise<boolean>) & { enLinea: any };

let bd: BD, s: Servidor, n: Navegador, red: Red;
/** Paso intermedio entre el PC y la página, para cortar justo donde interesa. */
interface Red { url: string; pedidos: { m: string; ruta: string; estado: number }[]; /** 'antes': no llega · 'despues': la página lo hace, pero la respuesta se pierde. */ cortar: ((m: string, ruta: string) => 'antes' | 'despues' | void) | null; /** Se ejecuta antes de pasar la petición. */ justo: ((m: string, ruta: string) => Promise<void> | void) | null; cerrar(): void }
async function crearRed(destino: string): Promise<Red> {
  const r: Red = { url: '', pedidos: [], cortar: null, justo: null, cerrar: () => { x.close(); x.closeAllConnections(); } };
  const x = http.createServer(async (q, res) => {
    const trozos: Buffer[] = [];
    for await (const t of q) trozos.push(t as Buffer);
    const m = q.method!, ruta = q.url!, suya = ruta.startsWith('/api/sincronizar'), corte = suya ? r.cortar?.(m, ruta) : undefined; // el navegador y los agentes también pasan por aquí
    if (corte === 'antes') { r.pedidos.push({ m, ruta, estado: 0 }); q.socket.destroy(); return; }
    if (suya) await r.justo?.(m, ruta);
    const h = Object.fromEntries(Object.entries(q.headers).filter(([k]) => !['connection', 'content-length', 'transfer-encoding'].includes(k))) as Record<string, string>;
    const y = await new Promise<{ c: number; h: http.IncomingHttpHeaders; b: Buffer }>((ok, mal) => {
      const p = http.request(destino + ruta, { method: m, headers: { ...h, 'content-length': String(Buffer.concat(trozos).length) } }, async (z) => { const b: Buffer[] = []; for await (const t of z) b.push(t as Buffer); ok({ c: z.statusCode!, h: z.headers, b: Buffer.concat(b) }); });
      p.on('error', mal); p.end(Buffer.concat(trozos));
    });
    if (suya) r.pedidos.push({ m, ruta, estado: y.c });
    if (corte === 'despues') { q.socket.destroy(); return; }
    res.writeHead(y.c, y.h); res.end(y.b);
  });
  await new Promise<void>((ok) => x.listen(0, '127.0.0.1', ok));
  r.url = `http://127.0.0.1:${(x.address() as { port: number }).port}`;
  return r;
}

const PNG = (marca: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40, marca)]);
const cifrar = (t: string) => Buffer.from(t).map((b) => b ^ 0x5a), descifrar = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a)).toString();
const diseno = (name: string, piezas = 1): Project => ({ ...defaultProject(), name, parts: Array.from({ length: piezas }, (_, i) => ({ id: `p${i + 1}`, name: `Mesa pieza ${i + 1}`, material: defaultProject().materials[0].id, position: [i * 100, 0, 0], size: [90, 400, 18] })) as Project['parts'] });

/** Un PC: su carpeta, su API local y las acciones de la ventana. Sin reloj propio: cada prueba dice cuándo mirar. */
interface Pc { dir: string; api: ReturnType<typeof createApi>; pedir(m: string, ruta: string, cuerpo?: unknown): Promise<any>; hacer(accion: string, mas?: object): Promise<any>; estado(): Promise<any>; de(nombre: string): Promise<any>; leer(nombre: string): Project; escribir(nombre: string, f: (p: Project) => void): void; mirar(): Promise<void>; reabrir(): Promise<void>; reloj: { t: number }; cerrar(): Promise<void> }
async function pc(t: TestContext, o: { dir?: string; conectar?: boolean; navegador?: Navegador } = {}): Promise<Pc> {
  const dir = o.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-sinc-')), reloj = { t: 1000 };
  let api: Pc['api'], srv: http.Server, base = '';
  /** La persona en su navegador: entra a la página, autoriza y el navegador vuelve al programa. */
  const abrir = async (url: string) => {
    const u = new URL(url), quien = o.navegador ?? n;
    const { j } = await quien.pedir('POST', '/api/autorizar', { consulta: u.search.slice(1), aceptar: true });
    assert.ok(j.url, j.error);
    void fetch(j.url);
  };
  const levantarPc = async () => {
    api = createApi(dir, { enLinea: { sitio: red.url, archivo: path.join(dir, '..', `${path.basename(dir)}-cuenta.json`), cifrar, descifrar, abrir, ajustes: { ritmo: { vigilar: 3_600_000, cierre: 3000 }, ahora: () => reloj.t } } });
    srv = http.createServer(async (q, r) => { if (!(await api(q, r))) { r.statusCode = 404; r.end(); } });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  };
  const bajar = () => { srv.closeAllConnections(); srv.close(); };
  await levantarPc();
  const file = (nombre: string) => { const a = path.join(dir, 'project.json'); return fs.existsSync(a) && JSON.parse(fs.readFileSync(a, 'utf8')).name === nombre ? a : path.join(dir, 'projects', `${nombre}.json`); };
  const x: Pc = {
    dir, reloj, get api() { return api; },
    async pedir(m, ruta, cuerpo) { const r = await fetch(base + ruta, { method: m, headers: { 'x-mueblecad': '1' }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) }); return { http: r.status, ...(await r.json() as object) }; },
    async hacer(accion, mas = {}) { const r = await x.pedir('POST', '/api/en-linea', { accion, ...mas }); assert.equal(r.http, 200, r.error); return r; },
    estado: () => x.pedir('GET', '/api/en-linea'),
    de: async (nombre) => (await x.estado()).proyectos.find((p: any) => p.archivo === nombre),
    leer: (nombre) => JSON.parse(fs.readFileSync(file(nombre), 'utf8')),
    escribir(nombre, f) { const p = x.leer(nombre), g = file(nombre); f(p); fs.writeFileSync(g, JSON.stringify(p, null, 2)); },
    /** Pasa el tiempo de espera y una vuelta completa. */
    async mirar() { api.enLinea.vigilar(); reloj.t += 200_000; await x.hacer('sincronizar'); },
    async reabrir() { bajar(); await levantarPc(); await x.hacer('sincronizar'); },
    async cerrar() { await api.enLinea.cerrar(); bajar(); },
  };
  t.after(async () => { bajar(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(path.join(dir, '..', `${path.basename(dir)}-cuenta.json`), { force: true }); });
  if (o.conectar !== false) await x.hacer('conectar');
  return x;
}
const enLaPagina = async (id: string) => { const r = await n.pedir('GET', `/api/proyectos/${id}/archivo`); return r.estado === 200 ? (r.j?.project as Project) : null; };
const lista = async () => (await n.pedir('GET', '/api/proyectos')).j.proyectos as any[];
const agentePieza = async (token: string, proyecto: string, nombre: string) => {
  const rev = (await herramienta(s.url, token, 'list_projects')).datos.proyectos.find((p: any) => p.proyecto === proyecto).revision;
  const r = await herramienta(s.url, token, 'add_part', { proyecto, revision: rev, name: nombre, size: [100, 100, 18], position: [0, 500, 0], material: defaultProject().materials[0].id });
  assert.ok(!r.mal, r.texto);
};
const contenidos = (dir: string): string => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'latin1')).join('\n');

before(async () => { bd = await abrirBase(); s = await levantar(bd); red = await crearRed(s.url); });
after(async () => { red.cerrar(); await s.cerrar(); await bd.cerrar(); });
beforeEach(async () => {
  await vaciar(bd);
  red.cortar = red.justo = null; red.pedidos = [];
  s.cambiar({ url: red.url });
  n = await new Navegador(red.url).entrarConClave(bd, 'ana');
});

test('conectar: permiso propio, token cifrado fuera de los datos y revocable desde el panel sin borrar nada', async (t) => {
  const a = await pc(t);
  await a.pedir('POST', '/api/projects/new', diseno('Mesa'));
  await a.hacer('poner', { archivo: 'Mesa' });
  const e = await a.estado();
  assert.deepEqual([e.conexion, e.cuenta, e.usados, e.maximo], ['si', 'ana', 1, 10]);
  const [c] = (await n.pedir('GET', '/api/agentes')).j.agentes;
  assert.equal(c.sincroniza, true); assert.equal(c.escribe, false); assert.match(c.nombre, /^MuebleCAD /);
  // ni en los datos, ni en lo que ve la ventana, ni en claro en el archivo de la cuenta
  const cuenta = path.join(a.dir, '..', `${path.basename(a.dir)}-cuenta.json`);
  assert.doesNotMatch(contenidos(a.dir) + JSON.stringify(e) + fs.readFileSync(cuenta, 'utf8'), /mc[ar]_[A-Za-z0-9_-]{20}/);
  assert.match(descifrar(Buffer.from(JSON.parse(fs.readFileSync(cuenta, 'utf8')).datos, 'base64')), /mcr_/);

  assert.equal((await n.pedir('DELETE', `/api/agentes/${c.id}`)).estado, 200);
  a.escribir('Mesa', (p) => { p.parts[0].name = 'Mesa cambiada'; });
  await a.mirar();
  assert.equal((await a.estado()).conexion, 'revocada');
  assert.equal(fs.existsSync(cuenta), false);
  assert.equal(a.leer('Mesa').parts[0].name, 'Mesa cambiada');
  assert.equal((await lista()).length, 1);
  // al conectar otra vez retoma donde quedó
  await a.hacer('conectar');
  assert.equal((await enLaPagina((await lista())[0].id))!.parts[0].name, 'Mesa cambiada');
  assert.equal((await lista()).length, 1);
  await a.hacer('desconectar');
  assert.equal((await a.estado()).conexion, 'no');
  assert.equal((await n.pedir('GET', '/api/agentes')).j.agentes.length, 0, 'desconectar también revoca en la página');
  assert.ok(fs.existsSync(path.join(a.dir, 'projects', 'Mesa.json')) && (await lista()).length === 1);
});

test('los permisos no se mezclan: el token del PC no sirve en el MCP, el de un agente no sincroniza, y solo se pide desde este equipo', async () => {
  const cli = await registrar(s.url, [VUELTA.local, VUELTA.claude]), k = pkce();
  const q = (mas: Record<string, string> = {}) => ({ response_type: 'code', client_id: cli.client_id, redirect_uri: VUELTA.local, code_challenge: k.reto, code_challenge_method: 'S256', state: 'e', resource: `${red.url}/api/sincronizar`, scope: 'proyectos:sincronizar offline_access', ...mas });
  assert.equal((await autorizar(n, q({ redirect_uri: VUELTA.claude }))).searchParams.get('error'), 'invalid_target');
  assert.equal((await autorizar(n, q({ scope: 'proyectos:leer' }))).searchParams.get('error'), 'invalid_scope');
  assert.equal((await autorizar(n, q({ resource: `${red.url}/mcp` }))).searchParams.get('error'), 'invalid_scope');
  const v = await autorizar(n, q()), canje = { grant_type: 'authorization_code', code: v.searchParams.get('code')!, client_id: cli.client_id, redirect_uri: VUELTA.local, code_verifier: k.v };
  const { j } = await pedirToken(s.url, canje);
  assert.equal(j.scope, 'proyectos:sincronizar offline_access');
  assert.equal((await llamarMcp(s.url, j.access_token, 'tools/list')).estado, 401);
  const sinc = (token: string, m = 'GET', ruta = '/estado', cab = {}) => fetch(`${s.url}/api/sincronizar${ruta}`, { method: m, headers: { authorization: `Bearer ${token}`, ...cab } });
  assert.equal((await sinc(j.access_token)).status, 200);
  const agente = await conectar(n, { vuelta: VUELTA.local });
  assert.equal((await sinc(agente.acceso)).status, 401);
  assert.equal((await n.pedir('GET', '/api/sincronizar/estado')).estado, 401, 'la sesión del navegador tampoco');
  // proyectos ajenos: como si no existieran
  const otra = await new Navegador(s.url).entrarConClave(bd, 'eva'), suyo = await otra.subir(diseno('Ajeno'));
  for (const m of ['GET', 'DELETE']) assert.equal((await sinc(j.access_token, m, `/proyectos/${suyo.id}`, { 'x-revision': '1', 'x-enlaces': '0', 'x-comentarios': '0' })).status, 404);
  assert.equal((await sinc(j.access_token, 'DELETE', `/proyectos/${suyo.id}`)).status, 400);
});

test('ida y vuelta: cambios del PC, de un agente en línea y de un agente local, con texturas, catálogo y notas', async (t) => {
  assert.equal((requireCjs('../server/sincronizar.cjs') as { MCAD_VERSION: number }).MCAD_VERSION, MCAD_VERSION);
  const a = await pc(t), store = createStore(a.dir), lib = createLibrary(store);
  await a.pedir('POST', '/api/projects/new', diseno('Baño'));
  const { item } = lib.addImage(PNG(1), 'piso.png', { titulo: 'Piso gris', w: 600, h: 600 });
  store.updateProject((p) => { p.finishes = { H1: { floor: { tex: item.id } } }; });
  await a.hacer('poner', { archivo: 'Baño' });
  const id = (await a.de('Baño')).id;
  assert.equal((await a.de('Baño')).estado, 'al-dia');
  let [p] = await lista();
  assert.deepEqual([p.nombre, p.faltan.archivos, p.faltan.sinCatalogo], ['Baño', [], []], 'con su imagen y su catálogo');

  // agente local: escribe project.json desde otro proceso; sube solo cuando pasa un rato quieto
  store.updateProject((x) => { x.parts.push({ ...x.parts[0], id: 'L1', name: 'Mesa local' }); });
  a.api.enLinea.vigilar();
  assert.equal((await a.de('Baño')).estado, 'pendiente');
  const antes = red.pedidos.length;
  a.api.enLinea.vigilar(); a.reloj.t += 5000; a.api.enLinea.vigilar();
  assert.ok(!red.pedidos.slice(antes).some((r) => r.m === 'PUT'), 'mientras se sigue editando no se sube nada');
  await a.mirar();
  assert.ok((await enLaPagina(id))!.parts.some((x) => x.id === 'L1'));

  // agente en línea y notas, con el PC cerrado
  await a.cerrar();
  const g = await conectar(n);
  await agentePieza(g.acceso, id, 'Mesa en línea');
  assert.equal((await n.pedir('PUT', `/api/proyectos/${id}/notas`, { notas: [{ texto: 'Medir de nuevo' }] })).estado, 200);
  await a.reabrir();
  assert.ok(a.leer('Baño').parts.some((x) => x.name === 'Mesa en línea'), 'al abrir se pone al día');
  assert.equal((await a.de('Baño')).notas, 1);
  assert.equal((await a.de('Baño')).estado, 'al-dia');
  assert.ok(fs.readdirSync(path.join(a.dir, 'respaldos', 'en-linea')).some((f) => f.startsWith('Baño')), 'con respaldo de lo anterior');
  // solo cambian las notas y a la vez cambia el PC: no es un conflicto
  assert.equal((await n.pedir('PUT', `/api/proyectos/${id}/notas`, { notas: [{ texto: 'Otra' }, { texto: 'Más' }] })).estado, 200);
  a.escribir('Baño', (x) => { x.kerf = 3.2; });
  await a.mirar();
  assert.deepEqual([(await a.de('Baño')).estado, (await a.de('Baño')).notas, (await enLaPagina(id))!.kerf], ['al-dia', 2, 3.2]);
  assert.equal((await lista())[0].notas.length, 2);

  // sin cambios: una consulta de 0 bytes y nada más
  await a.mirar();
  const m = red.pedidos.length;
  await a.mirar(); await a.mirar();
  assert.deepEqual(red.pedidos.slice(m).map((r) => [r.m, r.ruta, r.estado]), [['GET', '/api/sincronizar/estado', 304], ['GET', '/api/sincronizar/estado', 304]]);

  // otro PC de la misma cuenta lo trae completo, con otra imagen que ya se llamaba igual
  const b = await pc(t), otra = createLibrary(createStore(b.dir));
  otra.addImage(PNG(9), 'piso.png', { titulo: 'Piso gris', w: 300, h: 300 });
  await b.hacer('traer', { id });
  const q = b.leer('Baño'), tex = q.finishes!.H1.floor!.tex, suya = otra.readCatalog().find((c) => c.id === tex)!;
  assert.notEqual(tex, item.id);
  assert.deepEqual(fs.readFileSync(path.join(b.dir, 'texturas', suya.archivo!)), PNG(1));
  assert.deepEqual(fs.readFileSync(path.join(b.dir, 'texturas', 'piso.png')), PNG(9), 'la imagen que ya estaba no se toca');
  assert.equal((await b.de('Baño')).estado, 'al-dia');
  await a.mirar(); await b.mirar(); await a.mirar();
  assert.deepEqual([(await a.de('Baño')).estado, (await b.de('Baño')).estado], ['al-dia', 'al-dia'], 'los dos PC terminan de acuerdo');
  [p] = await lista();
  assert.deepEqual(p.faltan, { usadas: p.faltan.usadas, sinCatalogo: [], archivos: [] });
});

test('cambiaron los dos lados: se conservan las dos versiones y se elige; nada se sobrescribe', async (t) => {
  const a = await pc(t), g = await conectar(n);
  await a.pedir('POST', '/api/projects/new', diseno('Closet'));
  await a.hacer('poner', { archivo: 'Closet' });
  const id = (await a.de('Closet')).id;
  const chocar = async (k: number) => { a.escribir('Closet', (p) => { p.parts[0].name = `Closet PC ${k}`; }); await agentePieza(g.acceso, id, `Closet web ${k}`); await a.mirar(); return a.de('Closet'); };

  let c = await chocar(1);
  assert.equal(c.estado, 'conflicto');
  assert.deepEqual([c.conflicto.pc.piezas, c.conflicto.pagina.piezas], [1, 2]);
  assert.equal(a.leer('Closet').parts[0].name, 'Closet PC 1');
  assert.equal((await enLaPagina(id))!.parts.length, 2);
  const m = red.pedidos.length;
  await a.mirar(); await a.mirar();
  assert.ok(red.pedidos.slice(m).every((r) => r.estado === 304), 'mientras se decide no se vuelve a bajar');
  // si algo cambia mientras se decide, hay que mirar de nuevo
  a.escribir('Closet', (p) => { p.kerf = 5; });
  const viejo = await a.pedir('POST', '/api/en-linea', { accion: 'resolver', id, opcion: 'pagina', version: c.conflicto.version });
  assert.equal(viejo.http, 400); assert.match(viejo.error, /cambió mientras decidías/);
  assert.equal(a.leer('Closet').kerf, 5);
  // sin red al elegir: sigue el conflicto
  c = await a.de('Closet');
  red.cortar = (x) => (x === 'PUT' ? 'antes' : undefined);
  assert.equal((await a.pedir('POST', '/api/en-linea', { accion: 'resolver', id, opcion: 'pc', version: c.conflicto.version })).http, 400);
  red.cortar = null;
  await a.mirar();
  assert.equal((await a.de('Closet')).estado, 'conflicto');
  await a.hacer('resolver', { id, opcion: 'pc', version: (await a.de('Closet')).conflicto.version });
  assert.equal((await a.de('Closet')).estado, 'al-dia');
  assert.deepEqual([(await enLaPagina(id))!.parts.length, (await enLaPagina(id))!.kerf], [1, 5]);
  assert.ok(contenidos(path.join(a.dir, 'respaldos', 'en-linea')).includes('Closet web 1'), 'la que no se eligió queda respaldada');
  assert.ok((await n.pedir('GET', `/api/proyectos/${id}/versiones`)).j.versiones.length >= 1);

  c = await chocar(2);
  await a.hacer('resolver', { id, opcion: 'pagina', version: c.conflicto.version });
  assert.ok(a.leer('Closet').parts.some((p) => p.name === 'Closet web 2') && !a.leer('Closet').parts.some((p) => p.name === 'Closet PC 2'));
  assert.ok(contenidos(path.join(a.dir, 'respaldos', 'en-linea')).includes('Closet PC 2'));

  c = await chocar(3);
  await a.hacer('resolver', { id, opcion: 'ambas', version: c.conflicto.version });
  assert.equal(a.leer('Closet (del PC)').parts[0].name, 'Closet PC 3');
  assert.ok(a.leer('Closet').parts.some((p) => p.name === 'Closet web 3'));
  assert.equal(await a.de('Closet (del PC)'), undefined, 'la copia queda solo en el PC');

  // en el PC se deshace el cambio: ya no hay nada que elegir
  const antes = fs.readFileSync(path.join(a.dir, 'project.json'));
  await chocar(4);
  fs.writeFileSync(path.join(a.dir, 'project.json'), antes);
  await a.mirar();
  assert.equal((await a.de('Closet')).estado, 'al-dia');
  assert.ok(a.leer('Closet').parts.some((p) => p.name === 'Closet web 4'));
  assert.equal(fs.readdirSync(path.join(a.dir, 'en-linea', 'conflictos')).length, 0);
});

test('lo editado en la página llega al PC, y editar a la vez en los dos lados termina en un choque a la vista, sin pérdida', async (t) => {
  const a = await pc(t);
  await a.pedir('POST', '/api/projects/new', diseno('Closet', 2));
  await a.hacer('poner', { archivo: 'Closet' });
  const { id } = (await lista())[0];
  const abrir = async (): Promise<Leido> => { const r = await n.pedir('GET', `/api/proyectos/${id}/edicion`); return { proyecto: parseMcad(r.texto), revision: Number(r.r.headers.get('x-revision')), huella: r.r.headers.get('x-huella')! }; };
  const pagina = new Edicion(await abrir(), { leer: abrir, guardar: async (d) => { const r = await n.pedir('POST', `/api/proyectos/${id}/edicion`, d); return { estado: r.estado, ...r.j }; } }, { alCambiar: () => {}, alEstado: () => {}, alGuardar: () => {}, reloj: { ahora: () => 0, en: () => 0, quitar: () => {} } });
  const nombrar = (i: number, name: string) => pagina.hacer(name, (p) => { p.parts[i] = { ...p.parts[i], name }; });

  // página → PC, dos guardados de la misma tanda
  nombrar(0, 'Mesa de la página'); await pagina.guardar(); nombrar(1, 'Mesa segunda'); await pagina.guardar();
  await a.mirar();
  assert.deepEqual(a.leer('Closet').parts.map((p) => p.name), ['Mesa de la página', 'Mesa segunda']);
  assert.equal((await a.de('Closet')).estado, 'al-dia');

  // el PC sube mientras la página tiene algo sin guardar sobre el mismo mueble: lo ve la página y no pisa nada
  nombrar(0, 'Mesa pendiente');
  a.escribir('Closet', (p) => { p.parts[0].name = 'Mesa del PC'; }); await a.mirar();
  await pagina.guardar();
  assert.equal(pagina.estado, 'conflicto'); assert.equal(pagina.proyecto.parts[0].name, 'Mesa pendiente');
  assert.equal((await enLaPagina(id))!.parts[0].name, 'Mesa del PC');
  pagina.resolver('mio'); await pagina.guardar(); await a.mirar();
  assert.equal(a.leer('Closet').parts[0].name, 'Mesa pendiente');

  // la página guarda primero y el PC tenía cambios sin subir: lo ve el PC, con las dos versiones enteras
  nombrar(0, 'Mesa página 2'); await pagina.guardar();
  a.escribir('Closet', (p) => { p.parts[0].name = 'Mesa PC 2'; }); await a.mirar();
  assert.equal((await a.de('Closet')).estado, 'conflicto');
  assert.equal(a.leer('Closet').parts[0].name, 'Mesa PC 2'); assert.equal((await enLaPagina(id))!.parts[0].name, 'Mesa página 2');
});

test('cortes: crear, subir, imágenes y bajar se pueden interrumpir en cualquier punto sin duplicar ni inventar conflictos', async (t) => {
  const a = await pc(t), store = createStore(a.dir), lib = createLibrary(store), g = await conectar(n);
  await a.pedir('POST', '/api/projects/new', diseno('Cocina'));
  // la página lo creó pero la respuesta se perdió; mientras tanto el PC sigue cambiando
  red.cortar = (m) => (m === 'PUT' ? 'despues' : undefined);
  assert.equal((await a.pedir('POST', '/api/en-linea', { accion: 'poner', archivo: 'Cocina' })).http, 400);
  assert.equal((await a.estado()).conexion, 'sin-conexion');
  store.updateProject((p) => { p.kerf = 4; });
  red.cortar = null;
  await a.reabrir();
  assert.equal((await lista()).length, 1, 'una sola copia');
  const id = (await a.de('Cocina')).id;
  assert.deepEqual([(await a.de('Cocina')).estado, (await enLaPagina(id))!.kerf], ['al-dia', 4]);
  // un cambio guardado allá sin que llegara la respuesta, y otro después aquí
  store.updateProject((p) => { p.kerf = 5; });
  red.cortar = (m) => (m === 'PUT' ? 'despues' : undefined);
  await a.mirar();
  store.updateProject((p) => { p.kerf = 6; });
  red.cortar = null;
  await a.mirar();
  assert.deepEqual([(await a.de('Cocina')).estado, (await enLaPagina(id))!.kerf], ['al-dia', 6]);
  // la segunda imagen no alcanza a subir, y entretanto un agente en línea cambia el proyecto
  const uno = lib.addImage(PNG(1), 'uno.png').item, dos = lib.addImage(PNG(2), 'dos.png').item;
  store.updateProject((p) => { p.finishes = { H1: { floor: { tex: uno.id } }, H2: { floor: { tex: dos.id } } }; });
  let k = 0;
  red.cortar = (m, r) => (r.includes('/texturas/') && m === 'PUT' && ++k > 1 ? 'antes' : undefined);
  await a.mirar();
  assert.equal((await lista())[0].faltan.archivos.length, 1);
  await agentePieza(g.acceso, id, 'Cocina web');
  red.cortar = null;
  await a.reabrir();
  assert.equal((await a.de('Cocina')).estado, 'al-dia');
  assert.deepEqual((await lista())[0].faltan.archivos, []);
  assert.ok(a.leer('Cocina').parts.some((p) => p.name === 'Cocina web'));

  // el programa muere a mitad de bajar un cambio de nombre: el archivo nuevo ya está escrito y lo anotado no
  const rev = (await lista())[0].revision;
  assert.ok(!(await herramienta(s.url, g.acceso, 'rename_project', { proyecto: id, revision: rev, nombre: 'Cocina nueva' })).mal);
  await a.pedir('POST', '/api/projects/new', diseno('Otro')); // Cocina deja de ser el abierto
  const estado = path.join(a.dir, 'en-linea', 'estado.json'), real = fs.renameSync;
  let muerto = false;
  fs.renameSync = ((de: string, al: string) => { if (muerto) throw new Error('muerto'); real(de, al); if (String(al).endsWith('Cocina nueva.json') && String(al).includes('projects')) muerto = true; }) as typeof fs.renameSync;
  try { await a.mirar(); } finally { fs.renameSync = real; }
  assert.ok(muerto && JSON.parse(fs.readFileSync(estado, 'utf8')).cuentas[Object.keys(JSON.parse(fs.readFileSync(estado, 'utf8')).cuentas)[0]][0].recibiendo);
  await a.reabrir();
  assert.deepEqual([(await a.de('Cocina nueva')).estado, (await a.estado()).proyectos.length], ['al-dia', 1]);
  assert.deepEqual(fs.readdirSync(path.join(a.dir, 'projects')).sort(), ['Cocina nueva.json', 'Otro.json']);
});

test('el agente local guarda justo mientras se baja: no se pisa, se vuelve a mirar', async (t) => {
  const a = await pc(t), store = createStore(a.dir), g = await conectar(n);
  await a.pedir('POST', '/api/projects/new', diseno('Repisa'));
  await a.hacer('poner', { archivo: 'Repisa' });
  const id = (await a.de('Repisa')).id;
  await agentePieza(g.acceso, id, 'Repisa web');
  let una = true;
  red.justo = (m, r) => { if (una && m === 'GET' && r.endsWith(id)) { una = false; store.updateProject((p) => { p.kerf = 9; }); } };
  await a.mirar();
  assert.equal((await a.de('Repisa')).estado, 'conflicto');
  assert.equal(a.leer('Repisa').kerf, 9);
  // y al revés: alguien guarda en la página justo antes de que llegue lo del PC
  await a.hacer('resolver', { id, opcion: 'pc', version: (await a.de('Repisa')).conflicto.version });
  store.updateProject((p) => { p.kerf = 10; });
  una = true;
  red.justo = async (m) => { if (una && m === 'PUT') { una = false; await agentePieza(g.acceso, id, 'Repisa web 2'); } };
  await a.mirar();
  assert.equal((await a.de('Repisa')).estado, 'conflicto');
  assert.ok((await enLaPagina(id))!.parts.some((p) => p.name === 'Repisa web 2'));
});

test('tope de 10: se avisa, no se borra nada y al quitar uno hay lugar; el PC no tiene límite', async (t) => {
  s.cambiar({ url: red.url, limites: { ...LIMITES, proyectos: 2 } });
  const a = await pc(t);
  for (const x of ['A', 'B', 'C']) await a.pedir('POST', '/api/projects/new', diseno(x));
  await a.hacer('poner', { archivo: 'A' }); await a.hacer('poner', { archivo: 'B' });
  const r = await a.pedir('POST', '/api/en-linea', { accion: 'poner', archivo: 'C' });
  assert.equal(r.http, 400); assert.match(r.error, /Ya hay 2 proyectos en línea y el máximo es 2/);
  assert.equal((await a.estado()).proyectos.length, 2);
  // otro lado ocupó el último lugar sin que este PC lo supiera
  await a.hacer('quitar', { id: (await a.de('B')).id, enlaces: 0, comentarios: 0 });
  red.justo = async (m) => { if (m === 'PUT') { red.justo = null; await n.subir(diseno('Colado')); } };
  const q = await a.pedir('POST', '/api/en-linea', { accion: 'poner', archivo: 'C' });
  assert.equal(q.http, 400); assert.match(q.error, /máximo/);
  assert.equal(await a.de('C'), undefined);
  assert.deepEqual(fs.readdirSync(path.join(a.dir, 'projects')).sort(), ['A.json', 'B.json', 'C.json']);
});

test('quitar de la página: primero el PC tiene lo último, y se advierte si corta enlaces', async (t) => {
  const a = await pc(t), g = await conectar(n);
  await a.pedir('POST', '/api/projects/new', diseno('Mesa'));
  await a.hacer('poner', { archivo: 'Mesa' });
  const id = (await a.de('Mesa')).id;
  assert.equal((await n.pedir('POST', `/api/proyectos/${id}/enlaces`, { etiqueta: 'maestro', dias: null })).estado, 201);
  await agentePieza(g.acceso, id, 'Mesa web');
  const r = await a.pedir('POST', '/api/en-linea', { accion: 'quitar', id, enlaces: 0, comentarios: 0 });
  assert.equal(r.http, 400); assert.match(r.error, /1 enlace compartido/);
  assert.equal((await lista()).length, 1);
  assert.equal((await a.de('Mesa')).enlaces, 1);
  // cambia en la página en el último instante: no se quita
  red.justo = async (m) => { if (m === 'DELETE') { red.justo = null; await agentePieza(g.acceso, id, 'Mesa web 2'); } };
  assert.equal((await a.pedir('POST', '/api/en-linea', { accion: 'quitar', id, enlaces: 1, comentarios: 0 })).http, 400);
  assert.equal((await lista()).length, 1);
  // se quita, pero la respuesta se pierde
  red.cortar = (m) => (m === 'DELETE' ? 'despues' : undefined);
  await a.pedir('POST', '/api/en-linea', { accion: 'quitar', id, enlaces: 1, comentarios: 0 });
  red.cortar = null;
  await a.mirar();
  assert.deepEqual([(await a.estado()).proyectos.length, (await lista()).length], [0, 0]);
  assert.deepEqual(a.leer('Mesa').parts.map((p) => p.name).slice(1), ['Mesa web', 'Mesa web 2'], 'el PC se quedó con lo último');
});

test('enlaces y comentarios siguen en la página al sincronizar en los dos sentidos y al resolver; quitar la copia los advierte', async (t) => {
  const a = await pc(t), g = await conectar(n);
  await a.pedir('POST', '/api/projects/new', diseno('Mesa'));
  await a.hacer('poner', { archivo: 'Mesa' });
  const id = (await a.de('Mesa')).id, base = `/api/proyectos/${id}`;
  const token = (await n.pedir('POST', `${base}/enlaces`, { etiqueta: 'maestro', dias: null, comentarios: 'escribir' })).j.token;
  assert.equal((await n.pedir('POST', '/api/ver/comentarios', { texto: 'Más alto', nombre: 'Maestro', pieza: 'p1' }, { 'x-enlace': token })).estado, 201);
  const siguen = async () => {
    const c = (await n.pedir('GET', '/api/ver/comentarios', undefined, { 'x-enlace': token })).j;
    assert.deepEqual([c.hilos.length, c.hilos[0].texto, c.hilos[0].pieza.id, (await lista())[0].enlaces.length], [1, 'Más alto', 'p1', 1]);
  };
  const rev = async () => (await lista())[0].revision, r0 = await rev();
  await a.mirar();
  assert.equal(await rev(), r0, 'un comentario no cambia el proyecto');
  a.escribir('Mesa', (p) => { p.parts[0].size = [90, 900, 18]; }); await a.mirar(); await siguen();
  await agentePieza(g.acceso, id, 'Mesa web'); await a.mirar(); await siguen();
  a.escribir('Mesa', (p) => { p.kerf = 6; }); await agentePieza(g.acceso, id, 'Mesa web 2'); await a.mirar();
  await a.hacer('resolver', { id, opcion: 'pc', version: (await a.de('Mesa')).conflicto.version }); await siguen();
  await a.hacer('desconectar'); await a.hacer('conectar'); await siguen();
  const c = await a.de('Mesa');
  assert.deepEqual([c.enlaces, c.comentarios], [1, 1]);
  const r = await a.pedir('POST', '/api/en-linea', { accion: 'quitar', id, enlaces: 1, comentarios: 0 });
  assert.match(r.error, /1 enlace compartido y 1 comentario/); await siguen();
  await a.hacer('quitar', { id, enlaces: 1, comentarios: 1 });
  assert.equal((await lista()).length, 0);
});

test('borrar en un lado nunca borra en el otro: se pregunta', async (t) => {
  const a = await pc(t);
  for (const x of ['Uno', 'Dos', 'Tres', 'Abierto']) await a.pedir('POST', '/api/projects/new', diseno(x));
  for (const x of ['Uno', 'Dos', 'Tres']) await a.hacer('poner', { archivo: x });
  const id = async (x: string) => (await a.de(x)).id;
  await a.pedir('DELETE', '/api/projects?name=Uno');
  await a.pedir('DELETE', '/api/projects?name=Dos');
  assert.equal((await n.pedir('DELETE', `/api/proyectos/${await id('Tres')}`)).estado, 200);
  await a.mirar();
  assert.deepEqual([(await a.de('Uno')).estado, (await a.de('Dos')).estado, (await a.de('Tres')).estado], ['falta-pc', 'falta-pc', 'falta-pagina']);
  assert.equal((await lista()).length, 2);
  assert.ok(fs.existsSync(path.join(a.dir, 'projects', 'Tres.json')));
  await a.hacer('reponer', { id: await id('Uno') });
  assert.equal(a.leer('Uno').parts.length, 1);
  await a.hacer('quitar', { id: await id('Dos'), enlaces: 0, comentarios: 0 });
  assert.ok(fs.readdirSync(path.join(a.dir, 'respaldos', 'en-linea')).some((f) => f.startsWith('Dos')), 'antes de quitar la única copia se respalda');
  await a.hacer('reponer', { id: await id('Tres') });
  assert.deepEqual((await lista()).map((p) => p.nombre).sort(), ['Tres', 'Uno']);
  assert.ok((await a.estado()).proyectos.every((p: any) => p.estado === 'al-dia'));
  // la carpeta de proyectos no está (disco externo, nube a medio bajar): no se toma como un borrado
  fs.renameSync(path.join(a.dir, 'projects'), path.join(a.dir, 'apartada'));
  await a.mirar();
  assert.equal((await a.de('Uno')).estado, 'problema');
  fs.renameSync(path.join(a.dir, 'apartada'), path.join(a.dir, 'projects'));
  // un archivo dañado tampoco sube
  fs.writeFileSync(path.join(a.dir, 'projects', 'Uno.json'), '{"name":"Uno","par');
  await a.mirar();
  assert.equal((await a.de('Uno')).estado, 'problema');
  assert.equal((await enLaPagina(await id('Uno')))!.parts.length, 1);
});

test('nombres: cambiar el nombre aquí o allá se refleja, y no se pisa otro proyecto que se llame igual', async (t) => {
  const a = await pc(t), g = await conectar(n);
  const web = await n.subir(diseno('Closet', 3));
  await a.pedir('POST', '/api/projects/new', diseno('Closet', 1));
  const choque = await a.pedir('POST', '/api/en-linea', { accion: 'poner', archivo: 'Closet' });
  assert.equal(choque.http, 400); assert.match(choque.error, /ya hay otro proyecto llamado/);
  await a.hacer('traer', { id: web.id });
  assert.deepEqual([a.leer('Closet').parts.length, a.leer('Closet (de la página)').parts.length], [1, 3]);
  await a.mirar();
  assert.equal((await lista())[0].nombre, 'Closet', 'en la página conserva su nombre');
  const rev = (await lista())[0].revision;
  await herramienta(s.url, g.acceso, 'rename_project', { proyecto: web.id, revision: rev, nombre: 'Closet final' });
  await a.mirar();
  assert.equal(a.leer('Closet final').parts.length, 3);
  assert.ok(!fs.existsSync(path.join(a.dir, 'projects', 'Closet (de la página).json')));
  // desde la app, con el proyecto abierto
  await a.pedir('POST', '/api/projects/open?name=Closet%20final');
  await a.pedir('PUT', '/api/project', { ...a.leer('Closet final'), name: 'Closet listo' });
  await a.mirar();
  assert.deepEqual([(await lista())[0].nombre, (await a.de('Closet listo')).estado], ['Closet listo', 'al-dia']);
  // un proyecto nuevo con el nombre de uno en línea no lo reemplaza
  await a.pedir('POST', '/api/projects/new', diseno('Closet listo', 0));
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.dir, 'project.json'), 'utf8')).name, 'Closet listo (otro)');
  await a.mirar();
  assert.equal((await enLaPagina(web.id))!.parts.length, 3);
});

test('sin internet se trabaja igual, y el reloj del PC no influye', async (t) => {
  const a = await pc(t), g = await conectar(n);
  await a.pedir('POST', '/api/projects/new', diseno('Mesa'));
  await a.hacer('poner', { archivo: 'Mesa' });
  const id = (await a.de('Mesa')).id, f = path.join(a.dir, 'project.json');
  red.cortar = () => 'antes';
  a.escribir('Mesa', (p) => { p.kerf = 7; });
  await a.mirar();
  assert.equal((await a.estado()).conexion, 'sin-conexion');
  // el reloj del PC está años atrás: el archivo cambiado lleva una fecha vieja
  fs.utimesSync(f, new Date('2001-01-01'), new Date('2001-01-01'));
  red.cortar = null;
  await a.mirar();
  assert.equal((await enLaPagina(id))!.kerf, 7);
  // y años adelante: lo de la página, con fecha «anterior», igual llega
  fs.utimesSync(f, new Date('2040-01-01'), new Date('2040-01-01'));
  await agentePieza(g.acceso, id, 'Mesa web');
  await a.mirar();
  assert.ok(a.leer('Mesa').parts.some((p) => p.name === 'Mesa web'));
  // la base de la página se restauró a un día anterior: no se toma como un cambio normal
  await bd.q('update proyectos set revision = 1 where id = $1', [id]);
  await bd.q("update proyectos set contenido = (select contenido from versiones where proyecto_id = $1 order by revision limit 1) where id = $1", [id]);
  await a.mirar();
  assert.equal((await a.de('Mesa')).estado, 'conflicto');
});

test('ritmo: consulta cada vez menos, se detiene sin nadie delante y al volver mira enseguida', async (t) => {
  const a = await pc(t);
  await a.pedir('POST', '/api/projects/new', diseno('Mesa'));
  await a.hacer('poner', { archivo: 'Mesa' });
  const consultas = () => red.pedidos.filter((r) => r.ruta.endsWith('/estado')).length;
  const pasar = async (seg: number) => { const c = consultas(); for (let i = 0; i < seg; i += 2) { a.reloj.t += 2000; a.api.enLinea.vigilar(); await new Promise((ok) => setImmediate(ok)); while (a.api.enLinea.estado().ocupado) await new Promise((ok) => setTimeout(ok, 2)); } return consultas() - c; };
  const primero = await pasar(60);
  assert.ok(primero >= 4 && primero <= 7, `${primero} en el primer minuto`);
  await pasar(600);
  const lento = await pasar(1000);
  assert.ok(lento <= 2, `${lento} en 17 minutos tranquilos`);
  await pasar(400);
  assert.equal(await pasar(2000), 0, 'media hora sin tocar nada: se detiene');
  await a.hacer('presente', { visible: true });
  assert.equal(await pasar(4), 1, 'al volver');
  await a.hacer('presente', { visible: false });
  assert.equal(await pasar(2000), 0, 'minimizada');
  // aun minimizada, lo que cambió en el PC se sube
  a.escribir('Mesa', (p) => { p.kerf = 8; });
  await pasar(60);
  assert.equal((await enLaPagina((await a.de('Mesa')).id))!.kerf, 8);
});

test('la página rechaza el proyecto: se explica, no se insiste y al corregirlo sube', async (t) => {
  s.cambiar({ url: red.url, limites: { ...LIMITES, piezas: 3 } });
  const a = await pc(t);
  await a.pedir('POST', '/api/projects/new', diseno('Mesa', 2));
  await a.hacer('poner', { archivo: 'Mesa' });
  a.escribir('Mesa', (p) => { p.parts = diseno('x', 5).parts; });
  await a.mirar();
  assert.match((await a.de('Mesa')).detalle, /5 piezas y el máximo es 3/);
  const m = red.pedidos.length;
  for (let i = 0; i < 20; i++) { a.reloj.t += 2000; a.api.enLinea.vigilar(); await new Promise((ok) => setTimeout(ok, 5)); }
  assert.ok(!red.pedidos.slice(m).some((r) => r.m === 'PUT'));
  a.escribir('Mesa', (p) => { p.parts = diseno('x', 3).parts; });
  await a.mirar();
  assert.equal((await a.de('Mesa')).estado, 'al-dia');
});

test('dos procesos guardando a la vez en la misma carpeta: ningún cambio se pierde', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-dos-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore(dir), CADA = 25;
  store.writeProject({ ...diseno('Mesa'), parts: [] });
  const codigo = (q: string) => `const { createStore } = await import(${JSON.stringify(new URL('../server/store.ts', import.meta.url).href)}); const s = createStore(process.argv[1]);
    for (let i = 0; i < ${CADA}; i++) for (;;) { try { s.updateProject((p) => { p.parts.push({ id: '${q}' + i }); }); break; } catch (e) { if (!/cambió/.test(e.message)) throw e; } }`;
  const lanzar = (q: string) => new Promise<void>((ok, mal) => {
    const p = spawn(process.execPath, ['--import', new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url).href, '--input-type=module', '-e', codigo(q), dir], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => { err += d; }); p.on('exit', (c) => (c ? mal(new Error(err)) : ok()));
  });
  // un programa que murió con el candado puesto no bloquea para siempre
  fs.writeFileSync(path.join(dir, '.candado'), '999999:muerto');
  fs.utimesSync(path.join(dir, '.candado'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  await Promise.all(['a', 'b', 'c'].map(lanzar));
  assert.equal(new Set(store.readProject().project.parts.map((p) => p.id)).size, CADA * 3);
  assert.ok(!fs.existsSync(path.join(dir, '.candado')));
  assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.tmp-')));
});

test('la API local exige la cabecera de la app, y sin almacén seguro no se ofrece', async (t) => {
  const a = await pc(t, { conectar: false });
  assert.equal((await a.estado()).conexion, 'no');
  const base = (await a.estado()).http;
  assert.equal(base, 200);
  assert.equal((await a.pedir('POST', '/api/en-linea', { accion: 'constructor' })).http, 400);
  assert.equal((await a.pedir('POST', '/api/en-linea', { accion: 'poner', archivo: '../x' })).http, 400);
  const { origenValido } = requireCjs('../server/cuentaEnLinea.cjs') as { origenValido(s: string): string };
  assert.throws(() => origenValido('http://ejemplo.test')); assert.throws(() => origenValido('file:///x'));
  assert.equal(origenValido('https://ejemplo.test/ruta?x'), 'https://ejemplo.test');
  assert.equal(huellas.huella({ b: 1, a: [{ y: undefined, x: 2 }] }, []), huellas.huella({ a: [{ x: 2 }], b: 1 }, []));
});
