import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { testCatalog, TINY_PNG, projectWithRoom } from '../src/core/testPlan';
import type { BD } from './servidor/bd';
import { HERRAMIENTAS } from './servidor/herramientas';
import { abrirBase, conectar, googleSimulado, herramienta, levantar, Navegador, vaciar, type GoogleSimulado, type Servidor } from './pruebas';

let bd: BD, s: Servidor, g: GoogleSimulado, duena: Navegador, invitado: Navegador;
before(async () => { bd = await abrirBase(); g = await googleSimulado(); s = await levantar(bd); });
after(async () => { await s.cerrar(); await g.cerrar(); await bd.cerrar(); });
beforeEach(async () => {
  await vaciar(bd); s.cambiar({ google: g.config, registro: 'abierto' });
  duena = await new Navegador(s.url).entrarConClave(bd, 'ana');
  invitado = await new Navegador(s.url).entrarConClave(bd, 'beto');
});

const S = 'SECRETO';
/** Proyecto con datos que no deben salir, en precios, cortes, herrajes, dibujos y textos del plano. */
function conSecretos() {
  const p = projectWithRoom() as any;
  Object.assign(p, {
    name: 'Casa de prueba', edgePrice: 98765, hardware: [{ id: 'h', name: S, price: 98765, qty: 1 }], cabinets: { Mesón: { width: 98765, height: 1, depth: 1, material: S } }, cut: { profile: S, materials: { mel18: { sheets: [{ id: 's', name: S, w: 98765, h: 98765 }] } } }, autor: S,
    drawings: [{ id: 'd', name: S, plane: 'xz', origin: [0, 0, 0], layers: [], entities: [] }], views: [{ id: 'v', name: S, kind: '3d', camera: { position: [0, 0, 0], target: [0, 0, 0] } }], finishes: { H1: { walls: { tex: 'trav' }, floor: { tex: 'blanco' } } },
  });
  p.materials = p.materials.map((m: any) => ({ ...m, price: 98765, sheetW: 98765, proveedor: S }));
  p.parts = [{ id: 'p1', name: 'Base', group: 'Mesón', size: [600, 700, 400], position: [1400, 0, 600], material: 'mel18', comentario: S, edgeBand: 98765 }];
  p.plan = { ...p.plan, name: `${S}.dxf`, texts: [{ x: 1, z: 1, t: `EMITIDO PARA: ${S}`, h: 9 }], roof: { lines: [[0, 0, 1, 1]], texts: [{ x: 0, z: 0, t: S, h: 9 }] } };
  p.plan.openings[0] = { ...p.plan.openings[0], tag: S, wall: S };
  return p;
}
async function preparar(copia: boolean, dias: number | null = null) {
  const p = await duena.subir(conSecretos()), base = `/api/proyectos/${p.id}`;
  await duena.pedir('PUT', `${base}/catalogo`, { items: testCatalog() });
  await duena.pedir('PUT', `${base}/texturas/trav.png`, TINY_PNG);
  const { token } = (await duena.pedir('POST', `${base}/enlaces`, { etiqueta: 'x', dias, copia })).j;
  return { id: p.id as string, token: token as string, enlace: (await duena.pedir('GET', '/api/proyectos')).j.proyectos[0].enlaces[0].id as string };
}
const agregar = (n: Navegador, token: string) => n.pedir('POST', '/api/compartidos', {}, { 'x-enlace': token });
const foto = async (id: string) => JSON.stringify((await bd.q('select revision, contenido, catalogo, notas, actualizado from proyectos where id = $1', [id]))[0]);

const ARGS: Record<string, Record<string, unknown>> = { measure_room: { room: 'H1' }, measure_distance: { desde: { mueble: 'Mesón' }, hasta: { vano: 'D1' } }, measure_furniture: { mueble: 'Mesón' }, free_space: { room: 'H1' }, describe_room: { room: 'H1' }, estimate_tiles: { room: 'H1' } };
const ESCRIBIR: Record<string, Record<string, unknown>> = {
  rename_project: { nombre: 'x' }, save_note: { texto: 'x' }, remove_note: { numero: 1 }, add_color: { id: 'x', nombre: 'x', color: '#000000' }, add_part: { name: 'x', size: [1, 1, 1], position: [0, 0, 0], material: 'mel18' }, update_part: { id: 'p1', name: 'x' }, batch_parts: { remove: ['p1'] }, remove_part: { id: 'p1' },
  add_cabinet: { width: 1, height: 1, depth: 1 }, resize_furniture: { group: 'Mesón' }, move_furniture: { group: 'Mesón', x: 0 }, remove_furniture: { group: 'Mesón' }, add_material: { id: 'x', name: 'x', thickness: 1 }, set_room: {}, set_room_name: { room: 'H1', name: 'x' }, set_finish: { room: 'H1', surface: 'floor', texture: 'blanco' }, clear_finish: { room: 'H1' }, auto_edges: {}, set_prices: {}, set_cut_settings: {},
};

test('el invitado ve solo la versión filtrada, con todas las herramientas; no puede modificar y el original queda intacto', async () => {
  const x = await preparar(false), antes = await foto(x.id);
  assert.equal((await agregar(invitado, x.token)).estado, 201);
  assert.equal((await agregar(duena, x.token)).estado, 409, 'la dueña ya lo tiene');
  const a = await conectar(invitado), l = (await herramienta(s.url, a.acceso, 'list_projects')).datos;
  assert.deepEqual([l.proyectos, l.usados], [[], 0]);
  assert.deepEqual(l.compartidosConmigo.map((c: any) => [c.proyecto, c.nombre, c.permite]), [[x.enlace, 'Casa de prueba', 'solo ver']]);
  for (const h of HERRAMIENTAS) {
    const r = await herramienta(s.url, a.acceso, h.nombre, { proyecto: x.enlace, ...(h.modo === 'escribir' ? { revision: 1, ...ESCRIBIR[h.nombre] } : ARGS[h.nombre]) });
    assert.equal(!r.mal, h.modo === 'leer' && !!h.compartidos, `${h.nombre}: ${r.texto}`);
    for (const no of [S, '98765', 'EMITIDO', x.id]) assert.ok(!r.texto.includes(no), `${h.nombre} dejó salir ${no}`);
    if (r.mal) assert.match(r.texto, /solo se puede consultar|No disponible en un proyecto compartido/, h.nombre);
    // con el id verdadero del proyecto tampoco se llega
    assert.equal((await herramienta(s.url, a.acceso, h.nombre, { proyecto: x.id, ...(h.modo === 'escribir' ? { revision: 1, ...ESCRIBIR[h.nombre] } : ARGS[h.nombre]) })).texto, 'Ese proyecto no existe.', h.nombre);
    if (HERRAMIENTAS.indexOf(h) % 20 === 19) await bd.q('delete from intentos', []); // aquí no se prueba el límite de uso
  }
  for (const n of ['restore_version', 'list_versions']) assert.ok((await herramienta(s.url, a.acceso, n, { proyecto: x.enlace, revision: 1, version: 1 })).mal);
  assert.match((await herramienta(s.url, a.acceso, 'copy_shared_project', { proyecto: x.enlace })).texto, /«Solo ver»: no se puede copiar/);
  assert.equal((await invitado.pedir('POST', `/api/compartidos/${x.enlace}/copia`, {})).estado, 403);
  assert.equal(await foto(x.id), antes);
  assert.equal((await herramienta(s.url, a.acceso, 'measure_room', { proyecto: x.enlace, room: 'H1' })).datos.pisoM2, 2);
});

test('nadie más alcanza lo compartido, ni por el panel ni con ids ajenos', async () => {
  const x = await preparar(true);
  await agregar(invitado, x.token);
  const otra = await new Navegador(s.url).entrarConClave(bd, 'carla'), a = await conectar(otra);
  assert.deepEqual((await otra.pedir('GET', '/api/compartidos')).j.compartidos, []);
  for (const [m, r] of [['GET', `/api/compartidos/${x.enlace}/ver`], ['POST', `/api/compartidos/${x.enlace}/copia`], ['GET', `/api/proyectos/${x.id}/ver`]]) assert.equal((await otra.pedir(m, r, m === 'POST' ? {} : undefined)).estado, 404, r);
  assert.equal((await herramienta(s.url, a.acceso, 'get_project', { proyecto: x.enlace })).texto, 'Ese proyecto no existe.');
  assert.equal((await herramienta(s.url, a.acceso, 'copy_shared_project', { proyecto: x.enlace })).texto, 'Ese proyecto no existe.');
  // el invitado lo ve por su cuenta, igual que por el enlace, y no alcanza las rutas de la dueña
  const v = await invitado.pedir('GET', `/api/compartidos/${x.enlace}/ver`), p = await invitado.pedir('GET', '/api/ver', undefined, { 'x-enlace': x.token });
  assert.deepEqual(v.j, p.j);
  assert.equal(p.r.headers.get('x-copia'), '1');
  const huella = v.j.catalogo.find((c: any) => c.archivo).archivo;
  assert.equal((await invitado.pedir('GET', `/api/compartidos/${x.enlace}/ver/${huella}`)).estado, 200);
  for (const [m, r, c] of [['PUT', `/api/proyectos/${x.id}/notas`, { notas: [] }], ['PUT', `/api/proyectos/${x.enlace}/notas`, { notas: [] }], ['DELETE', `/api/proyectos/${x.id}`], ['GET', `/api/proyectos/${x.id}/versiones`], ['DELETE', `/api/enlaces/${x.enlace}`]] as const) assert.equal((await invitado.pedir(m, r, c)).estado, 404, `${m} ${r}`);
  assert.equal((await duena.pedir('GET', `/api/proyectos/${x.id}/ver`)).estado, 200);
});

test('copiar: desde la versión filtrada, editable, con sus texturas, cuenta en el tope y no toca el original', async () => {
  const x = await preparar(true), antes = await foto(x.id);
  await agregar(invitado, x.token);
  const a = await conectar(invitado), r = await herramienta(s.url, a.acceso, 'copy_shared_project', { proyecto: x.enlace, nombre: 'Mi versión' }), id = r.datos.proyecto;
  assert.ok(!r.mal, r.texto);
  assert.ok(!(await herramienta(s.url, a.acceso, 'move_furniture', { proyecto: id, revision: 1, group: 'Mesón', x: 100 })).mal);
  const mia = (await invitado.pedir('GET', '/api/proyectos')).j.proyectos[0];
  assert.deepEqual([mia.nombre, mia.faltan.archivos, mia.faltan.sinCatalogo], ['Mi versión', [], []]);
  const { gunzipSync } = await import('node:zlib');
  const todo = gunzipSync((await bd.q('select contenido from proyectos where id = $1', [id]))[0].contenido).toString() + JSON.stringify(await bd.q('select nombre, catalogo, notas, faltan from proyectos where id = $1', [id]));
  for (const no of [S, '98765', 'EMITIDO']) assert.ok(!todo.includes(no), no);
  assert.ok((await invitado.pedir('GET', `/api/proyectos/${id}/ver`)).j.catalogo.some((c: any) => c.archivo), 'conserva la imagen');
  assert.equal(await foto(x.id), antes);
  for (let i = 0; i < 8; i++) assert.equal((await invitado.pedir('POST', `/api/compartidos/${x.enlace}/copia`, {})).estado, 201);
  const rs = await Promise.all([1, 2, 3].map(() => invitado.pedir('POST', `/api/compartidos/${x.enlace}/copia`, {})));
  assert.deepEqual(rs.map((y) => y.estado).sort(), [201, 409, 409]);
});

test('revocar, vencer o suspender a la dueña corta el acceso al instante, también al agente ya conectado; las copias quedan', async () => {
  const x = await preparar(true);
  await agregar(invitado, x.token);
  const a = await conectar(invitado), ve = async () => !(await herramienta(s.url, a.acceso, 'list_furniture', { proyecto: x.enlace })).mal && (await invitado.pedir('GET', `/api/compartidos/${x.enlace}/ver`)).estado === 200;
  assert.ok(await ve());
  assert.equal((await invitado.pedir('POST', `/api/compartidos/${x.enlace}/copia`, {})).estado, 201);
  await bd.q("update usuarios set suspendido = now() where nombre = 'ana'", []);
  assert.ok(!await ve());
  assert.equal((await new Navegador(s.url).pedir('GET', '/api/ver', undefined, { 'x-enlace': x.token })).estado, 404);
  await bd.q('update usuarios set suspendido = null', []);
  await bd.q("update enlaces set caduca = now() - interval '1 second'", []);
  assert.ok(!await ve());
  await bd.q('update enlaces set caduca = null', []);
  assert.ok(await ve());
  assert.equal((await duena.pedir('DELETE', `/api/enlaces/${x.enlace}`)).estado, 200);
  assert.ok(!await ve());
  assert.deepEqual((await herramienta(s.url, a.acceso, 'list_projects')).datos.compartidosConmigo, []);
  assert.match((await herramienta(s.url, a.acceso, 'copy_shared_project', { proyecto: x.enlace })).texto, /no existe/);
  assert.equal((await agregar(invitado, x.token)).estado, 404);
  assert.equal((await invitado.pedir('GET', '/api/proyectos')).j.proyectos.length, 1, 'la copia permanece');
});

test('entrar con Google desde el visor: el proyecto queda en la cuenta nueva y el secreto del enlace no viaja a Google ni queda guardado', async () => {
  const x = await preparar(false), v = new Navegador(s.url);
  const { j, r } = await v.pedir('POST', '/api/google/iniciar', {}, { 'x-enlace': x.token });
  assert.ok(!JSON.stringify([j, r.headers.getSetCookie(), await bd.q('select * from google_flujos', [])]).includes(x.token));
  const vuelta = new URL(g.aceptar(j.url, { sub: '900', email: 'nueva@ejemplo.test' })), fin = await v.pedir('GET', vuelta.pathname + vuelta.search);
  assert.ok(!fin.texto.includes(x.token));
  assert.match(v.aviso, /«Casa de prueba» está en Compartidos conmigo/);
  await v.sesion();
  assert.deepEqual((await v.pedir('GET', '/api/compartidos')).j.compartidos.map((c: any) => [c.id, c.copia]), [[x.enlace, false]]);
  // si se revoca mientras la persona está en Google, entra pero sin el proyecto
  const w = new Navegador(s.url), i = await w.pedir('POST', '/api/google/iniciar', {}, { 'x-enlace': x.token });
  await duena.pedir('DELETE', `/api/enlaces/${x.enlace}`);
  const u = new URL(g.aceptar(i.j.url, { sub: '901', email: 'otra@ejemplo.test' }));
  await w.pedir('GET', u.pathname + u.search);
  assert.match(w.aviso, /no está disponible/);
  await w.sesion();
  assert.deepEqual((await w.pedir('GET', '/api/compartidos')).j.compartidos, []);
  assert.equal((await w.pedir('POST', '/api/google/iniciar', {}, { 'x-enlace': x.token })).estado, 404);
});
