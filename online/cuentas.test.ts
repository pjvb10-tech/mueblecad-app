import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { defaultProject } from '../src/core/types';
import type { BD } from './servidor/bd';
import { nuevaClave } from './servidor/dueno';
import { volverSeguro } from './servidor/google';
import { LIMITES } from './servidor/limites';
import { opcionesDeEntorno, type Opciones } from './servidor/opciones';
import { parseMcad } from '../src/core/mcad';
import { abrirBase, conectar, googleSimulado, levantar, llamarMcp, mcad, Navegador, vaciar, type GoogleSimulado, type Servidor } from './pruebas';

let bd: BD, g: GoogleSimulado, s: Servidor;
const ANA = { sub: '1001', email: 'Ana@ejemplo.test' }, BETO = { sub: '1002', email: 'beto@ejemplo.test' };
const con = (o: Partial<Opciones> = {}) => s.cambiar({ google: g.config, registro: 'lista', correos: ['ana@ejemplo.test', 'beto@ejemplo.test'], ...o });
const nav = () => new Navegador(s.url);
const usuarios = async () => (await bd.q('select count(*)::int as n from usuarios', []))[0].n as number;

before(async () => { bd = await abrirBase(); g = await googleSimulado(); s = await levantar(bd); });
after(async () => { await s.cerrar(); await g.cerrar(); await bd.cerrar(); });
beforeEach(async () => { await vaciar(bd); g.sabotear = {}; con(); });

test('entrar con Google crea la cuenta una sola vez y la reconoce por sub, aunque cambie el correo', async () => {
  const n = nav(), r = await n.google(g, ANA);
  assert.equal(r.estado, 200);
  assert.match(r.texto, /http-equiv="refresh" content="0;url=\/"/, 'vuelve con una página propia: la galleta Strict no viaja en un 302 desde Google');
  const q = g.ultima!.searchParams;
  assert.deepEqual([q.get('scope'), q.get('code_challenge_method'), q.get('redirect_uri')], ['openid email profile', 'S256', `${s.url}/api/google/callback`]);
  const cuenta = (await n.sesion()).cuenta;
  assert.deepEqual(cuenta, { nombre: 'Ana@ejemplo.test', google: true, correo: 'Ana@ejemplo.test', clave: false, admin: false });
  con({ correos: ['nueva@ejemplo.test'] });
  const m = nav();
  await m.google(g, { ...ANA, email: 'nueva@ejemplo.test' });
  assert.equal((await m.sesion()).cuenta.correo, 'nueva@ejemplo.test');
  assert.equal(await usuarios(), 1);
});

test('registro por lista: vacía no crea nadie; quien ya tiene cuenta sigue entrando; abierto entra cualquiera verificado', async () => {
  con({ correos: [] });
  const n = nav();
  await n.google(g, ANA);
  assert.match(n.aviso, /solicitud de acceso se envió/);
  assert.equal(await usuarios(), 0);
  con();
  await n.google(g, ANA);
  assert.ok((await n.sesion()).cuenta);
  con({ correos: ['beto@ejemplo.test'] });
  const m = nav();
  await m.google(g, ANA);
  assert.ok((await m.sesion()).cuenta, 'la lista decide quién crea una cuenta, no quién entra a la suya');
  assert.equal(await usuarios(), 1);
  con({ registro: 'abierto', correos: [] });
  await m.google(g, { sub: '77', email: 'quien.sea@ejemplo.test' });
  assert.ok((await m.sesion()).cuenta);
  await m.google(g, { sub: '78', email: 'x@ejemplo.test', email_verified: false });
  assert.match(m.aviso, /correo verificado/);
  assert.equal(await usuarios(), 2);
});

test('se rechaza un id_token con firma, destinatario, emisor, vencimiento, nonce o algoritmo malos', async () => {
  for (const x of [{ ajena: true }, { claims: { aud: 'otro' } }, { claims: { aud: ['cliente', 'otro'], azp: 'otro' } }, { claims: { iss: 'https://malo.test' } }, { vencido: true }, { claims: { nonce: 'otro' } }, { claims: { nonce: undefined } }, { alg: 'HS256' as const }]) {
    g.sabotear = x;
    const n = nav();
    await n.google(g, ANA);
    assert.match(n.aviso, /No se pudo comprobar/, JSON.stringify(x));
    assert.equal((await n.sesion()).cuenta, undefined);
  }
  assert.equal(await usuarios(), 0);
});

test('state cambiado, otro navegador y vuelta repetida no entran', async () => {
  const n = nav();
  await n.google(g, ANA, { cambiar: (u) => u.searchParams.set('state', 'x'.repeat(43)) });
  assert.match(n.aviso, /no corresponde/);
  const { j } = await n.pedir('POST', '/api/google/iniciar', {}), vuelta = new URL(g.aceptar(j.url, ANA)), otro = nav();
  await otro.pedir('GET', vuelta.pathname + vuelta.search);
  assert.match(otro.aviso, /otro navegador/);
  await n.pedir('GET', vuelta.pathname + vuelta.search);
  assert.ok((await n.sesion()).cuenta);
  const m = nav();
  m.galletas = new Map([...n.galletas]);
  m.galletas.delete('__Host-mcad');
  await m.pedir('GET', vuelta.pathname + vuelta.search);
  assert.equal((await m.sesion()).cuenta, undefined);
  await m.google(g, ANA, { cambiar: (u) => { u.searchParams.delete('code'); u.searchParams.set('error', 'access_denied'); } });
  assert.match(m.aviso, /Cancelaste/);
});

test('solo se vuelve a páginas propias', () => {
  for (const v of ['https://malo.test', '//malo.test', '/\\malo.test', '/autorizar?a=1#x', '/ver', 'javascript:alert(1)', '/autorizar?a="><script>', undefined, 5]) assert.equal(volverSeguro(v), '/');
  assert.equal(volverSeguro('/autorizar?client_id=https%3A%2F%2Fclaude.ai%2Fx&scope=a+b'), '/autorizar?client_id=https%3A%2F%2Fclaude.ai%2Fx&scope=a+b');
});

test('vincular: el dueño agrega su Google sin perder nada; nunca por coincidencia de correo; ni una cuenta ajena', async () => {
  const d = await nav().entrarConClave(bd, 'dueño'), p = await d.subir({ ...defaultProject(), name: 'Mío' });
  await bd.q('update usuarios set google_correo = $1', ['ana@ejemplo.test']); // mismo correo, sin vínculo
  const suelta = nav();
  await suelta.google(g, ANA);
  assert.deepEqual((await suelta.pedir('GET', '/api/proyectos')).j.proyectos, [], 'el mismo correo no da acceso a la cuenta del dueño');
  await d.google(g, ANA, { vincular: true });
  assert.match(d.aviso, /ya está vinculada a otra/);
  await d.google(g, BETO, { vincular: true });
  assert.match(d.aviso, /quedó vinculada/);
  const n = nav();
  await n.google(g, BETO);
  assert.equal((await n.pedir('GET', '/api/proyectos')).j.proyectos[0].id, p.id);
  await d.google(g, { sub: '1003', email: 'ana@ejemplo.test' }, { vincular: true });
  assert.match(d.aviso, /otra cuenta de Google vinculada/);
  assert.equal((await d.pedir('DELETE', '/api/google')).estado, 200);
  assert.equal((await suelta.pedir('DELETE', '/api/google')).estado, 409, 'sin clave, Google es la única entrada');
  // si la sesión se cierra a medio camino no se vincula
  const { j } = await d.pedir('POST', '/api/google/iniciar', { vincular: true }), v = new URL(g.aceptar(j.url, BETO));
  await d.pedir('POST', '/api/salir', { todas: true });
  await d.pedir('GET', v.pathname + v.search);
  assert.match(d.aviso, /sesión se cerró/);
});

test('cerrar todas las sesiones', async () => {
  const a = await nav().entrarConClave(bd, 'ana'), clave = await nuevaClave(bd.q, 'ana');
  await a.pedir('POST', '/api/entrar', { clave }); await a.sesion();
  const b = nav();
  await b.pedir('POST', '/api/entrar', { clave }); await b.sesion();
  await a.pedir('POST', '/api/salir', { todas: true });
  for (const n of [a, b]) assert.equal((await n.pedir('GET', '/api/proyectos')).estado, 401);
});

test('topes globales: con altas simultáneas no se pasa de MAX_USUARIOS; las cuentas existentes siguen', async () => {
  const limites = { ...LIMITES, usuarios: 3, altasPorDia: 100 };
  con({ registro: 'abierto', limites });
  const todos = await Promise.all(Array.from({ length: 8 }, async (_, i) => { const n = nav(); await n.google(g, { sub: `s${i}`, email: `p${i}@ejemplo.test` }); return n; }));
  assert.equal(await usuarios(), 3);
  assert.equal(todos.filter((n) => /llegó a su capacidad/.test(n.aviso)).length, 5);
  const dentro = todos.find((n) => !n.aviso)!;
  assert.equal((await dentro.pedir('GET', '/api/proyectos')).estado, 200);
  // tope de altas por dirección
  await vaciar(bd);
  con({ registro: 'abierto', limites: { ...limites, usuarios: 50, altasPorDia: 2 } });
  for (let i = 0; i < 3; i++) { const n = nav(); await n.google(g, { sub: `t${i}`, email: `t${i}@ejemplo.test` }); if (i === 2) assert.match(n.aviso, /demasiadas cuentas/); }
  assert.equal(await usuarios(), 2);
});

test('espacio: 25 MB para una cuenta nueva, 100 para quien administra, y un total que nadie pasa ni a la vez', async () => {
  const d = await nav().entrarConClave(bd, 'dueño'), n = nav();
  await n.google(g, ANA);
  assert.deepEqual([(await d.sesion()).limites.porUsuario, (await n.sesion()).limites.porUsuario].map((x) => x / 1048576), [100, 25]);
  const uno = await n.subir({ ...defaultProject(), name: 'A' });
  con({ limites: { ...LIMITES, global: uno.bytes * 2.5 } });
  const rs = await Promise.all([d, n, d, n].map((x, i) => x.pedir('POST', '/api/proyectos', mcad({ ...defaultProject(), name: `B${i}` }))));
  assert.deepEqual(rs.map((r) => r.estado).sort(), [201, 507, 507, 507]);
  assert.match(rs.find((r) => r.estado === 507)!.j.error, /plataforma está llena/);
  assert.equal((await n.pedir('GET', '/api/proyectos')).estado, 200);
});

test('variables de entorno', () => {
  const v = opcionesDeEntorno({ GOOGLE_CLIENT_ID: ' x ', CORREOS_PERMITIDOS: ' A@b.c, ,d@e.f', MAX_USUARIOS: '12', VERCEL_PROJECT_PRODUCTION_URL: 'x.vercel.app' });
  assert.equal(v.google, undefined, 'falta el secreto');
  assert.deepEqual([v.correos, v.limites.usuarios, v.registro, v.url], [['a@b.c', 'd@e.f'], 12, 'lista', 'https://x.vercel.app']);
  assert.equal(opcionesDeEntorno({ REGISTRO: 'ABIERTO' }).registro, 'lista', 'solo el valor exacto abre el registro');
});

test('borrar la cuenta: pide confirmación y se lleva todo, sin tocar lo de los demás', async () => {
  con({ registro: 'abierto' });
  const d = await nav().entrarConClave(bd, 'dueño'), n = nav(), otro = nav();
  await n.google(g, ANA); await otro.google(g, BETO);
  const p = await n.subir({ ...defaultProject(), name: 'De Ana' }), suyo = await otro.subir({ ...defaultProject(), name: 'De Beto' });
  await n.pedir('PUT', `/api/proyectos/${p.id}/notas`, { notas: [{ texto: 'x' }] });
  const { token } = (await n.pedir('POST', `/api/proyectos/${p.id}/enlaces`, { dias: null, copia: true })).j;
  const id = (await (async () => { await otro.pedir('POST', '/api/compartidos', {}, { 'x-enlace': token }); return otro.pedir('GET', '/api/compartidos'); })()).j.compartidos[0].id;
  assert.equal((await otro.pedir('POST', `/api/compartidos/${id}/copia`, {})).estado, 201);
  const a = await conectar(n);
  assert.equal((await n.pedir('DELETE', '/api/cuenta', { confirmar: 'sí' })).estado, 400);
  assert.equal((await n.pedir('DELETE', '/api/cuenta', { confirmar: 'BORRAR' }, { 'x-csrf': 'x' })).estado, 403);
  assert.equal((await n.pedir('DELETE', '/api/cuenta', { confirmar: 'BORRAR' })).estado, 200);
  assert.equal((await llamarMcp(s.url, a.acceso, 'tools/list')).estado, 401);
  assert.equal((await nav().pedir('GET', '/api/ver', undefined, { 'x-enlace': token })).estado, 404);
  const quedan = async (t: string) => (await bd.q(`select count(*)::int as n from ${t}`, []))[0].n;
  assert.deepEqual([await quedan('usuarios'), await quedan('proyectos'), await quedan('versiones'), await quedan('enlaces'), await quedan('compartidos'), await quedan('conexiones'), await quedan('oauth_tokens')], [2, 2, 0, 0, 0, 0, 0]);
  assert.deepEqual((await otro.pedir('GET', '/api/proyectos')).j.proyectos.map((x: any) => x.nombre).sort(), ['De Ana (copia)', 'De Beto'], suyo.id);
  assert.equal((await d.pedir('DELETE', '/api/cuenta', { confirmar: 'BORRAR' })).estado, 409, 'la única cuenta que administra no se borra');
});

test('administración: solo quien tiene la marca; ve cuentas y espacio, no proyectos; suspender corta entrada, agentes y enlaces y se deshace', async () => {
  const d = await nav().entrarConClave(bd, 'dueño'), n = nav();
  await n.google(g, ANA);
  assert.equal((await n.pedir('GET', '/api/admin')).estado, 403);
  const p = await n.subir({ ...defaultProject(), name: 'Muy privado' }), a = await conectar(n);
  const { token } = (await n.pedir('POST', `/api/proyectos/${p.id}/enlaces`, { dias: null })).j;
  const r = await d.pedir('GET', '/api/admin');
  assert.ok(!r.texto.includes('Muy privado') && !r.texto.includes(p.id));
  assert.deepEqual(r.j.cuentas.map((c: any) => [c.nombre, c.proyectos, c.admin]), [['dueño', 0, true], ['Ana@ejemplo.test', 1, false]]);
  assert.ok(r.j.bytes > 0);
  const [yo, ana] = r.j.cuentas, estados = async () => [(await n.pedir('GET', '/api/proyectos')).estado, (await llamarMcp(s.url, a.acceso, 'tools/list')).estado, (await nav().pedir('GET', '/api/ver', undefined, { 'x-enlace': token })).estado];
  assert.equal((await n.pedir('PUT', `/api/admin/${yo.id}`, { suspender: true })).estado, 403);
  assert.equal((await d.pedir('PUT', `/api/admin/${yo.id}`, { suspender: true })).estado, 404, 'no se suspende a quien administra');
  assert.deepEqual(await estados(), [200, 200, 200]);
  assert.equal((await d.pedir('PUT', `/api/admin/${ana.id}`, { suspender: true })).estado, 200);
  assert.deepEqual(await estados(), [401, 401, 404]);
  const otra = nav();
  await otra.google(g, ANA);
  assert.match(otra.aviso, /suspendida/);
  assert.equal((await d.pedir('GET', `/api/proyectos/${p.id}/ver`)).estado, 404, 'administrar no da acceso a los proyectos');
  await d.pedir('PUT', `/api/admin/${ana.id}`, { suspender: false });
  assert.deepEqual(await estados(), [200, 200, 200]);
});

test('descargar el .mcad: es el archivo completo y solo lo recibe su dueño', async () => {
  const n = await nav().entrarConClave(bd, 'ana'), b = await nav().entrarConClave(bd, 'beto'), p = await n.subir({ ...defaultProject(), name: 'Cocina «ñ» / 1' });
  const r = await n.pedir('GET', `/api/proyectos/${p.id}/archivo`);
  assert.deepEqual(parseMcad(r.texto), { ...defaultProject(), name: 'Cocina «ñ» / 1' });
  assert.match(r.r.headers.get('content-disposition')!, /^attachment; filename="proyecto\.mcad"; filename\*=UTF-8''Cocina%20%C2%AB%C3%B1/);
  assert.equal((await b.pedir('GET', `/api/proyectos/${p.id}/archivo`)).estado, 404);
});

test('vincular, borrar la cuenta y guardar proyectos a la vez no se bloquean entre sí', async () => {
  const d = await nav().entrarConClave(bd, 'dueño'), n = await nav().entrarConClave(bd, 'ana');
  const p = await d.subir({ ...defaultProject(), name: 'x' });
  for (let i = 0; i < 5; i++) {
    const { j } = await d.pedir('POST', '/api/google/iniciar', { vincular: true }), v = new URL(g.aceptar(j.url, BETO));
    const rs = await Promise.all([d.pedir('GET', v.pathname + v.search), ...[1, 2, 3].map((k) => d.pedir('PUT', `/api/proyectos/${p.id}/notas`, { notas: [{ texto: `${i}${k}` }] })), n.pedir('POST', '/api/proyectos', mcad(defaultProject()))]);
    assert.ok(rs.every((r) => r.estado < 300), JSON.stringify(rs.map((r) => [r.estado, r.j?.error])));
  }
  const fin = await Promise.all([n.pedir('POST', '/api/proyectos', mcad(defaultProject())), n.pedir('DELETE', '/api/cuenta', { confirmar: 'BORRAR' })]);
  assert.equal(fin[1].estado, 200);
  assert.notEqual(fin[0].estado, 503);
});
