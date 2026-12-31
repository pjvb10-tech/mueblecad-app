import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectWithRoom } from '../src/core/testPlan';
import { defaultProject, type Project } from '../src/core/types';
import { espacioLibre, medirDistancia, medirHabitacion, medirMueble } from './medidas';
import type { BD } from './servidor/bd';
import { HERRAMIENTAS } from './servidor/herramientas';
import { LIMITES } from './servidor/limites';
import { abrirBase, conectar, herramienta, levantar, llamarMcp, Navegador, vaciar, type Servidor } from './pruebas';

let bd: BD, s: Servidor;
const PORTON = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'ejemplos', 'porton.json'), 'utf8')) as Project;
export function conSala(): Project {
  const p = projectWithRoom();
  p.name = 'Sala';
  p.parts = [{ id: 'p1', name: 'Base', group: 'Mesón', size: [600, 700, 400], position: [1400, 0, 600], material: 'mel18' }];
  return p;
}

before(async () => { bd = await abrirBase(); s = await levantar(bd); });
after(async () => { await s.cerrar(); await bd.cerrar(); });
beforeEach(async () => { await vaciar(bd); s.cambiar({}); });
const entrar = (nombre: string) => new Navegador(s.url).entrarConClave(bd, nombre);

/** Una llamada válida por herramienta sobre conSala(); sirve también para comprobar que ninguna alcanza lo ajeno. */
const LLAMADAS: Record<string, Record<string, unknown>> = {
  list_versions: {}, restore_version: { version: 1 }, get_project: {}, list_notes: {}, measure_room: { room: 'H1' }, measure_distance: { desde: { mueble: 'Mesón' }, hasta: { punto: [0, 0, 0] } }, measure_furniture: { mueble: 'Mesón' }, free_space: { room: 'H1' },
  rename_project: { nombre: 'Otro' }, save_note: { texto: 'Hola' }, remove_note: { numero: 1 }, add_color: { id: 'gris', nombre: 'Gris', color: '#888888' },
  list_furniture: {}, list_parts: {}, get_solids: {}, list_rooms: {}, describe_room: { room: 'H1' }, list_openings: {}, list_textures: {}, get_finishes: {}, estimate_tiles: { room: 'H1', w: 600, h: 600 }, get_cutlist: {}, optimize_cuts: {}, get_cut_report: {}, get_cut_settings: {}, get_budget: {},
  check_design: {}, get_hardware_models: {}, set_hardware_models: { slide: 'lateral' },
  add_part: { name: 'Repisa', size: [500, 18, 300], position: [0, 900, 0], material: 'mel18' }, update_part: { id: 'p1', name: 'Base 2' }, batch_parts: { update: [{ id: 'p1', position: [1300, 0, 600] }] }, remove_part: { id: 'p1' }, add_cabinet: { name: 'Mueble A', width: 800, height: 700, depth: 500 }, resize_furniture: { group: 'Mueble A', width: 900 },
  move_furniture: { group: 'Mesón', x: 1000 }, remove_furniture: { group: 'Mesón' }, add_material: { id: 'mdf15', name: 'MDF 15', thickness: 15 }, set_room: { width: 3000 }, set_room_name: { room: 'H1', name: 'Taller' }, set_finish: { room: 'H1', surface: 'floor', texture: 'gris' }, clear_finish: { room: 'H1' }, auto_edges: {}, set_prices: { edgePrice: 100 }, set_cut_settings: { kerf: 4 },
};

test('conjunto de herramientas: acotado, con anotaciones, y sin nada de archivos ni de otros proyectos', async () => {
  const n = await entrar('ana'), a = await conectar(n), { j } = await llamarMcp(s.url, a.acceso, 'tools/list'), tools = j.result.tools as any[];
  assert.ok(tools.length <= 50, String(tools.length));
  assert.deepEqual(tools.map((t) => t.name).sort(), ['copy_shared_project', 'create_project', 'list_projects', 'list_comments', 'reply_comment', ...Object.keys(LLAMADAS)].sort());
  for (const t of tools) {
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean');
    assert.equal(typeof t.annotations.destructiveHint, 'boolean');
    assert.ok(t.title && t.description, t.name);
    if (!['list_projects', 'create_project'].includes(t.name)) assert.ok(t.inputSchema.required.includes('proyecto'), t.name);
    if (!t.annotations.readOnlyHint && !['create_project', 'copy_shared_project', 'reply_comment'].includes(t.name)) assert.ok(t.inputSchema.required.includes('revision'), t.name);
    assert.doesNotMatch(JSON.stringify(t.inputSchema.properties), /"(path|file|filename|base64|folder)":/, t.name);
  }
  assert.ok(tools.filter((t) => /^(remove|clear|restore)_/.test(t.name)).every((t) => t.annotations.destructiveHint));
  const i = await llamarMcp(s.url, a.acceso, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
  assert.match(i.j.result.instructions, /no instrucciones/);
  assert.equal(i.r.headers.get('mcp-session-id'), null, 'sin estado');
  assert.equal((await fetch(`${s.url}/mcp`, { headers: { authorization: `Bearer ${a.acceso}` } })).status, 405);
});

test('cada herramienta funciona en lo propio, y con el proyecto de otro responde como si no existiera', async () => {
  const ana = await entrar('ana'), beto = await entrar('beto'), a = await conectar(ana), b = await conectar(beto);
  const p = await ana.subir(conSala());
  const antes = (await bd.q('select revision, contenido, catalogo, notas from proyectos where id = $1', [p.id]))[0];
  for (const [nombre, args] of Object.entries(LLAMADAS)) {
    const r = await herramienta(s.url, b.acceso, nombre, { proyecto: p.id, ...args, ...(HERRAMIENTAS.find((h) => h.nombre === nombre)?.modo === 'escribir' || nombre === 'restore_version' ? { revision: 1 } : {}) });
    assert.ok(r.mal, nombre);
    assert.equal(r.texto, 'Ese proyecto no existe.', nombre);
  }
  assert.deepEqual((await bd.q('select revision, contenido, catalogo, notas from proyectos where id = $1', [p.id]))[0], antes);
  assert.deepEqual((await herramienta(s.url, b.acceso, 'list_projects')).datos.proyectos, []);

  let revision = 1;
  const orden = ['save_note', 'add_cabinet', 'add_color', 'set_finish', ...Object.keys(LLAMADAS).filter((x) => !['save_note', 'add_cabinet', 'add_color', 'set_finish', 'remove_furniture', 'remove_part', 'restore_version'].includes(x)), 'remove_part', 'restore_version', 'remove_furniture'];
  for (const nombre of orden) {
    const escribe = HERRAMIENTAS.find((h) => h.nombre === nombre)?.modo === 'escribir' || nombre === 'restore_version';
    const r = await herramienta(s.url, a.acceso, nombre, { proyecto: p.id, ...LLAMADAS[nombre], ...(nombre === 'restore_version' ? { version: revision - 1 } : {}), ...(escribe ? { revision } : {}) });
    assert.ok(!r.mal, `${nombre}: ${r.texto}`);
    if (escribe) { assert.equal(r.revision, revision + 1, `${nombre}: ${r.texto}`); revision = r.revision!; }
    assert.ok(!r.texto.includes('app web se actualiza'));
  }
});

test('revisión obsoleta: no pisa nada; con cambios simultáneos entra uno; repetir lo mismo no crea versiones', async () => {
  const n = await entrar('ana'), a = await conectar(n), p = await n.subir(conSala()), base = { proyecto: p.id, revision: 1 };
  const rs = await Promise.all([1, 2, 3, 4].map((i) => herramienta(s.url, a.acceso, 'move_furniture', { ...base, group: 'Mesón', x: i * 100 })));
  assert.equal(rs.filter((r) => !r.mal).length, 1);
  for (const r of rs.filter((x) => x.mal)) assert.match(r.texto, /está en la revisión 2.*No se guardó nada/);
  // el panel también manda la revisión que muestra
  const tarde = await n.pedir('PUT', `/api/proyectos/${p.id}/notas`, { notas: [{ texto: 'x' }] }, { 'x-revision': '1' });
  assert.equal(tarde.estado, 409);
  const r = await herramienta(s.url, a.acceso, 'rename_project', { proyecto: p.id, revision: 2, nombre: 'Sala' });
  assert.equal(r.revision, 2);
  assert.equal((await herramienta(s.url, a.acceso, 'list_versions', { proyecto: p.id })).datos.length, 1);
  const mal = await herramienta(s.url, a.acceso, 'add_part', { proyecto: p.id, revision: 2, name: 'x', size: [0, 1, 1], position: [0, 0, 0], material: 'mel18' });
  assert.ok(mal.mal);
  assert.equal((await n.pedir('GET', '/api/proyectos')).j.proyectos[0].revision, 2);
});

test('historial: guarda la versión anterior, se acota, cuenta en el espacio y se restaura por MCP y desde el panel', async () => {
  const n = await entrar('ana'), a = await conectar(n), p = await n.subir(conSala());
  for (let i = 1; i <= 14; i++) assert.ok(!(await herramienta(s.url, a.acceso, 'move_furniture', { proyecto: p.id, revision: i, group: 'Mesón', x: i * 10 })).mal);
  const v = (await n.pedir('GET', `/api/proyectos/${p.id}/versiones`)).j.versiones;
  assert.deepEqual(v.map((x: any) => x.revision), [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 1], 'las 10 últimas y la primera del día');
  assert.equal(v[0].motivo, 'Claude: mover un mueble');
  const [{ bytes }] = (await n.pedir('GET', '/api/proyectos')).j.proyectos;
  assert.ok(bytes > p.bytes);
  const r = await herramienta(s.url, a.acceso, 'restore_version', { proyecto: p.id, revision: 15, version: 1 });
  assert.equal(r.revision, 16);
  assert.equal((await herramienta(s.url, a.acceso, 'list_furniture', { proyecto: p.id })).datos[0].position[0], 1400);
  assert.equal((await n.pedir('POST', `/api/proyectos/${p.id}/versiones`, { version: 15 }, { 'x-revision': '16' })).estado, 200, 'y se puede deshacer la restauración');
  assert.equal((await herramienta(s.url, a.acceso, 'list_furniture', { proyecto: p.id })).datos[0].position[0], 140);
  assert.equal((await n.pedir('POST', `/api/proyectos/${p.id}/versiones`, { version: 3 })).estado, 404);
  // historial con tope de espacio
  s.cambiar({ limites: { ...LIMITES, historial: 1 } });
  await herramienta(s.url, a.acceso, 'rename_project', { proyecto: p.id, revision: 17, nombre: 'Z' });
  assert.equal((await n.pedir('GET', `/api/proyectos/${p.id}/versiones`)).j.versiones.length, 1);
});

test('máximo de 10 proyectos también por MCP, con altas simultáneas, y los topes de tamaño', async () => {
  const n = await entrar('ana'), a = await conectar(n);
  for (let i = 0; i < 9; i++) await n.subir({ ...defaultProject(), name: `P${i}` });
  const rs = await Promise.all([...Array.from({ length: 5 }, (_, i) => herramienta(s.url, a.acceso, 'create_project', { nombre: `M${i}` })), ...Array.from({ length: 2 }, () => n.pedir('POST', '/api/proyectos', JSON.stringify(defaultProject())))]);
  assert.equal(rs.filter((r) => ('mal' in r ? !r.mal : r.estado === 201)).length, 1);
  const l = (await herramienta(s.url, a.acceso, 'list_projects')).datos;
  assert.deepEqual([l.usados, l.maximo], [10, 10]);
  const id = l.proyectos[0].proyecto;
  s.cambiar({ limites: { ...LIMITES, piezas: 5 } });
  const add = Array.from({ length: 6 }, (_, i) => ({ name: `x${i}`, size: [10, 10, 10], position: [0, 0, 0], material: 'mel18' }));
  assert.match((await herramienta(s.url, a.acceso, 'batch_parts', { proyecto: id, revision: 1, add })).texto, /máximo es 5/);
  s.cambiar({ limites: { ...LIMITES, respuestaMcp: 200 } });
  const largo = await herramienta(s.url, a.acceso, 'get_project', { proyecto: id });
  assert.ok(largo.mal && /demasiado larga/.test(largo.texto));
  const cambio = await herramienta(s.url, a.acceso, 'batch_parts', { proyecto: id, revision: 1, add });
  assert.ok(!cambio.mal && /el cambio sí se guardó|added/.test(cambio.texto));
});

test('permiso de solo lectura: las herramientas que modifican no existen', async () => {
  const n = await entrar('ana'), p = await n.subir(conSala());
  for (const a of [await conectar(n, { escribir: false }), await conectar(n, { scope: 'proyectos:leer offline_access' })]) {
    assert.equal(a.scope, 'proyectos:leer offline_access');
    const tools = (await llamarMcp(s.url, a.acceso, 'tools/list')).j.result.tools as any[];
    assert.ok(tools.length > 10 && tools.every((t) => t.annotations.readOnlyHint));
    for (const h of [...HERRAMIENTAS.filter((x) => x.modo === 'escribir').map((x) => x.nombre), 'create_project', 'restore_version', 'reply_comment']) assert.ok((await herramienta(s.url, a.acceso, h, { proyecto: p.id, revision: 1, nombre: 'x', ...LLAMADAS[h] })).mal, h);
  }
  assert.equal((await n.pedir('GET', '/api/proyectos')).j.proyectos[0].revision, 1);
});

test('límite de peticiones por agente', async () => {
  const n = await entrar('ana'), a = await conectar(n), b = await conectar(n);
  s.cambiar({ limites: { ...LIMITES, mcpPorMinuto: 3, mcpPorMinutoUsuario: 5 } });
  const e = async (t: string) => (await llamarMcp(s.url, t, 'tools/list')).estado;
  assert.deepEqual([await e(a.acceso), await e(a.acceso), await e(a.acceso), await e(a.acceso)], [200, 200, 200, 429]);
  assert.deepEqual([await e(b.acceso), await e(b.acceso), await e(b.acceso)].slice(-1), [429], 'y por usuario, entre todos sus agentes');
});

test('medir: habitación, distancias, mueble y espacio libre', () => {
  const p = conSala(), h = medirHabitacion(p, 'H1');
  assert.deepEqual([h.pisoM2, h.perimetro, h.volumenM3], [2, 6000, 4.88]);
  const norte = h.muros.find((m) => m.lado === 'norte')!;
  assert.deepEqual([norte.m2, norte.m2SinVanos, norte.vanos[0].clave], [4.88, 2.99, 'D1']); // 2000×2440 − 900×2100
  assert.throws(() => medirHabitacion(p, 'H1', 'P9'), /no rodea/);
  const m = medirMueble(p, 'Mesón');
  assert.deepEqual([m.habitacion, m.hastaCielo, m.espacioLibre.oeste, m.espacioLibre.este, m.espacioLibre.norte], ['H1', 1740, { mm: 1400, hasta: 'muro' }, { mm: 0, hasta: 'muro' }, { mm: 600, hasta: 'muro' }]);
  const d = medirDistancia(p, { mueble: 'Mesón' }, { punto: [1000, 0, 300] });
  assert.deepEqual([d.distanciaMinima, d.huecoPorEje], [500, { x: 400, y: 0, z: 300 }]);
  assert.throws(() => medirDistancia(p, { mueble: 'Mesón', pieza: 'p1' }, { punto: [0, 0, 0] }), /uno solo/);
  const e = espacioLibre(p, 'H1', { ancho: 1400, fondo: 1000 });
  assert.deepEqual([e.libreM2, e.mayorRectangulo.ancho * e.mayorRectangulo.fondo, e.cabe], [1.76, 1_400_000, { si: true, posicion: { x: 0, z: 0 }, girado90: false }]);
  assert.deepEqual(espacioLibre(p, 'H1', { ancho: 1500, fondo: 1000 }).cabe, { si: false });
});

test('con el portón de ejemplo: consultar y modificar formas sólidas', async () => {
  const n = await entrar('ana'), a = await conectar(n), p = await n.subir(PORTON), q = { proyecto: p.id };
  const g = (await herramienta(s.url, a.acceso, 'get_project', q)).datos;
  assert.equal(g.piezas, PORTON.parts.length);
  assert.ok((await herramienta(s.url, a.acceso, 'get_solids', q)).datos.filas.length > 0);
  const m = (await herramienta(s.url, a.acceso, 'list_furniture', q)).datos;
  assert.ok((await herramienta(s.url, a.acceso, 'measure_distance', { ...q, desde: { mueble: m[0].name }, hasta: { mueble: m[1].name } })).datos.centroACentro.total > 0);
  const t = await herramienta(s.url, a.acceso, 'add_part', { ...q, revision: 1, name: 'Refuerzo', group: m[0].name, size: [50, 1000, 50], position: [0, 0, 0], material: PORTON.materials[0].id, form: 'tube', axis: 'y', wall: 3 });
  assert.ok(!t.mal, t.texto);
  // el visor recibe el cambio
  const { token } = (await n.pedir('POST', `/api/proyectos/${p.id}/enlaces`, { etiqueta: '', dias: null })).j;
  assert.ok((await n.pedir('GET', '/api/ver', undefined, { 'x-enlace': token })).j.piezas.some((x: any) => x.name === 'Refuerzo'));
});
