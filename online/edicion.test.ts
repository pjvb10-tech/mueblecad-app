import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { duplicateFurniture, hasManualEdits, renameFurniture } from '../src/core/furnitureEdit';
import { addCabinet, groupOf, rebuildCabinet } from '../src/core/furniture';
import { parseMcad } from '../src/core/mcad';
import { defaultProject, type Project } from '../src/core/types';
import { aplicarParche, copiar, diferencia, firma, fusionar, vacio } from './parche';
import { abrirBase, conectar, herramienta, levantar, Navegador, vaciar, type Servidor } from './pruebas';
import type { BD } from './servidor/bd';
import { MOTIVO } from './servidor/edicion';
import { LIMITES } from './servidor/limites';
import { Edicion, ESPERA, REINTENTO, TOPE, type Leido, type Servicio } from './web/edicion';
import { operar, regenerar } from './web/operaciones';

const base = (): Project => { const p = { ...defaultProject(), name: 'Closet', room: { width: 3000, depth: 2000, height: 2400, wall: 100 } }; addCabinet(p, { name: 'A', width: 600, height: 700, depth: 500, drawers: 2, backMaterial: 'mdf3' }); addCabinet(p, { name: 'B', width: 800, height: 700, depth: 500, x: 1000, shelves: 1 }); return p; };
const mover = (g: string, x: number) => (p: Project) => operar(p, 'move_furniture', { group: g, x });
const enX = (p: Project, g: string) => Math.min(...p.parts.filter((q) => groupOf(q) === g).map((q) => q.position[0]));
const sinOrden = (p: Project) => firma({ ...p, parts: [...p.parts].sort((a, b) => (a.id < b.id ? -1 : 1)) });

// --- sin servidor ------------------------------------------------------------------------------------------

test('la diferencia lleva solo lo que cambió, y aplicarla en los dos sentidos da lo mismo', () => {
  const a = base(), b = copiar(a);
  operar(b, 'add_part', { name: 'suelta', group: 'Suelta', size: [10, 10, 10], position: [0, 0, 0], material: 'mel18' });
  mover('A', 40)(b); operar(b, 'remove_furniture', { group: 'B' }); b.name = 'Otro'; b.room = undefined;
  const d = diferencia(a, b);
  assert.deepEqual(Object.keys(Object.values(d.cambiadas!)[0]), ['position'], 'de una pieza movida viaja solo la posición');
  assert.equal(d.espacio, null); assert.equal(d.muebles!.B, null); assert.equal(d.nuevas!.length, 1);
  const ida = copiar(a); aplicarParche(ida, JSON.parse(JSON.stringify(d)));
  assert.equal(sinOrden(ida), sinOrden(b));
  const vuelta = copiar(b); aplicarParche(vuelta, JSON.parse(JSON.stringify(diferencia(b, a))));
  assert.equal(sinOrden(vuelta), sinOrden(a));
  assert.ok(vacio(diferencia(a, copiar(a))));
  assert.equal(firma(a), firma(base()), 'el original no se tocó');
  assert.throws(() => aplicarParche(copiar(a), { cambiadas: { nada: { name: 'x' } } }), /ya no existe/);
  assert.throws(() => aplicarParche(copiar(a), JSON.parse('{"muebles":{"__proto__":{"width":1}}}')), /no es válido/);
});

test('fusionar: cada mueble lo manda quien lo cambió; lo que cambiaron los dos se avisa y no se decide solo', () => {
  const b = base(), mio = copiar(b), otro = copiar(b);
  mover('A', 40)(mio); mover('B', 1500)(otro); mio.name = 'Mío';
  let f = fusionar(b, mio, otro);
  assert.deepEqual([f.choques, enX(f.proyecto, 'A'), enX(f.proyecto, 'B'), f.proyecto.name], [[], 40, 1500, 'Mío']);
  // los dos agregan piezas: los números que les tocan son los mismos
  addCabinet(mio, { name: 'Nuevo mío', width: 300, height: 300, depth: 300 }); addCabinet(otro, { name: 'Nuevo otro', width: 400, height: 300, depth: 300 });
  f = fusionar(b, mio, otro);
  assert.deepEqual(f.choques, []);
  assert.equal(new Set(f.proyecto.parts.map((p) => p.id)).size, f.proyecto.parts.length, 'ningún número repetido');
  for (const g of ['Nuevo mío', 'Nuevo otro']) assert.equal(f.proyecto.parts.filter((p) => groupOf(p) === g).length, 4);
  // el mismo mueble
  mover('A', 90)(otro);
  f = fusionar(b, mio, otro);
  assert.deepEqual([f.choques, enX(f.proyecto, 'A')], [['«A»'], 90]);
  assert.equal(enX(fusionar(b, mio, otro, true).proyecto, 'A'), 40);
  // borrado en un lado y cambiado en el otro
  const borrado = copiar(b); operar(borrado, 'remove_furniture', { group: 'A' });
  assert.deepEqual(fusionar(b, mio, borrado).choques, ['«A»']);
  assert.equal(enX(fusionar(b, mio, borrado, true).proyecto, 'A'), 40);
  assert.deepEqual(fusionar(b, borrado, copiar(borrado)).choques, [], 'el mismo cambio en los dos no choca');
});

test('muebles: renombrar, duplicar y reconocer piezas cambiadas a mano', () => {
  const p = base();
  assert.equal(hasManualEdits(p, 'A'), false);
  assert.throws(() => renameFurniture(p, 'A', ' B '), /Ya hay un mueble/);
  assert.throws(() => renameFurniture(p, 'A', ' '), /Escribe un nombre/);
  renameFurniture(p, 'A', 'Cajonera');
  assert.ok(p.cabinets!.Cajonera && !p.cabinets!.A && p.parts.some((q) => q.name === 'Cajonera cajón 1 frente'));
  assert.equal(hasManualEdits(p, 'Cajonera'), false, 'cambiar el nombre no es editar sus piezas');
  assert.equal(duplicateFurniture(p, 'Cajonera'), 'Cajonera copia'); assert.equal(duplicateFurniture(p, 'Cajonera'), 'Cajonera copia 2');
  assert.equal(enX(p, 'Cajonera copia'), 600);
  assert.ok(rebuildCabinet(p, 'Cajonera copia', { width: 500 }), 'la copia también se regenera');
  assert.equal(new Set(p.parts.map((q) => q.id)).size, p.parts.length);
  operar(p, 'update_part', { id: p.parts.find((q) => groupOf(q) === 'Cajonera')!.id, size: [18, 650, 497] });
  assert.equal(hasManualEdits(p, 'Cajonera'), true);
  // regenerar puede quitar el fondo, y habla en palabras de la página
  regenerar(p, 'B', { backMaterial: undefined, base: { kind: 'zocalo', height: 100 } });
  assert.equal(p.cabinets!.B.height, 800, 'la caja conserva su alto al agregar la base');
  assert.throws(() => regenerar(p, 'B', { width: -1 }), /ancho debe ser/);
});

/** Reloj a mano y servidor en memoria. */
function banco(p = base()) {
  let t = 0, n = 0; const citas = new Map<number, { t: number; f: () => void }>();
  const reloj = { ahora: () => t, en: (ms: number, f: () => void) => { citas.set(++n, { t: t + ms, f }); return n; }, quitar: (id: unknown) => void citas.delete(id as number) };
  const srv = { rev: 1, p, envios: [] as { revision: number; ultimo: boolean }[], falla: null as null | number | 'antes' | 'despues' };
  const s: Servicio = {
    async leer(): Promise<Leido> { if (srv.falla === 'antes') throw new Error('sin red'); return { proyecto: JSON.parse(JSON.stringify(srv.p)), revision: srv.rev, huella: `h${srv.rev}` }; },
    async guardar(d, ultimo) {
      if (srv.falla === 'antes') throw new Error('sin red');
      if (typeof srv.falla === 'number') return { estado: srv.falla, error: 'No se pudo.' };
      srv.envios.push({ revision: d.revision, ultimo });
      if (d.revision !== srv.rev) return { estado: 409 };
      const x = copiar(srv.p); aplicarParche(x, JSON.parse(JSON.stringify(d.cambios))); srv.p = x; srv.rev++;
      if (srv.falla === 'despues') throw new Error('se perdió la respuesta');
      return { estado: 200, revision: srv.rev, huella: `h${srv.rev}` };
    },
  };
  const ajenos: boolean[] = [];
  const e = new Edicion({ proyecto: JSON.parse(JSON.stringify(p)), revision: 1, huella: 'h1' }, s, { reloj, alCambiar: (x) => ajenos.push(x), alEstado: () => {}, alGuardar: () => {} });
  const quieto = async () => { for (let i = 0; i < 30; i++) await null; };
  /** Pasa el tiempo, cumpliendo cada cita en su momento. */
  const pasar = async (ms: number) => { const fin = t + ms; for (;;) { const x = [...citas].filter(([, c]) => c.t <= fin).sort((a, b) => a[1].t - b[1].t)[0]; if (!x) break; citas.delete(x[0]); t = Math.max(t, x[1].t); x[1].f(); await quieto(); } t = fin; await quieto(); };
  const otro = (f: (p: Project) => unknown) => { const x = copiar(srv.p); f(x); srv.p = x; srv.rev++; };
  return { e, srv, pasar, quieto, otro, ajenos };
}

test('guardado: los cambios seguidos salen juntos, y si no se para de editar sale igual cada pocos segundos', async () => {
  const { e, srv, pasar } = banco();
  for (let i = 1; i <= 5; i++) { e.hacer('mover', mover('A', i * 10)); await pasar(ESPERA / 2); }
  assert.equal(srv.envios.length, 0); assert.equal(e.estado, 'pendiente');
  await pasar(ESPERA);
  assert.deepEqual([srv.envios.length, e.estado, e.pendiente, enX(srv.p, 'A')], [1, 'guardado', false, 50]);
  for (let i = 0; i < 20; i++) { e.hacer('mover', mover('A', 100 + i)); await pasar(ESPERA - 200); }
  assert.ok(srv.envios.length >= 2 && srv.envios.length <= 2 + (20 * ESPERA) / TOPE, String(srv.envios.length));
  await pasar(ESPERA); assert.equal(enX(srv.p, 'A'), 119);
  e.hacer('nada', mover('A', 119)); assert.equal(e.pendiente, false, 'lo que no cambia nada no se guarda ni se deshace');
});

test('deshacer y rehacer, antes y después de guardar; no pisa lo que otro cambió después', async () => {
  const { e, srv, pasar, otro } = banco(), antes = sinOrden(e.proyecto);
  e.hacer('mover A', mover('A', 50)); e.hacer('quitar B', (p) => operar(p, 'remove_furniture', { group: 'B' }));
  await pasar(ESPERA);
  assert.equal(e.deshacer(), 'quitar B'); assert.equal(e.deshacer(), 'mover A'); assert.equal(e.deshacer(), '');
  assert.equal(sinOrden(e.proyecto), antes);
  await pasar(ESPERA); assert.equal(sinOrden(srv.p), antes, 'deshacer también se guarda');
  assert.equal(e.rehacer(), 'mover A'); assert.equal(e.puedeRehacer, 'quitar B');
  e.hacer('mover B', mover('B', 1200)); assert.equal(e.puedeRehacer, null);
  await pasar(ESPERA);
  otro(mover('B', 1300)); await e.llegar('x');
  assert.throws(() => e.deshacer(), /cambió después/); assert.equal(enX(e.proyecto, 'B'), 1300);
  assert.equal(e.deshacer(), 'mover A', 'lo anterior, en otro mueble, sí se puede');
});

test('otro guardó entretanto: se juntan los dos trabajos sin perder ninguno', async () => {
  const { e, srv, pasar, otro, ajenos } = banco();
  otro(mover('B', 1500));
  e.hacer('mover A', mover('A', 70));
  await pasar(ESPERA); // 409, se lee lo del otro y se junta
  assert.ok(ajenos.includes(true)); assert.equal(e.estado, 'pendiente');
  await pasar(ESPERA);
  assert.deepEqual([e.estado, enX(srv.p, 'A'), enX(srv.p, 'B'), enX(e.proyecto, 'B')], ['guardado', 70, 1500, 1500]);
});

test('choque: no se guarda ni se pisa nada hasta que la persona elige', async () => {
  for (const con of ['mio', 'otro'] as const) {
    const { e, srv, pasar, otro } = banco();
    otro(mover('A', 200));
    e.hacer('mover A', mover('A', 70)); e.hacer('mover B', mover('B', 1111));
    await pasar(ESPERA);
    assert.deepEqual([e.estado, e.detalle, enX(srv.p, 'A'), enX(e.proyecto, 'A')], ['conflicto', '«A»', 200, 70]);
    e.hacer('nombre', (p) => { p.name = 'Sigo editando'; });
    await pasar(REINTENTO * 3);
    assert.equal(enX(srv.p, 'A'), 200);
    e.resolver(con); await pasar(ESPERA);
    assert.deepEqual([e.estado, enX(srv.p, 'A'), enX(srv.p, 'B'), srv.p.name], ['guardado', con === 'mio' ? 70 : 200, 1111, 'Sigo editando']);
  }
});

test('sin conexión: se conserva todo, reintenta solo, y una respuesta perdida no choca consigo misma', async () => {
  const { e, srv, pasar } = banco();
  srv.falla = 'antes';
  e.hacer('mover A', mover('A', 70)); await pasar(ESPERA);
  assert.equal(e.estado, 'desconectado'); assert.ok(e.pendiente);
  e.hacer('mover B', mover('B', 1111));
  srv.falla = null; await pasar(REINTENTO * 2);
  assert.deepEqual([e.estado, enX(srv.p, 'A'), enX(srv.p, 'B')], ['guardado', 70, 1111]);
  srv.falla = 'despues'; e.hacer('mover A', mover('A', 80)); await pasar(ESPERA);
  assert.equal(e.estado, 'desconectado'); const rev = srv.rev;
  srv.falla = null; await e.guardar(); await pasar(0);
  assert.deepEqual([e.estado, e.pendiente, srv.rev], ['guardado', false, rev]);
  srv.falla = 401; e.hacer('mover A', mover('A', 90)); await pasar(ESPERA); assert.equal(e.estado, 'sesion'); assert.equal(enX(e.proyecto, 'A'), 90);
  srv.falla = 422; await e.guardar(); assert.equal(e.estado, 'rechazado'); await pasar(REINTENTO * 5); assert.equal(e.estado, 'rechazado', 'un cambio rechazado no se reintenta solo');
  e.descartar(); assert.equal(enX(e.proyecto, 'A'), 80);
});

// --- contra el servidor ---------------------------------------------------------------------------------------

let bd: BD, s: Servidor;
before(async () => { bd = await abrirBase(); s = await levantar(bd); });
after(async () => { await s.cerrar(); await bd.cerrar(); });
beforeEach(async () => { await vaciar(bd); s.cambiar({}); });
const entrar = (nombre: string) => new Navegador(s.url).entrarConClave(bd, nombre);
const abrir = async (n: Navegador, id: string) => { const r = await n.pedir('GET', `/api/proyectos/${id}/edicion`); return { ...r, revision: Number(r.r.headers.get('x-revision')), huella: r.r.headers.get('x-huella'), proyecto: r.estado === 200 ? parseMcad(r.texto) : null! }; };
const guardar = (n: Navegador, id: string, revision: number, cambios: unknown) => n.pedir('POST', `/api/proyectos/${id}/edicion`, { revision, cambios });

test('solo edita quien es dueño: ni con enlace, ni desde «Compartidos conmigo», ni sin ficha o desde otro sitio', async () => {
  const ana = await entrar('ana'), luis = await entrar('luis'), p = await ana.subir(base()), ruta = `/api/proyectos/${p.id}/edicion`, cambio = { revision: 1, cambios: { nombre: 'Robado' } };
  const { token } = (await ana.pedir('POST', `/api/proyectos/${p.id}/enlaces`, { etiqueta: 'x', dias: null, copia: true })).j;
  assert.equal((await luis.pedir('POST', '/api/compartidos', {}, { 'x-enlace': token })).estado, 201);
  const [c] = (await luis.pedir('GET', '/api/compartidos')).j.compartidos, nadie = new Navegador(s.url);
  for (const [n, r, cab] of [[luis, ruta, {}], [luis, `/api/compartidos/${c.id}/edicion`, {}], [luis, `/api/proyectos/${c.id}/edicion`, {}], [luis, ruta, { 'x-enlace': token }], [nadie, ruta, { 'x-enlace': token }], [nadie, '/api/ver/edicion', { 'x-enlace': token }]] as [Navegador, string, Record<string, string>][]) {
    assert.ok([401, 404].includes((await n.pedir('GET', r, undefined, cab)).estado), r);
    assert.ok([401, 404].includes((await n.pedir('POST', r, cambio, cab)).estado), r);
  }
  assert.equal((await ana.pedir('POST', ruta, cambio, { 'x-csrf': 'x' })).estado, 403);
  assert.equal((await ana.pedir('POST', ruta, cambio, { origin: 'https://otro.test' })).estado, 403);
  assert.equal((await abrir(ana, p.id)).proyecto.name, 'Closet');
});

test('guardar: aplica la diferencia, valida como al subir un archivo y no guarda nada si la revisión es otra', async () => {
  const ana = await entrar('ana'), { id } = await ana.subir(base()), a = await abrir(ana, id), b = copiar(a.proyecto);
  assert.equal(a.revision, 1);
  mover('A', 50)(b); addCabinet(b, { name: 'Nuevo', width: 400, height: 400, depth: 300, base: { kind: 'zocalo', height: 80 }, clearance: { top: 20 } });
  const r = await guardar(ana, id, 1, diferencia(a.proyecto, b));
  assert.equal(r.estado, 200, r.j?.error); assert.equal(r.j.revision, 2);
  const c = await abrir(ana, id);
  assert.equal(sinOrden({ ...c.proyecto, hardware: undefined }), sinOrden({ ...b, hardware: undefined })); assert.equal(c.huella, r.j.huella);
  assert.equal((await ana.pedir('GET', `/api/proyectos/${id}/ver`, undefined, { 'if-none-match': r.j.huella })).estado, 304, 'la huella es la de lo que ya se muestra');
  assert.equal((await guardar(ana, id, 1, { nombre: 'Tarde' })).estado, 409);
  const x = c.proyecto.parts[0].id;
  for (const [cambios, estado] of [[{ cambiadas: { [x]: { size: [0, 1, 1] } } }, 422], [{ cambiadas: { [x]: { size: null } } }, 422], [{ cambiadas: { [x]: { material: 'no' } } }, 422], [{ cambiadas: { [x]: { name: null } } }, 422], [{ cambiadas: { zz: { name: 'a' } } }, 422], [{ cambiadas: { [x]: { id: 'otro' } } }, 422], [{ quitadas: ['zz'] }, 422],
    [{ nuevas: [{ ...c.proyecto.parts[0] }] }, 422], [{ nuevas: [{ id: '<x>', name: 'a' }] }, 400], [{ muebles: { A: { ...c.proyecto.cabinets!.A, width: -5 } } }, 422], [{ muebles: { Fantasma: c.proyecto.cabinets!.A } }, 422], [{ espacio: { width: 1, depth: 2, height: 3 } }, 422], [{ nombre: ' ' }, 422], [{ materials: [] }, 400], [[], 400], [null, 400]] as [unknown, number][]) {
    const q = await guardar(ana, id, 2, cambios);
    assert.equal(q.estado, estado, `${JSON.stringify(cambios).slice(0, 90)} → ${q.estado} ${q.j?.error}`);
  }
  assert.equal((await abrir(ana, id)).revision, 2);
});

test('historial: una tanda de ediciones comparte una versión; lo que hace un agente queda aparte', async () => {
  const ana = await entrar('ana'), { id } = await ana.subir(base()), ag = await conectar(ana);
  const versiones = async () => (await ana.pedir('GET', `/api/proyectos/${id}/versiones`)).j.versiones as { revision: number; motivo: string }[];
  for (let r = 1; r <= 4; r++) assert.equal((await guardar(ana, id, r, { nombre: `N${r}` })).j.revision, r + 1);
  assert.deepEqual((await versiones()).map((v) => [v.revision, v.motivo]), [[1, MOTIVO]]);
  assert.ok(!(await herramienta(s.url, ag.acceso, 'move_furniture', { proyecto: id, revision: 5, group: 'A', x: 30 })).mal);
  const visto = await ana.pedir('GET', `/api/proyectos/${id}/ver`); assert.equal(visto.r.headers.get('x-cambio'), 'agente');
  await guardar(ana, id, 6, { nombre: 'N6' }); await guardar(ana, id, 7, { nombre: 'N7' });
  assert.deepEqual((await versiones()).map((v) => v.revision), [6, 5, 1]);
  assert.equal((await ana.pedir('GET', `/api/proyectos/${id}/ver`)).r.headers.get('x-cambio'), null);
  await bd.q("update versiones set creada = creada - interval '11 minutes' where proyecto_id = $1", [id]);
  await guardar(ana, id, 8, { nombre: 'N8' });
  assert.deepEqual((await versiones()).map((v) => v.revision), [8, 6, 5, 1], 'pasado un rato, otra versión');
  assert.equal((await ana.pedir('POST', `/api/proyectos/${id}/versiones`, { version: 1 }, { 'x-revision': '9' })).estado, 200);
  assert.equal((await abrir(ana, id)).proyecto.name, 'Closet');
});

test('topes: piezas, frecuencia, y proyectos nuevos vacíos dentro del máximo', async () => {
  s.cambiar({ limites: { ...LIMITES, piezas: 20, edicionesPorMinuto: 3, proyectos: 2 } });
  const ana = await entrar('ana'), { id } = await ana.subir(base()), a = await abrir(ana, id), b = copiar(a.proyecto);
  addCabinet(b, { name: 'Otro', width: 500, height: 500, depth: 300, shelves: 5 });
  const r = await guardar(ana, id, 1, diferencia(a.proyecto, b)); assert.equal(r.estado, 413); assert.match(r.j.error, /máximo es 20/);
  await guardar(ana, id, 1, { nombre: 'a' }); await guardar(ana, id, 2, { nombre: 'b' });
  assert.equal((await guardar(ana, id, 3, { nombre: 'c' })).estado, 429);
  const nuevo = await ana.pedir('POST', '/api/proyectos/nuevo', { nombre: ' Closet nuevo ' });
  assert.equal(nuevo.estado, 201); assert.equal(nuevo.j.proyecto.nombre, 'Closet nuevo');
  assert.equal((await abrir(ana, nuevo.j.proyecto.id)).proyecto.parts.length, 0);
  assert.equal((await ana.pedir('POST', '/api/proyectos/nuevo', { nombre: 'Tercero' })).estado, 409);
  assert.equal((await ana.pedir('POST', '/api/proyectos/nuevo', { nombre: '' })).estado, 422);
});

test('la página de verdad contra el servidor: un agente trabaja a la vez y no se pierde nada', async () => {
  const ana = await entrar('ana'), { id } = await ana.subir(base()), ag = await conectar(ana);
  const leer = async () => { const a = await abrir(ana, id); return { proyecto: a.proyecto, revision: a.revision, huella: a.huella! }; };
  const e = new Edicion(await leer(), { leer, guardar: async (d) => { const r = await guardar(ana, id, d.revision, d.cambios); return { estado: r.estado, ...r.j }; } }, { alCambiar: () => {}, alEstado: () => {}, alGuardar: () => {}, reloj: { ahora: () => 0, en: () => 0, quitar: () => {} } });
  e.hacer('mover', mover('A', 45));
  assert.ok(!(await herramienta(s.url, ag.acceso, 'add_part', { proyecto: id, revision: 1, name: 'B repisa extra', group: 'B', size: [100, 18, 100], position: [1000, 300, 0], material: 'mel18' })).mal);
  await e.guardar(); await e.guardar();
  let p = (await abrir(ana, id)).proyecto;
  assert.ok(e.estado === 'guardado' && enX(p, 'A') === 45 && p.parts.some((q) => q.name === 'B repisa extra'));
  e.hacer('mover', mover('B', 900));
  assert.ok(!(await herramienta(s.url, ag.acceso, 'move_furniture', { proyecto: id, revision: 3, group: 'B', x: 1200 })).mal);
  await e.guardar(); assert.equal(e.estado, 'conflicto');
  e.resolver('mio'); await e.guardar();
  p = (await abrir(ana, id)).proyecto; assert.equal(enX(p, 'B'), 900);
  assert.equal((await ana.pedir('GET', `/api/proyectos/${id}/versiones`)).j.versiones[0].revision, 4, 'lo del agente quedó en el historial');

});
