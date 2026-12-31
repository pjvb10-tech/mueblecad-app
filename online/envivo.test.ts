import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { projectWithRoom, testCatalog, TINY_PNG } from '../src/core/testPlan';
import type { Part } from '../src/core/types';
import { aPublico, type Nota, type Publico } from './publico';
import type { BD } from './servidor/bd';
import { abrirBase, conectar, herramienta, levantar, Navegador, vaciar, type Servidor } from './pruebas';
import { comparar, hayCambios, resumir } from './web/cambios';
import { EnVivo, RITMO_PANEL, RITMO_VISOR, type Estado, type Reloj } from './web/envivo';

// --- ritmo, pausa y orden, con reloj simulado ------------------------------------------------------------

class RelojSimulado implements Reloj {
  t = 0; private n = 0; private pend = new Map<number, { t: number; f: () => void }>();
  ahora() { return this.t; }
  en(ms: number, f: () => void) { this.pend.set(++this.n, { t: this.t + ms, f }); return this.n; }
  quitar(id: unknown) { this.pend.delete(id as number); }
  get pendientes() { return this.pend.size; }
  /** Avanza ejecutando lo que venza, en orden, y deja que las promesas terminen. */
  async pasar(ms: number) {
    const fin = this.t + ms;
    await reposo();
    for (;;) {
      const [id, x] = [...this.pend].filter(([, p]) => p.t <= fin).sort((a, b) => a[1].t - b[1].t)[0] ?? [];
      if (!x) break;
      this.pend.delete(id!); this.t = Math.max(this.t, x.t);
      x.f();
      await reposo();
    }
    this.t = fin;
  }
}
const reposo = () => new Promise<void>((ok) => setImmediate(ok));
const igual = () => new Response(null, { status: 304 });
const cambio = (n: number) => new Response(JSON.stringify({ n }), { headers: { etag: `"${n}"` } });

function montar(responder: (tengo: string, senal: AbortSignal) => Response | Promise<Response>, ritmo = RITMO_VISOR) {
  const reloj = new RelojSimulado(), pedidas: { t: number; tengo: string }[] = [], aplicadas: number[] = [], estados: [Estado, number?][] = [];
  const v = new EnVivo<{ n: number }>('"0"', { ritmo, reloj, pedir: async (tengo, senal) => { pedidas.push({ t: reloj.t, tengo }); return responder(tengo, senal); }, aplicar: (d) => { aplicadas.push(d.n); }, alEstado: (e, m) => estados.push(m ? [e, m] : [e]) });
  return { v, reloj, pedidas, aplicadas, estados, esperas: () => pedidas.slice(1).map((p, i) => p.t - pedidas[i].t) };
}

test('ritmo: rápido al abrir, se espacia sin cambios y una pestaña olvidada se detiene a los 10 minutos', async () => {
  const x = montar(igual);
  x.v.ver();
  await x.reloj.pasar(4 * 3600_000);
  const e = x.esperas();
  assert.equal(e[0], 2500);
  assert.deepEqual([...new Set(e)], [2500, 6000, 15_000]);
  assert.equal(x.v.estado, 'pausa');
  const ultima = x.pedidas.at(-1)!.t;
  assert.ok(ultima < RITMO_VISOR.pausa && ultima > RITMO_VISOR.pausa - 16_000, String(ultima));
  assert.ok(x.pedidas.length < 80, `en 4 horas, ${x.pedidas.length} consultas`);
  assert.equal(x.reloj.pendientes, 0, 'en pausa no queda ningún temporizador');
  // al tocar se consulta enseguida y vuelve el ritmo rápido
  const n = x.pedidas.length;
  x.v.tocar();
  await x.reloj.pasar(10_000);
  assert.equal(x.pedidas[n].t, 4 * 3600_000);
  assert.equal(x.pedidas.length, n + 5);
  assert.deepEqual(x.estados, [['vivo'], ['pausa'], ['vivo']]);
});

test('ritmo: un cambio devuelve el ritmo rápido y aplaza la pausa; tocar la página solo aplaza la pausa', async () => {
  let n = 0, hay = false;
  const x = montar(() => { if (!hay) return igual(); hay = false; return cambio(++n); });
  x.v.ver();
  await x.reloj.pasar(9 * 60_000);
  hay = true;
  await x.reloj.pasar(15_000);
  assert.deepEqual(x.aplicadas, [1]);
  let antes = x.pedidas.length;
  await x.reloj.pasar(25_000);
  assert.equal(x.pedidas.length - antes, 10);
  assert.equal(x.pedidas.at(-1)!.tengo, '"1"', 'pregunta con la huella nueva');
  await x.reloj.pasar(8 * 60_000);
  x.v.tocar();
  antes = x.pedidas.length;
  await x.reloj.pasar(60_000);
  assert.equal(x.pedidas.length - antes, 4, 'mirar o girar el modelo no acelera las consultas');
  await x.reloj.pasar(8 * 60_000);
  assert.equal(x.v.estado, 'vivo');
  await x.reloj.pasar(2 * 60_000);
  assert.equal(x.v.estado, 'pausa');
});

test('oculta no consulta; al volver, consulta enseguida pero nunca más de una vez por segundo', async () => {
  const x = montar(igual);
  x.v.ver();
  await x.reloj.pasar(5000);
  x.v.ocultar();
  const n = x.pedidas.length;
  await x.reloj.pasar(3600_000);
  assert.equal(x.pedidas.length, n);
  assert.equal(x.reloj.pendientes, 0);
  x.v.tocar();
  await x.reloj.pasar(1000);
  assert.equal(x.pedidas.length, n, 'un gesto no despierta una página que no se ve');
  for (let i = 0; i < 50; i++) { x.v.ver(); await x.reloj.pasar(50); x.v.ocultar(); await x.reloj.pasar(50); }
  assert.ok(x.pedidas.length - n <= 5, `en 5 segundos, ${x.pedidas.length - n}`);
});

test('errores: espera cada vez más, respeta Retry-After, no se rinde y se recupera', async () => {
  let r: () => Response = () => { throw new TypeError('sin red'); };
  const x = montar(() => r());
  x.v.ver();
  await x.reloj.pasar(200_000);
  assert.deepEqual(x.esperas(), [5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  assert.equal(x.v.estado, 'error');
  r = () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } });
  await x.reloj.pasar(60_000);
  const t = x.pedidas.at(-1)!.t;
  r = igual;
  await x.reloj.pasar(130_000);
  assert.equal(x.pedidas.find((p) => p.t > t)!.t - t, 120_000);
  assert.equal(x.v.estado, 'vivo');
  assert.deepEqual(x.estados, [['vivo'], ['error'], ['vivo']]);
  // un servicio caído tampoco mantiene consultas para siempre
  r = () => new Response('{}', { status: 503 });
  await x.reloj.pasar(3600_000);
  assert.equal(x.v.estado, 'pausa');
});

test('perder el acceso termina: ni el tiempo, ni tocar, ni volver a la pestaña consultan otra vez', async () => {
  for (const codigo of [401, 403, 404]) {
    const x = montar(() => new Response('{}', { status: codigo }));
    x.v.ver();
    await x.reloj.pasar(60_000);
    x.v.tocar(); x.v.ocultar(); x.v.ver();
    await x.reloj.pasar(60_000);
    assert.equal(x.pedidas.length, 1);
    assert.deepEqual(x.estados, [['vivo'], ['fin', codigo]]);
  }
});

test('orden: una respuesta que llega tarde nunca pisa una más nueva', async () => {
  const llegadas: ((r: Response) => void)[] = [];
  const x = montar(() => new Promise<Response>((ok) => llegadas.push(ok)));
  x.v.ver();
  await x.reloj.pasar(1500);
  assert.equal(llegadas.length, 1);
  await x.reloj.pasar(10_000);
  assert.equal(llegadas.length, 1, 'no se lanza otra mientras hay una en camino');
  x.v.ocultar(); x.v.ver(); // la persona cambió de pestaña y volvió: empieza otra consulta
  await x.reloj.pasar(1500);
  assert.equal(llegadas.length, 2);
  llegadas[1](cambio(2));
  await x.reloj.pasar(100);
  llegadas[0](cambio(1));
  await x.reloj.pasar(100);
  assert.deepEqual(x.aplicadas, [2]);
  x.v.descartar(); // sin nada en camino no hace nada
  await x.reloj.pasar(6000);
  assert.equal(x.pedidas.at(-1)!.tengo, '"2"');
  // descartar la que viene en camino, y una que no responde nunca
  x.v.descartar();
  await x.reloj.pasar(1100);
  llegadas[2](cambio(1));
  await x.reloj.pasar(100);
  assert.deepEqual(x.aplicadas, [2]);
});

test('una petición colgada se corta y se reintenta', async () => {
  let n = 0;
  const x = montar((_, senal) => (n++ ? igual() : new Promise<Response>((_ok, mal) => senal.addEventListener('abort', () => mal(new Error('cortada'))))));
  x.v.ver();
  await x.reloj.pasar(26_000);
  assert.equal(x.v.estado, 'error');
  await x.reloj.pasar(5000);
  assert.equal(x.v.estado, 'vivo');
});

test('si no se pudo aplicar un cambio, se vuelve a pedir', async () => {
  let falla = true; const vistas: number[] = [], reloj = new RelojSimulado(), huellas: string[] = [];
  const v = new EnVivo<{ n: number }>('"0"', { ritmo: RITMO_PANEL, reloj, pedir: async (h) => { huellas.push(h); return h === '"1"' ? igual() : cambio(1); }, aplicar: (d) => { if (falla) { falla = false; throw new Error(); } vistas.push(d.n); } });
  v.ver();
  await reloj.pasar(12_000);
  assert.deepEqual(vistas, [1]);
  assert.deepEqual(huellas, ['"0"', '"0"', '"1"']);
});

// --- qué cambió ------------------------------------------------------------------------------------------

const pieza = (id: string, mas: Partial<Part> = {}): Part => ({ id, name: `Pieza ${id}`, group: 'Mesón', size: [600, 18, 400], position: [0, 0, 0], material: 'mel18', ...mas });
const publicado = (parts: Part[], o: { notas?: Nota[]; dia?: number; precio?: number; color?: string } = {}): Publico => {
  const p = projectWithRoom();
  p.parts = parts;
  p.materials = p.materials.map((m) => ({ ...m, price: o.precio, ...(m.id === 'mel18' && o.color ? { color: o.color } : {}) }) as typeof m);
  return JSON.parse(JSON.stringify(aPublico(p, { catalogo: testCatalog(), notas: o.notas ?? [], texturas: [], actualizado: new Date(o.dia ?? 0) })));
};

test('resumen de lo que cambió, con y sin agente', () => {
  const a = publicado([pieza('1'), pieza('2')]);
  const frase = (b: Publico, agente = true) => resumir(comparar(a, b), agente);
  assert.equal(frase(publicado([pieza('1'), pieza('2'), pieza('3'), pieza('4'), pieza('5')])), 'Tu agente agregó 3 piezas en «Mesón»');
  assert.equal(frase(publicado([pieza('1'), pieza('2'), pieza('3')]), false), 'Se agregó 1 pieza en «Mesón»');
  const varias = publicado([pieza('1', { position: [5, 0, 0] }), pieza('3', { group: 'Estante' }), pieza('4')]);
  assert.equal(frase(varias), 'Tu agente agregó 2 piezas, modificó 1 y quitó 1');
  assert.equal(frase(varias, false), 'Se agregaron 2 piezas, se modificó 1 y se quitó 1');
  assert.equal(frase(publicado([pieza('1'), pieza('2')], { notas: [{ texto: 'x' }], color: '#112233' }), false), 'Cambiaron los materiales y las notas');
  assert.equal(frase(publicado([pieza('1'), pieza('2')], { notas: [{ texto: 'x' }] })), 'Tu agente cambió las notas');
});

test('un cambio que el visitante no puede ver (precios) no se anuncia al visitante', () => {
  const a = publicado([pieza('1')]), b = publicado([pieza('1')], { precio: 98765, dia: 86400_000 }), c = comparar(a, b);
  assert.equal(hayCambios(c), false);
  assert.equal(resumir(c, false), '');
  assert.equal(resumir(c, true), 'Tu agente hizo un cambio que no se ve aquí');
});

// --- servidor --------------------------------------------------------------------------------------------

let bd: BD, s: Servidor, duena: Navegador;
before(async () => { bd = await abrirBase(); s = await levantar(bd); });
after(async () => { await s.cerrar(); await bd.cerrar(); });
beforeEach(async () => { await vaciar(bd); s.cambiar({}); duena = await new Navegador(s.url).entrarConClave(bd, 'ana'); });
async function preparar() {
  const p = projectWithRoom(); p.name = 'Sala'; p.parts = [pieza('p1')]; p.finishes = { H1: { walls: { tex: 'trav' } } };
  const { id } = await duena.subir(p), { token } = (await duena.pedir('POST', `/api/proyectos/${id}/enlaces`, { etiqueta: 'x', dias: null })).j;
  return { id: id as string, token: token as string, enlace: (await duena.pedir('GET', '/api/proyectos')).j.proyectos[0].enlaces[0].id as string };
}

test('las tres formas de mirar: 304 vacío sin cambios, contenido nuevo tras un cambio y solo la dueña sabe que fue un agente', async () => {
  const x = await preparar(), invitado = await new Navegador(s.url).entrarConClave(bd, 'beto');
  assert.equal((await invitado.pedir('POST', '/api/compartidos', {}, { 'x-enlace': x.token })).estado, 201);
  const vias = { propio: (e = '') => duena.pedir('GET', `/api/proyectos/${x.id}/ver`, undefined, { 'if-none-match': e }), compartido: (e = '') => invitado.pedir('GET', `/api/compartidos/${x.enlace}/ver`, undefined, { 'if-none-match': e }), enlace: (e = '') => new Navegador(s.url).pedir('GET', '/api/ver', undefined, { 'if-none-match': e, 'x-enlace': x.token }) };
  const etag = (await vias.propio()).r.headers.get('etag')!;
  for (const [n, f] of Object.entries(vias)) { const r = await f(etag); assert.deepEqual([r.estado, r.texto, r.r.headers.get('x-cambio')], [304, '', null], n); }
  const a = await conectar(duena), m = await herramienta(s.url, a.acceso, 'add_part', { proyecto: x.id, revision: 1, name: 'Repisa', size: [500, 18, 300], position: [0, 900, 0], material: 'mel18' });
  assert.ok(!m.mal, m.texto);
  for (const [n, f] of Object.entries(vias)) {
    const r = await f(etag);
    assert.equal(r.estado, 200, n);
    assert.equal(r.j.piezas.length, 2, n);
    assert.equal(r.r.headers.get('x-cambio'), n === 'propio' ? 'agente' : null, n);
    const todo = r.texto + JSON.stringify(Array.from(r.r.headers as unknown as Iterable<[string, string]>));
    if (n !== 'propio') for (const no of [x.id, 'agente', 'Claude', 'Prueba', 'revision', 'motivo', 'agregar una pieza']) assert.ok(!todo.includes(no), `${n} dejó salir «${no}»`);
    assert.equal((await f(r.r.headers.get('etag')!)).estado, 304, n);
  }
  // un cambio hecho desde el panel no se atribuye al agente
  await duena.pedir('PUT', `/api/proyectos/${x.id}/notas`, { notas: [{ texto: 'Ojo' }] });
  const r = await vias.propio(etag);
  assert.deepEqual([r.estado, r.r.headers.get('x-cambio')], [200, null]);
});

test('consultar con la huella al día no salta ningún permiso: ajeno, sin sesión, revocado, vencido, suspendido', async () => {
  const x = await preparar(), otro = await new Navegador(s.url).entrarConClave(bd, 'beto');
  const propio = `/api/proyectos/${x.id}/ver`, cab = { 'if-none-match': (await duena.pedir('GET', propio)).r.headers.get('etag')! };
  const enlace = () => new Navegador(s.url).pedir('GET', '/api/ver', undefined, { ...cab, 'x-enlace': x.token });
  assert.equal((await otro.pedir('GET', propio, undefined, cab)).estado, 404);
  assert.equal((await otro.pedir('GET', `/api/compartidos/${x.enlace}/ver`, undefined, cab)).estado, 404);
  assert.equal((await new Navegador(s.url).pedir('GET', propio, undefined, cab)).estado, 401);
  assert.equal((await enlace()).estado, 304);
  await bd.q("update enlaces set caduca = now() - interval '1 second'", []);
  assert.equal((await enlace()).estado, 404);
  await bd.q('update enlaces set caduca = null', []);
  await bd.q("update usuarios set suspendido = now() where nombre = 'ana'", []);
  assert.equal((await enlace()).estado, 404);
  assert.equal((await duena.pedir('GET', propio, undefined, cab)).estado, 401);
  await bd.q('update usuarios set suspendido = null', []);
  await duena.pedir('DELETE', `/api/enlaces/${x.enlace}`);
  assert.equal((await enlace()).estado, 404);
  await bd.q("update sesiones set caduca = now() - interval '1 second'", []);
  assert.equal((await duena.pedir('GET', propio, undefined, cab)).estado, 401);
});

test('muchas personas en la misma red consultando a la vez: nadie recibe 429 y no se escribe nada en la base', async () => {
  const x = await preparar(), etag = (await duena.pedir('GET', `/api/proyectos/${x.id}/ver`)).r.headers.get('etag')!;
  await bd.q('delete from intentos', []);
  for (let i = 0; i < 20; i++) {
    const rs = await Promise.all(Array.from({ length: 15 }, () => new Navegador(s.url).pedir('GET', '/api/ver', undefined, { 'if-none-match': etag, 'x-enlace': x.token })));
    assert.ok(rs.every((r) => r.estado === 304));
  }
  assert.equal((await bd.q('select count(*)::int as n from intentos', []))[0].n, 0);
});

test('lista del panel: 304 sin cambios; proyecto nuevo, cambiado o borrado cambian la huella; cada cuenta, lo suyo', async () => {
  const x = await preparar(), ver = async (n: Navegador, e = '') => { const r = await n.pedir('GET', '/api/proyectos', undefined, { 'if-none-match': e }); return { ...r, etag: r.r.headers.get('etag')! }; };
  let r = await ver(duena);
  const igualita = await ver(duena, r.etag);
  assert.deepEqual([igualita.estado, igualita.texto], [304, '']);
  const a = await conectar(duena);
  const paso = async (que: string, n: number) => { const y = await ver(duena, r.etag); assert.equal(y.estado, 200, que); assert.equal(y.j.proyectos.length, n, que); r = y; };
  await herramienta(s.url, a.acceso, 'rename_project', { proyecto: x.id, revision: 1, nombre: 'Otro' }); await paso('cambiado', 1);
  await herramienta(s.url, a.acceso, 'create_project', { nombre: 'Nuevo' }); await paso('nuevo', 2);
  await duena.pedir('DELETE', `/api/proyectos/${x.id}`); await paso('borrado', 1);
  const otro = await new Navegador(s.url).entrarConClave(bd, 'beto');
  assert.deepEqual((await ver(otro, r.etag)).j.proyectos, []);
});
