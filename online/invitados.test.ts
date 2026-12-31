import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { defaultProject } from '../src/core/types';
import type { BD } from './servidor/bd';
import { claveCorreo, leerCorreo } from './servidor/correos';
import { LIMITES } from './servidor/limites';
import type { Opciones } from './servidor/opciones';
import { abrirBase, googleSimulado, levantar, Navegador, vaciar, type GoogleSimulado, type Servidor } from './pruebas';

let bd: BD, g: GoogleSimulado, s: Servidor, d: Navegador;
const CARLA = { sub: '2001', email: 'carla@example.com' }, FIJA = { sub: '2002', email: 'fija@example.com' };
const con = (o: Partial<Opciones> = {}) => s.cambiar({ google: g.config, registro: 'lista', correos: ['fija@example.com'], ...o });
const nav = () => new Navegador(s.url);
const invitar = (correo: unknown, nota?: string, n = d) => n.pedir('POST', '/api/admin/invitados', { correo, nota });
const lista = async () => (await d.pedir('GET', '/api/admin')).j;
const probar = async (p: { sub: string; email: string; email_verified?: boolean }) => { const n = nav(); await n.google(g, p); return { n, entro: !!(await n.sesion()).cuenta }; };

before(async () => { bd = await abrirBase(); g = await googleSimulado(); s = await levantar(bd); });
after(async () => { await s.cerrar(); await g.cerrar(); await bd.cerrar(); });
beforeEach(async () => { await vaciar(bd); await bd.q('delete from invitados', []); con(); d = await nav().entrarConClave(bd, 'dueño'); });

// las direcciones de Gmail llevan guion bajo, que Gmail no admite: no pueden ser de nadie
test('correos: se normalizan al escribir y se comparan como los distingue Gmail', () => {
  for (const [a, b] of [[' Ana.Perez@Example.COM ', 'ana.perez@example.com'], ['mailto:ana@example.com', 'ana@example.com'], ['\u200bana@example.com\u202c', 'ana@example.com'], ["o'neil+x@sub.example.com", "o'neil+x@sub.example.com"]]) assert.equal(leerCorreo(a), b);
  for (const x of ['', 'ana', 'ana@', '@example.com', 'ana@example', 'a na@example.com', 'ana@@example.com', 'a..b@example.com', '.a@example.com', 'ana@-x.com', 'Ana <ana@example.com>', 'a@example.com,b@example.com', 'аna@example.com', `${'a'.repeat(65)}@example.com`, `a@${'b'.repeat(260)}.com`, null, 5, {}]) assert.equal(leerCorreo(x), null, String(x));
  assert.equal(claveCorreo('N_o.Existe+obra@GoogleMail.com'), claveCorreo('n_oexiste@gmail.com'));
  assert.notEqual(claveCorreo('a.na@example.com'), claveCorreo('ana@example.com'));
});

test('invitar deja entrar de inmediato; sin invitación no se crea nada; quitarla lo vuelve a impedir', async () => {
  let x = await probar(CARLA);
  assert.ok(!x.entro);
  assert.match(x.n.aviso, /solicitud de acceso se envió/);
  const r = await invitar('  Carla@Example.com ', 'maestra');
  assert.deepEqual([r.estado, r.j], [201, { correo: 'carla@example.com', resultado: 'nueva' }]);
  let l = await lista();
  assert.deepEqual(l.invitados.map((i: any) => [i.correo, i.nota, i.cuenta]), [['carla@example.com', 'maestra', null]]);
  assert.deepEqual(l.fijos, [{ correo: 'fija@example.com', cuenta: null }]);
  assert.ok(!(await probar({ ...CARLA, email_verified: false })).entro, 'sin verificar no vale');
  assert.ok(!(await probar({ sub: '1', email: 'otra@example.com' })).entro);
  assert.equal((await d.pedir('DELETE', `/api/admin/invitados/${l.invitados[0].id}`)).estado, 200);
  assert.ok(!(await probar(CARLA)).entro);
  await invitar(CARLA.email);
  assert.ok((await probar(CARLA)).entro);
  assert.ok((await probar(FIJA)).entro, 'CORREOS_PERMITIDOS sigue valiendo');
  l = await lista();
  assert.ok(l.invitados[0].cuenta && l.fijos[0].cuenta);
  assert.ok(!l.invitados[0].cuenta.suspendida);
});

test('quitar la invitación de quien ya entró no le corta el acceso ni toca sus proyectos; suspender sí', async () => {
  await invitar(CARLA.email);
  const { n } = await probar(CARLA), p = await n.subir({ ...defaultProject(), name: 'Suyo' }), [i] = (await lista()).invitados;
  await d.pedir('DELETE', `/api/admin/invitados/${i.id}`);
  assert.equal((await n.pedir('GET', '/api/proyectos')).j.proyectos[0].id, p.id);
  assert.ok((await probar(CARLA)).entro);
  assert.equal((await invitar(CARLA.email)).j.resultado, 'con cuenta');
  assert.equal((await d.pedir('PUT', `/api/admin/${i.cuenta.id}`, { suspender: true })).estado, 200);
  assert.ok(!(await probar(CARLA)).entro);
  assert.equal((await n.pedir('GET', '/api/proyectos')).estado, 401);
  await d.pedir('PUT', `/api/admin/${i.cuenta.id}`, { suspender: false });
  assert.equal((await n.pedir('GET', '/api/proyectos')).j.proyectos[0].id, p.id);
});

test('repetir no es un error: mismo correo, variante de Gmail o correo fijo', async () => {
  await invitar('no_existe.x@gmail.com', 'una');
  const r = await invitar('No_ExisteX+casa@gmail.com', '');
  assert.deepEqual([r.estado, r.j], [201, { correo: 'no_existe.x@gmail.com', resultado: 'repetida' }]);
  await invitar('no_existex@gmail.com', 'dos');
  assert.deepEqual((await lista()).invitados.map((i: any) => [i.correo, i.nota]), [['no_existe.x@gmail.com', 'dos']]);
  assert.equal((await invitar('Fija@example.com')).j.resultado, 'fija');
  assert.equal((await lista()).invitados.length, 1);
  assert.ok((await probar({ sub: '3', email: 'no_existex@gmail.com' })).entro);
  for (const malo of ['no es correo', '', undefined, 7]) assert.equal((await invitar(malo)).estado, 422);
});

test('solo quien administra, con sesión, ficha y desde el propio sitio', async () => {
  await invitar(CARLA.email);
  const [i] = (await lista()).invitados, { n } = await probar(CARLA), RUTAS = [['GET', '/api/admin'], ['POST', '/api/admin/invitados', { correo: 'x@example.com' }], ['DELETE', `/api/admin/invitados/${i.id}`]] as const;
  for (const [m, r, c] of RUTAS) {
    const x = await n.pedir(m, r, c);
    assert.equal(x.estado, 403, `${m} ${r}`);
    assert.ok(!x.texto.includes('example.com'));
    assert.equal((await nav().pedir(m, r, c)).estado, 401);
    if (m === 'GET') continue;
    assert.equal((await d.pedir(m, r, c, { 'x-csrf': 'x' })).estado, 403);
    assert.equal((await d.pedir(m, r, c, { origin: 'https://example.org' })).estado, 403);
  }
  assert.equal((await lista()).invitados.length, 1);
  assert.equal((await d.pedir('DELETE', '/api/admin/invitados/5f0c7a7e-0000-4000-8000-000000000000')).estado, 404);
});

test('nada revela quién está invitado: ni la entrada, ni los avisos, ni los registros', async (t) => {
  const registros: string[] = [];
  for (const k of ['log', 'error', 'warn'] as const) t.mock.method(console, k, (...a: unknown[]) => { registros.push(a.join(' ')); });
  await invitar('secreta@example.com');
  assert.deepEqual(Object.keys((await nav().pedir('GET', '/api/entrada')).j).sort(), ['contacto', 'google', 'solicitud']);
  const a = await probar({ sub: '11', email: 'uno@example.com' }), b = await probar({ sub: '12', email: 'dos@example.com' });
  assert.equal(a.n.aviso, b.n.aviso);
  assert.ok(!a.n.aviso.includes('@'));
  await invitar('mal@@example.com');
  assert.ok(!registros.some((r) => r.includes('@')), registros.join('\n'));
});

test('topes: máximo de invitados aunque lleguen a la vez, frecuencia, y MAX_USUARIOS sigue mandando', async () => {
  con({ limites: { ...LIMITES, invitados: 3 } });
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => invitar(`p${i}@example.com`)));
  assert.deepEqual(rs.map((r) => r.estado).sort(), [201, 201, 201, 409, 409, 409, 409, 409]);
  assert.match(rs.find((r) => r.estado === 409)!.j.error, /Quita alguna/);
  assert.equal((await invitar((await lista()).invitados[0].correo)).estado, 201, 'repetir con la lista llena no falla');
  con({ limites: { ...LIMITES, invitacionesPorHora: 9 } });
  assert.equal((await invitar('z@example.com')).estado, 429);
  await bd.q('delete from intentos', []);
  con({ limites: { ...LIMITES, usuarios: 1 } });
  await invitar(CARLA.email);
  const x = await probar(CARLA);
  assert.match(x.n.aviso, /llegó a su capacidad/);
});

test('registro abierto no necesita invitación; borrar la cuenta borra también la invitación', async () => {
  con({ registro: 'abierto', correos: [] });
  assert.ok((await probar({ sub: '4', email: 'libre@example.com' })).entro);
  con();
  await invitar(CARLA.email);
  const { n } = await probar(CARLA);
  assert.equal((await n.pedir('DELETE', '/api/cuenta', { confirmar: 'BORRAR' })).estado, 200);
  assert.deepEqual((await lista()).invitados, []);
  assert.ok(!JSON.stringify(await bd.q('select * from invitados', [])).includes('carla'));
  assert.ok(!(await probar(CARLA)).entro);
});
