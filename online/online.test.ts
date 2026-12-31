import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import { serializeMcad } from '../src/core/mcad';
import { projectWithRoom, testCatalog, TINY_PNG } from '../src/core/testPlan';
import type { Project } from '../src/core/types';
import { crearApp, type App } from './servidor/app';
import { abrirPg, envolverPglite, type BD } from './servidor/bd';
import { nuevaClave } from './servidor/dueno';
import { LIMITES } from './servidor/limites';
import { migrar } from './servidor/migrar';

// Con PRUEBA_PG_URL las mismas pruebas corren contra un Postgres real y vacío, con conexiones simultáneas de verdad.
let bd: BD, app: App;
const PORTON = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'ejemplos', 'porton.json'), 'utf8')) as Project;
const SITIO = 'http://prueba.local';

before(async () => {
  bd = process.env.PRUEBA_PG_URL ? await abrirPg(process.env.PRUEBA_PG_URL) : envolverPglite(await PGlite.create());
  await migrar(bd);
  assert.deepEqual(await migrar(bd), [], 'migrar otra vez no repite nada');
});
after(() => bd.cerrar());
beforeEach(async () => { await bd.q('delete from usuarios', []); await bd.q('delete from intentos', []); app = crearApp(bd); });

interface Cliente { pedir(metodo: string, ruta: string, cuerpo?: unknown, cabeceras?: Record<string, string>): Promise<{ estado: number; j: any; r: Response }>; cookie: string; csrf: string; clave: string }
const cuerpoDe = (c: unknown) => (c === undefined || typeof c === 'string' ? c : c instanceof Uint8Array ? new Uint8Array(c) : JSON.stringify(c)) as BodyInit | undefined;
async function crudo(metodo: string, ruta: string, cabeceras: Record<string, string> = {}, cuerpo?: unknown, ip = '1.1.1.1') {
  const r = await app(new Request(`${SITIO}/api/${ruta}`, { method: metodo, headers: { host: 'prueba.local', ...cabeceras }, body: cuerpoDe(cuerpo) }), ip);
  const copia = r.clone();
  return { estado: r.status, j: await copia.json().catch(() => null), r };
}
async function entrar(nombre: string): Promise<Cliente> {
  const clave = await nuevaClave(bd.q, nombre);
  const { r, estado } = await crudo('POST', 'entrar', { origin: SITIO }, { clave });
  assert.equal(estado, 200);
  const galleta = r.headers.get('set-cookie')!;
  for (const t of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', '__Host-']) assert.ok(galleta.includes(t), t);
  const cookie = galleta.split(';')[0];
  const { csrf } = (await crudo('GET', 'sesion', { cookie })).j;
  return { cookie, csrf, clave, pedir: (m, ruta, c, cab = {}) => crudo(m, ruta, { cookie, origin: SITIO, 'x-csrf': csrf, ...cab }, c) };
}
const mcad = (p: Project) => gzipSync(serializeMcad(p));
const llamado = (name: string) => mcad({ ...PORTON, name });
const subir = async (c: Cliente, p: Uint8Array) => { const r = await c.pedir('POST', 'proyectos', p); assert.equal(r.estado, 201, r.j?.error); return r.j.proyecto; };
const enlazar = async (c: Cliente, id: string, dias: number | null = null) => (await c.pedir('POST', `proyectos/${id}/enlaces`, { etiqueta: 'maestro', dias })).j as { token: string; proyecto: any };
const cabeceras = (r: Response) => { const l: string[] = []; r.headers.forEach((v, k) => l.push(`${k}: ${v}`)); return l; };
const ver = (token: string, ruta = 'ver', cab: Record<string, string> = {}) => crudo('GET', ruta, { 'x-enlace': token, ...cab });

test('máximo de 10 proyectos: el 11 se rechaza sin borrar nada y reemplazar no cuenta', async () => {
  const c = await entrar('ana');
  let ultimo: any;
  for (let i = 1; i <= 10; i++) ultimo = await subir(c, llamado(`P${i}`));
  const r = await c.pedir('POST', 'proyectos', llamado('P11'));
  assert.equal(r.estado, 409);
  assert.match(r.j.error, /máximo es 10.*no se ha borrado nada/);
  const rep = await c.pedir('PUT', `proyectos/${ultimo.id}`, llamado('P10 nuevo'));
  assert.equal(rep.estado, 200);
  assert.equal(rep.j.proyecto.nombre, 'P10 nuevo');
  const { proyectos } = (await c.pedir('GET', 'proyectos')).j;
  assert.deepEqual(proyectos.map((p: any) => p.nombre).sort(), ['P1', 'P10 nuevo', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9']);
  assert.equal((await c.pedir('DELETE', `proyectos/${ultimo.id}`)).estado, 200);
  await subir(c, llamado('cabe'));
});

test('subidas simultáneas con 9 proyectos: entra solo una', async () => {
  const c = await entrar('ana');
  for (let i = 1; i <= 9; i++) await subir(c, llamado(`P${i}`));
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => c.pedir('POST', 'proyectos', llamado(`S${i}`))));
  assert.deepEqual(rs.map((r) => r.estado).sort(), [201, 409, 409, 409, 409, 409, 409, 409]);
  assert.equal((await c.pedir('GET', 'proyectos')).j.proyectos.length, 10);
});

test('cada usuario ve y toca solo lo suyo', async () => {
  const a = await entrar('ana'), b = await entrar('beto');
  const p = await subir(a, llamado('de Ana')), e = await enlazar(a, p.id);
  assert.deepEqual((await b.pedir('GET', 'proyectos')).j.proyectos, []);
  for (const [m, ruta, cuerpo] of [
    ['PUT', `proyectos/${p.id}`, llamado('x')], ['DELETE', `proyectos/${p.id}`], ['GET', `proyectos/${p.id}/muros`], ['GET', `proyectos/${p.id}/revision`], ['PUT', `proyectos/${p.id}/notas`, { notas: [] }],
    ['PUT', `proyectos/${p.id}/catalogo`, { items: [] }], ['PUT', `proyectos/${p.id}/texturas/a.png`, TINY_PNG], ['POST', `proyectos/${p.id}/enlaces`, { dias: null }], ['DELETE', `enlaces/${e.proyecto.enlaces[0].id}`],
  ] as [string, string, unknown?][]) assert.equal((await b.pedir(m, ruta, cuerpo)).estado, 404, `${m} ${ruta}`);
  assert.equal((await a.pedir('GET', 'proyectos')).j.proyectos[0].nombre, 'de Ana');
  assert.equal((await ver(e.token)).estado, 200);
});

test('enlace: abre sin sesión; inexistente, mal escrito, caducado y revocado responden igual', async () => {
  const c = await entrar('ana'), p = await subir(c, llamado('Portón'));
  const viva = await enlazar(c, p.id), corta = await enlazar(c, p.id, 1), otra = await enlazar(c, p.id);
  assert.match(viva.token, /^[\w-]{43}$/);
  assert.equal((await bd.q('select count(*)::int as n from enlaces where token_hash = $1', [viva.token]))[0].n, 0, 'en la base solo está el resumen');
  const ok = await ver(viva.token);
  assert.equal(ok.estado, 200);
  assert.equal(ok.j.nombre, 'Portón');
  const etag = ok.r.headers.get('etag')!;
  assert.equal(ok.r.headers.get('cache-control'), 'private, no-cache');
  assert.equal((await ver(viva.token, 'ver', { 'if-none-match': etag })).estado, 304);
  assert.equal((await ver(corta.token)).estado, 200);

  await bd.q("update enlaces set caduca = now() - interval '1 second' where caduca is not null", []);
  const id = (await c.pedir('GET', 'proyectos')).j.proyectos[0].enlaces.at(-1).id;
  assert.equal((await c.pedir('DELETE', `enlaces/${id}`)).estado, 200);
  const malos = [await ver(corta.token), await ver(viva.token), await ver(viva.token, 'ver', { 'if-none-match': etag }), await ver('A'.repeat(43)), await ver('corto'), await crudo('GET', 'ver')];
  for (const m of malos) {
    assert.equal(m.estado, 404);
    assert.deepEqual(m.j, malos[0].j);
    assert.deepEqual(cabeceras(m.r), cabeceras(malos[0].r));
    assert.equal(m.r.headers.get('cache-control'), 'no-store');
  }
  assert.equal((await ver(otra.token)).estado, 200, 'revocar uno no afecta a los demás');
  await c.pedir('DELETE', `proyectos/${p.id}`);
  assert.equal((await ver(otra.token)).estado, 404);
});

/** Proyecto con datos que no deben salir del servidor, en todos los sitios donde podrían estar. */
function conSecretos(): Project {
  const S = 'SECRETO', p = projectWithRoom() as any;
  Object.assign(p, {
    edgePrice: 98765, hardware: [{ id: 'h', name: S, price: 98765, qty: 1 }], cabinets: { [S]: { width: 1, height: 1, depth: 1 } }, cut: { profile: S }, ruta: `C:\\${S}`, autor: S,
    views: [{ id: 'v', name: S, kind: '3d', camera: { position: [0, 0, 0], target: [0, 0, 0] } }], drawings: [{ id: 'd', name: S, plane: 'xz', origin: [0, 0, 0], layers: [], entities: [{ id: 'e1', layer: '0', type: 'text', p: [0, 0], h: 10, s: `REVISA: ${S}` }] }],
    finishes: { H1: { walls: { tex: 'trav', nota: S }, floor: { tex: 'blanco' } } },
  });
  p.materials[0] = { ...p.materials[0], price: 98765, proveedor: S };
  p.materials.push({ ...p.materials[0], id: 'sinusar', name: S });
  p.parts = [{ id: 'p1', name: 'Repisa', group: 'Mueble', size: [800, 18, 300], position: [100, 900, 0], material: p.materials[0].id, edgeBand: 98765, costo: 98765, comentario: S }];
  Object.assign(p.plan, {
    name: `${S}.dxf`, house: { x0: -100, z0: -100, x1: 2100, z1: 1100 }, lines: [[0, 0, 2000, 0], [98765, 0, 98765, 50]],
    texts: [{ x: 10, z: 10, t: `EMITIDO PARA: ${S}`, h: 90 }, { x: 20, z: 20, t: S, h: 90 }],
    panels: [{ w: 2000, h: 2440, tags: ['B05', S], lines: [], texts: [{ x: 0, y: 0, t: S, h: 9 }], openings: [], autor: S }],
    roof: { lines: [[0, 0, 2000, 0]], texts: [{ x: 0, z: 0, t: `DIBUJO: ${S}`, h: 9 }, { x: 0, z: 0, t: 'T01', h: 9 }] },
  });
  p.plan.openings[0] = { ...p.plan.openings[0], tag: S, futura: 'window', wall: S };
  return p;
}

test('el visitante recibe solo la lista blanca', async () => {
  const c = await entrar('ana'), p = await subir(c, mcad(conSecretos())), { token } = await enlazar(c, p.id);
  const { j } = await ver(token), texto = JSON.stringify(j);
  for (const no of ['SECRETO', '98765', 'EMITIDO', 'REVISA', 'DIBUJO', 'price', 'hardware', 'cabinets', 'drawings', 'futura', 'sheetW', 'edges', p.id]) assert.ok(!texto.includes(no), no);
  assert.deepEqual(Object.keys(j).sort(), ['acabados', 'actualizado', 'catalogo', 'materiales', 'nombre', 'notas', 'piezas', 'plano']);
  assert.deepEqual(Object.keys(j.piezas[0]).sort(), ['group', 'id', 'layer', 'material', 'name', 'position', 'size']);
  assert.equal(j.materiales.length, 1);
  assert.deepEqual(j.plano.lines, [[0, 0, 2000, 0]]);
  assert.deepEqual(j.plano.panels[0].tags, ['B05']);
  assert.deepEqual(j.plano.roof, { lines: [[0, 0, 2000, 0]] });
  // el dueño conserva el archivo completo
  const [g] = await bd.q('select contenido from proyectos', []);
  assert.ok(gunzipSync(g.contenido).toString().includes('SECRETO'));
});

test('lo guardado por una versión anterior de la lista blanca se rehace al abrirlo', async () => {
  const c = await entrar('ana'), p = await subir(c, llamado('Portón')), { token } = await enlazar(c, p.id);
  await bd.q('update proyectos set publico = $1, publico_version = 0', [gzipSync('{"viejo":true}')]);
  assert.equal((await ver(token)).j.nombre, 'Portón');
  assert.equal((await bd.q('select publico_version as v from proyectos', []))[0].v, 1);
});

test('texturas: se informa lo que falta, se completan y se sirven solo con el enlace', async () => {
  const c = await entrar('ana'), p = await subir(c, mcad(conSecretos())), { token } = await enlazar(c, p.id), base = `proyectos/${p.id}`;
  assert.deepEqual(p.faltan.sinCatalogo.sort(), ['blanco', 'trav']);
  const cat = await c.pedir('PUT', `${base}/catalogo`, { version: 1, items: [...testCatalog(), { ...testCatalog()[0], id: 'ajena', archivo: 'ajena.png' }] });
  assert.deepEqual(cat.j.proyecto.faltan, { usadas: ['blanco', 'trav'], sinCatalogo: [], archivos: ['trav.png'] });
  assert.equal((await ver(token)).j.catalogo.find((t: any) => t.id === 'trav').archivo, undefined, 'sin imagen se ve lisa');
  assert.equal((await c.pedir('PUT', `${base}/texturas/ajena.png`, TINY_PNG)).estado, 422);
  assert.equal((await c.pedir('PUT', `${base}/texturas/trav.png`, 'esto no es una imagen')).estado, 422);
  assert.equal((await c.pedir('PUT', `${base}/texturas/..%2Ftrav.png`, TINY_PNG)).estado, 422);
  assert.deepEqual((await c.pedir('PUT', `${base}/texturas/trav.png`, TINY_PNG)).j.proyecto.faltan.archivos, []);
  const huella = (await ver(token)).j.catalogo.find((t: any) => t.id === 'trav').archivo;
  const img = await ver(token, `ver/texturas/${huella}`);
  assert.equal(img.estado, 200);
  assert.equal(img.r.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await img.r.arrayBuffer()), TINY_PNG);
  assert.equal((await crudo('GET', `ver/texturas/${huella}`)).estado, 404);
  const rep = await c.pedir('PUT', base, mcad(conSecretos()));
  assert.deepEqual(rep.j.proyecto.faltan.archivos, [], 'reemplazar conserva las texturas');
});

test('notas: se guardan, se publican y se validan', async () => {
  const c = await entrar('ana'), p = await subir(c, mcad(conSecretos())), { token } = await enlazar(c, p.id), base = `proyectos/${p.id}`;
  const rev = (await c.pedir('GET', `${base}/revision`)).j;
  assert.ok(Array.isArray(rev.findings) && Array.isArray(rev.limits));
  const { habitaciones } = (await c.pedir('GET', `${base}/muros`)).j;
  const norte = habitaciones[0].muros.find((m: any) => m.lado === 'norte');
  assert.deepEqual(norte.aberturas, ['D1']);
  const notas = [{ texto: '  Cerámica por definir ', hab: 'H1', muro: norte.clave, porDefinir: true, extra: 'SECRETO' }, { texto: 'General' }];
  assert.equal((await c.pedir('PUT', `${base}/notas`, { notas })).estado, 200);
  const limpias = [{ texto: 'Cerámica por definir', hab: 'H1', muro: norte.clave, porDefinir: true }, { texto: 'General' }];
  assert.deepEqual((await ver(token)).j.notas, limpias);
  await c.pedir('PUT', base, mcad(conSecretos()));
  assert.deepEqual((await ver(token)).j.notas, limpias, 'reemplazar conserva las notas');
  for (const malas of [[{ texto: '' }], [{ texto: 'x'.repeat(201) }], [{ texto: 'x', porDefinir: true }], Array(31).fill({ texto: 'x' }), 'x']) assert.equal((await c.pedir('PUT', `${base}/notas`, { notas: malas })).estado, 422);
});

test('archivos no válidos y topes de tamaño', async () => {
  const c = await entrar('ana');
  const mal = async (cuerpo: unknown, estado: number, re: RegExp) => { const r = await c.pedir('POST', 'proyectos', cuerpo); assert.equal(r.estado, estado, r.j?.error); assert.match(r.j.error, re); };
  await mal('no json', 422, /JSON válido/);
  await mal('{"a":1}', 422, /no es un proyecto/);
  await mal(JSON.stringify({ formato: 'mcad', version: 99, project: PORTON }), 422, /más nueva/);
  await mal(mcad(PORTON).subarray(0, 200), 422, /dañado/);
  await mal(mcad({ ...PORTON, parts: [{ ...PORTON.parts[0], size: [0, 1, 1] }] }), 422, /pieza no válida/);
  await mal(mcad({ ...PORTON, parts: [null as never] }), 422, /pieza no válida/);
  await mal(Buffer.alloc(LIMITES.cuerpo + 1), 413, /demasiado grande/);
  await mal(gzipSync(Buffer.alloc(LIMITES.mcad + 1, 32)), 413, /sin comprimir/);
  assert.equal((await c.pedir('GET', 'proyectos')).j.proyectos.length, 0);

  const p = await subir(c, mcad(conSecretos()));
  await c.pedir('PUT', `proyectos/${p.id}/catalogo`, { items: testCatalog() });
  await bd.q('update usuarios set tope_bytes = null', []); // el tope de una cuenta cualquiera, no el de quien administra
  const usado = (await c.pedir('GET', 'proyectos')).j.proyectos[0].bytes as number;
  const grande = Buffer.concat([TINY_PNG, Buffer.alloc(5000)]);
  app = crearApp(bd, { limites: { ...LIMITES, porProyecto: usado + 3000 } });
  assert.match((await c.pedir('PUT', `proyectos/${p.id}/texturas/trav.png`, grande)).j.error, /pasa de/);
  app = crearApp(bd, { limites: { ...LIMITES, porUsuario: usado + 500 } });
  const lleno = await c.pedir('POST', 'proyectos', llamado('otro'));
  assert.equal(lleno.estado, 413);
  assert.match(lleno.j.error, /No queda espacio/);
  const queda = (await c.pedir('GET', 'proyectos')).j.proyectos;
  assert.equal(queda.length, 1);
  assert.deepEqual(queda[0].faltan.archivos, ['trav.png'], 'lo rechazado no se guardó');
});

test('CSRF: sin ficha, con ficha ajena o desde otro sitio no se escribe', async () => {
  const c = await entrar('ana'), otro = await entrar('beto');
  for (const cab of [{ 'x-csrf': '' }, { 'x-csrf': otro.csrf }, { origin: 'http://malo.local' }, { origin: 'null' }] as Record<string, string>[]) assert.equal((await c.pedir('POST', 'proyectos', llamado('x'), cab)).estado, 403);
  assert.equal((await crudo('POST', 'proyectos', { cookie: c.cookie, 'x-csrf': c.csrf }, llamado('x'))).estado, 403, 'sin Origin');
  assert.equal((await crudo('POST', 'entrar', { origin: 'http://malo.local' }, { clave: c.clave })).estado, 403);
  assert.equal((await c.pedir('GET', 'proyectos')).j.proyectos.length, 0);
});

test('sesión: hace falta para todo, se cierra al salir y al cambiar la clave, y los intentos se limitan', async () => {
  for (const [m, r] of [['GET', 'proyectos'], ['POST', 'proyectos'], ['GET', 'sesion'], ['DELETE', 'enlaces/x'], ['GET', 'nada']]) assert.equal((await crudo(m, r, { origin: SITIO })).estado, 401);
  const c = await entrar('ana');
  assert.equal((await c.pedir('POST', 'salir')).estado, 200);
  assert.equal((await c.pedir('GET', 'proyectos')).estado, 401);
  const d = await entrar('ana');
  const clave = await nuevaClave(bd.q, 'ana');
  assert.equal((await d.pedir('GET', 'proyectos')).estado, 401);
  const malos = await Promise.all(Array.from({ length: 14 }, () => crudo('POST', 'entrar', { origin: SITIO }, { clave: 'A'.repeat(43) }, '2.2.2.2')));
  assert.deepEqual([malos.filter((r) => r.estado === 401).length, malos.filter((r) => r.estado === 429).length], [10, 4]);
  assert.equal((await crudo('POST', 'entrar', { origin: SITIO }, { clave }, '2.2.2.2')).estado, 429);
  assert.equal((await crudo('POST', 'entrar', { origin: SITIO }, { clave }, '3.3.3.3')).estado, 200, 'otra dirección no queda bloqueada');
  await bd.q("update intentos set desde = now() - interval '1 hour'", []);
  assert.equal((await crudo('POST', 'entrar', { origin: SITIO }, { clave }, '2.2.2.2')).estado, 200);
});
