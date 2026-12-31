import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { defaultProject } from '../src/core/types';
import type { BD } from './servidor/bd';
import { LIMITES } from './servidor/limites';
import type { Opciones } from './servidor/opciones';
import { abrirBase, googleSimulado, levantar, Navegador, vaciar, type GoogleSimulado, type Persona, type Servidor } from './pruebas';

let bd: BD, g: GoogleSimulado, s: Servidor, d: Navegador;
const CARLA = { sub: '3001', email: 'carla@example.com' }, DORA = { sub: '3002', email: 'dora@example.com' };
const con = (o: Partial<Opciones> = {}) => s.cambiar({ google: g.config, registro: 'lista', correos: [], ...o });
const nav = () => new Navegador(s.url);
const probar = async (p: Persona, volver?: string) => { const n = nav(), r = await n.google(g, p, { volver }); return { n, r, entro: !!(await n.sesion()).cuenta }; };
const admin = async () => (await d.pedir('GET', '/api/admin')).j;
const lista = async () => (await admin()).solicitudes as { id: string; correo: string; estado: string }[];
const resumida = async () => (await lista()).map((x) => [x.correo, x.estado]);
const decidir = (id: string, que: string, n = d) => n.pedir('POST', `/api/admin/solicitudes/${id}/${que}`);
const cuantos = async (t: string) => (await bd.q(`select count(*)::int as n from ${t}`, []))[0].n as number;

before(async () => { bd = await abrirBase(); g = await googleSimulado(); s = await levantar(bd); });
after(async () => { await s.cerrar(); await g.cerrar(); await bd.cerrar(); });
beforeEach(async () => { await vaciar(bd); await bd.q('delete from invitados', []); con(); d = await nav().entrarConClave(bd, 'dueño'); });

test('solicitar no crea cuenta ni sesión; insistir no duplica; aprobar deja entrar', async () => {
  let x = await probar(CARLA);
  assert.ok(!x.entro);
  assert.ok(!x.n.galletas.has('__Host-mcad'));
  assert.match(x.n.aviso, /se envió.*entra otra vez con «Continuar con Google»\.$/);
  assert.equal(await cuantos('usuarios'), 1);
  x = await probar(CARLA);
  assert.match(x.n.aviso, /sigue pendiente/);
  assert.deepEqual(await resumida(), [['carla@example.com', 'pendiente']]);
  const [q] = await lista(), r = await decidir(q.id, 'aprobar');
  assert.deepEqual([r.estado, r.j], [200, { correo: 'carla@example.com', lleno: false }]);
  assert.deepEqual(await lista(), []);
  assert.deepEqual((await admin()).invitados.map((i: any) => [i.correo, i.cuenta]), [['carla@example.com', null]]);
  assert.equal((await decidir(q.id, 'aprobar')).estado, 404, 'ya resuelta');
  assert.ok((await probar(CARLA)).entro);
});

test('rechazar: se le dice, no vuelve a pendientes; después se puede aprobar o eliminar', async () => {
  await probar(CARLA); await probar(DORA);
  for (const q of await lista()) assert.equal((await decidir(q.id, 'rechazar')).estado, 200);
  const x = await probar(CARLA);
  assert.ok(!x.entro);
  assert.match(x.n.aviso, /no fue aprobada/);
  const [c, e] = await lista();
  assert.deepEqual([c.estado, e.estado], ['rechazada', 'rechazada']);
  assert.equal((await decidir(c.id, 'rechazar')).estado, 404);
  assert.equal((await decidir(c.id, 'aprobar')).estado, 200);
  assert.ok((await probar(CARLA)).entro);
  assert.equal((await d.pedir('DELETE', `/api/admin/solicitudes/${e.id}`)).estado, 200);
  assert.match((await probar(DORA)).n.aviso, /se envió/, 'eliminada: puede pedir otra vez');
  assert.equal((await d.pedir('DELETE', `/api/admin/solicitudes/${(await lista())[0].id}`)).estado, 404, 'una pendiente se decide, no se elimina');
});

test('correo sin verificar no deja solicitud; con registro abierto o ya autorizada, tampoco', async () => {
  assert.match((await probar({ ...CARLA, email_verified: false })).n.aviso, /correo verificado/);
  con({ correos: [CARLA.email] });
  assert.ok((await probar(CARLA)).entro);
  con({ registro: 'abierto' });
  assert.equal((await nav().pedir('GET', '/api/entrada')).j.solicitud, false);
  assert.ok((await probar(DORA)).entro);
  assert.equal(await cuantos('solicitudes'), 0);
});

test('una solicitud pendiente se borra al invitar a mano, al autorizar por variable o al vincular ese Google', async () => {
  await probar({ sub: '1', email: 'no_existe.x@gmail.com' });
  assert.equal((await d.pedir('POST', '/api/admin/invitados', { correo: 'no_existex+obra@gmail.com' })).j.resultado, 'nueva');
  assert.deepEqual(await lista(), []);
  await probar(CARLA);
  con({ correos: [CARLA.email] });
  assert.equal((await d.pedir('POST', '/api/admin/invitados', { correo: CARLA.email })).j.resultado, 'fija');
  assert.deepEqual(await lista(), []);
  con();
  await probar(CARLA); con({ correos: [CARLA.email] });
  assert.ok((await probar(CARLA)).entro);
  assert.deepEqual(await lista(), []);
  con();
  await probar(DORA);
  await d.google(g, DORA, { vincular: true });
  assert.deepEqual(await lista(), []);
});

test('desde un enlace compartido y al autorizar un agente también queda la solicitud', async () => {
  const p = await d.subir({ ...defaultProject(), name: 'Casa' }), { token } = (await d.pedir('POST', `/api/proyectos/${p.id}/enlaces`, { etiqueta: '', dias: null, copia: false })).j;
  const desdeEnlace = async () => {
    const n = nav(), { j } = await n.pedir('POST', '/api/google/iniciar', {}, { 'x-enlace': token }), v = new URL(g.aceptar(j.url, CARLA));
    const r = await n.pedir('GET', v.pathname + v.search);
    assert.match(r.texto, /url=\/"/);
    await n.sesion();
    return n;
  };
  assert.match((await desdeEnlace()).aviso, /se envió.*desde el enlace que te enviaron/);
  assert.equal(await cuantos('compartidos'), 0);
  await decidir((await lista())[0].id, 'aprobar');
  const n = await desdeEnlace();
  assert.match(n.aviso, /«Casa» está en Compartidos conmigo/);
  const x = await probar(DORA, '/autorizar?client_id=abc&state=1');
  assert.match(x.r.texto, /url=\/autorizar\?client_id=abc/);
  assert.match(x.n.aviso, /se envió/);
  assert.deepEqual(await resumida(), [['dora@example.com', 'pendiente']]);
});

test('solo quien administra ve y decide, con ficha y desde el propio sitio', async () => {
  await probar(CARLA); await probar(DORA);
  const [q, z] = await lista();
  await decidir(z.id, 'rechazar');
  con({ correos: ['otra@example.org'] });
  const { n } = await probar({ sub: '9', email: 'otra@example.org' });
  for (const [m, r] of [['GET', '/api/admin'], ['POST', `/api/admin/solicitudes/${q.id}/aprobar`], ['POST', `/api/admin/solicitudes/${q.id}/rechazar`], ['DELETE', `/api/admin/solicitudes/${z.id}`]]) {
    const x = await n.pedir(m, r);
    assert.equal(x.estado, 403, `${m} ${r}`);
    assert.ok(!x.texto.includes('example.com'));
    assert.equal((await nav().pedir(m, r)).estado, 401);
    if (m === 'GET') continue;
    assert.equal((await d.pedir(m, r, undefined, { 'x-csrf': 'x' })).estado, 403);
    assert.equal((await d.pedir(m, r, undefined, { origin: 'https://example.org' })).estado, 403);
  }
  assert.deepEqual(await resumida(), [['carla@example.com', 'pendiente'], ['dora@example.com', 'rechazada']]);
  assert.ok(!('solicitudes' in (await n.pedir('GET', '/api/proyectos')).j), 'ni siquiera la cantidad');
  assert.equal((await d.pedir('GET', '/api/proyectos')).j.solicitudes, 1);
});

test('una solicitud nueva cambia la huella de la lista que el panel abierto repite', async () => {
  const e = (await d.pedir('GET', '/api/proyectos')).r.headers.get('etag')!, otra = () => d.pedir('GET', '/api/proyectos', undefined, { 'if-none-match': e });
  assert.equal((await otra()).estado, 304);
  await probar(CARLA);
  assert.equal((await otra()).j.solicitudes, 1);
  await decidir((await lista())[0].id, 'rechazar');
  assert.equal((await otra()).estado, 304, 'las rechazadas no se avisan');
});

test('a la vez: la misma persona no se duplica, no se pasa del máximo y una sola decisión vale', async () => {
  const mismos = await Promise.all(Array.from({ length: 6 }, () => probar(CARLA)));
  assert.ok(mismos.every((x) => /se envió|sigue pendiente/.test(x.n.aviso)));
  assert.equal(await cuantos('solicitudes'), 1);
  const [q] = await lista(), rs = await Promise.all(['aprobar', 'rechazar', 'aprobar', 'rechazar'].map((x) => decidir(q.id, x)));
  assert.ok(rs.some((r) => r.estado === 200) && rs.every((r) => [200, 404].includes(r.estado)));
  assert.equal(await cuantos('invitados'), 1, 'rechazar y luego aprobar es válido; al revés, no');
  assert.equal(await cuantos('solicitudes'), 0);
  con({ limites: { ...LIMITES, solicitudes: 3, solicitudesPorDia: 100 } });
  const otros = await Promise.all(Array.from({ length: 7 }, (_, i) => probar({ sub: `m${i}`, email: `m${i}@example.com` })));
  assert.equal(otros.filter((x) => /no se reciben más/.test(x.n.aviso)).length, 4);
  assert.equal(await cuantos('solicitudes'), 3);
});

test('topes: por dirección solo cuentan las nuevas; lista de invitados llena; sitio lleno', async () => {
  con({ limites: { ...LIMITES, solicitudesPorDia: 1, invitados: 1 } });
  await probar(CARLA);
  assert.match((await probar(DORA)).n.aviso, /demasiadas solicitudes/);
  assert.match((await probar(CARLA)).n.aviso, /sigue pendiente/);
  await d.pedir('POST', '/api/admin/invitados', { correo: 'x@example.com' });
  const [q] = await lista(), r = await decidir(q.id, 'aprobar');
  assert.equal(r.estado, 409);
  assert.match(r.j.error, /Quita alguna/);
  assert.deepEqual(await resumida(), [['carla@example.com', 'pendiente']], 'sigue ahí para reintentar');
  con({ limites: { ...LIMITES, usuarios: 1 } });
  assert.deepEqual((await decidir(q.id, 'aprobar')).j, { correo: 'carla@example.com', lleno: true });
});

test('vencen: no se ven ni se deciden, y se borran; se puede pedir de nuevo', async () => {
  await probar(CARLA);
  const [q] = await lista();
  await bd.q("update solicitudes set caduca = now() - interval '1 minute'", []);
  assert.deepEqual(await lista(), []);
  assert.equal((await d.pedir('GET', '/api/proyectos')).j.solicitudes, 0);
  assert.equal((await decidir(q.id, 'aprobar')).estado, 404);
  assert.match((await probar(CARLA)).n.aviso, /se envió/);
  assert.equal(await cuantos('solicitudes'), 1);
  await bd.q("update solicitudes set caduca = now() - interval '1 minute'", []);
  await nav().entrarConClave(bd, 'dueño');
  assert.equal(await cuantos('solicitudes'), 0, 'la limpieza al entrar');
});

test('ni los avisos ni los registros llevan correos', async (t) => {
  const registros: string[] = [];
  for (const k of ['log', 'error', 'warn'] as const) t.mock.method(console, k, (...a: unknown[]) => { registros.push(a.join(' ')); });
  const x = await probar(CARLA);
  await decidir((await lista())[0].id, 'rechazar');
  assert.ok(![x.n.aviso, x.r.texto, (await probar(CARLA)).n.aviso, ...registros].some((r) => r.includes('@')));
});
