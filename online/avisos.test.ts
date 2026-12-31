import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { projectWithRoom } from '../src/core/testPlan';
import type { BD } from './servidor/bd';
import { opcionesDeEntorno, type Opciones } from './servidor/opciones';
import { abrirBase, googleSimulado, levantar, Navegador, vaciar, type GoogleSimulado, type Servidor } from './pruebas';

const CLAVE = 're_clave_de_prueba';
let bd: BD, s: Servidor, g: GoogleSimulado, admin: Navegador, enviados: { url: string; init: any; cuerpo: any }[], responder: () => Promise<Response>;
before(async () => { bd = await abrirBase(); g = await googleSimulado(); s = await levantar(bd); });
after(async () => { await s.cerrar(); await g.cerrar(); await bd.cerrar(); });
const op = (mas: Partial<Opciones> = {}): Partial<Opciones> => ({
  google: g.config, url: s.url, correo: { clave: CLAVE, para: 'admin@ejemplo.test', de: 'MuebleCAD <onboarding@resend.dev>' },
  buscar: (async (url: any, init: any) => { if (!String(url).includes('resend')) return fetch(url, init); enviados.push({ url: String(url), init, cuerpo: JSON.parse(init.body) }); return responder(); }) as typeof fetch, ...mas,
});
beforeEach(async () => {
  await vaciar(bd); enviados = []; responder = async () => new Response('{}');
  s.cambiar(op());
  admin = await new Navegador(s.url).entrarConClave(bd, 'ana'); // la primera cuenta administra
});
/** El envío va después de responder: se espera a que ocurra, o a comprobar que no ocurre. */
const esperar = async (f: () => boolean) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((ok) => setTimeout(ok, 20)); assert.ok(f(), 'no ocurrió'); };
const calma = () => new Promise((ok) => setTimeout(ok, 150));
const pedirAcceso = (n: number) => new Navegador(s.url).google(g, { sub: `s${n}`, email: `persona${n}@ejemplo.test` });
const pasa = (min: number) => bd.q("update avisos_correo set ultimo = ultimo - $1 * interval '1 minute'", [min]);
async function proyecto(n: Navegador) {
  const p = await n.subir(projectWithRoom()), { token } = (await n.pedir('POST', `/api/proyectos/${p.id}/enlaces`, { dias: null, comentarios: 'escribir' })).j;
  return { id: p.id as string, comentar: (texto: string) => new Navegador(s.url).pedir('POST', '/api/ver/comentarios', { texto, nombre: 'Pedro' }, { 'x-enlace': token }) };
}

test('avisa solo cuántas hay y dónde verlas; agrupa lo que llega seguido y lo suma en el siguiente', async () => {
  await pedirAcceso(1); await esperar(() => enviados.length === 1);
  const [m] = enviados;
  assert.equal(m.url, 'https://api.resend.com/emails');
  assert.equal(m.init.headers.authorization, `Bearer ${CLAVE}`);
  assert.deepEqual(m.cuerpo.to, ['admin@ejemplo.test']);
  assert.match(m.cuerpo.subject, /1 solicitud de acceso$/);
  assert.ok(m.cuerpo.text.includes(`${s.url}/`));
  const p = await proyecto(admin);
  await pedirAcceso(2); assert.equal((await p.comentar('texto secreto')).estado, 201); await p.comentar('otro'); await calma();
  assert.equal(enviados.length, 1);
  await pasa(11); await pedirAcceso(3); await esperar(() => enviados.length === 2);
  assert.match(enviados[1].cuerpo.subject, /2 solicitudes de acceso y 2 comentarios nuevos$/);
  for (const e of enviados) assert.doesNotMatch(e.init.body.replaceAll('admin@ejemplo.test', ''), /persona|secreto|Pedro|ejemplo\.test/);
  await pasa(11); await pedirAcceso(3); await calma();
  assert.equal(enviados.length, 2, 'insistir no genera otro');
});

test('simultáneos: un solo correo; y un tope al día', async () => {
  await Promise.all([1, 2, 3, 4, 5].map(pedirAcceso)); await esperar(() => enviados.length === 1); await calma();
  assert.equal(enviados.length, 1);
  await bd.q('update avisos_correo set enviados = 10', []); await pasa(11);
  await pedirAcceso(6); await calma();
  assert.equal(enviados.length, 1);
  await bd.q("update avisos_correo set dia = current_date - 1", []);
  await pedirAcceso(7); await esperar(() => enviados.length === 2);
});

test('solo los comentarios de otras personas en proyectos de quien administra', async () => {
  const otra = await new Navegador(s.url).entrarConClave(bd, 'eva'), ajeno = await proyecto(otra), mio = await proyecto(admin);
  await ajeno.comentar('hola'); await admin.pedir('POST', `/api/proyectos/${mio.id}/comentarios`, { texto: 'nota mía' }); await calma();
  assert.equal(enviados.length, 0);
  await mio.comentar('hola'); await esperar(() => enviados.length === 1);
  assert.match(enviados[0].cuerpo.subject, /: 1 comentario nuevo$/);
});

test('si el envío falla o se cuelga, se guarda igual, no demora, se reintenta y la clave no queda en los registros', async (t) => {
  const registros: string[] = [];
  t.mock.method(console, 'error', (...a: unknown[]) => { registros.push(a.map(String).join(' ')); });
  responder = async () => { throw new Error(`falló con ${CLAVE}`); };
  await pedirAcceso(1); await esperar(() => registros.length > 0);
  assert.equal((await bd.q('select count(*)::int as n from solicitudes', []))[0].n, 1);
  await esperar(() => true); await calma();
  assert.equal((await admin.pedir('GET', '/api/admin')).j.avisos.fallo, true);
  responder = async () => new Response(CLAVE, { status: 500 }); await pasa(11);
  await pedirAcceso(2); await esperar(() => registros.length > 1); await calma();
  assert.ok(!registros.join().includes(CLAVE) && !registros.join().includes('persona'), registros.join());
  let soltar = () => {}; responder = () => new Promise((ok) => { soltar = () => ok(new Response('{}')); }); await pasa(11);
  const t0 = performance.now(); await pedirAcceso(3);
  assert.ok(performance.now() - t0 < 2000, 'no espera al servicio de correo');
  await esperar(() => enviados.length === 3); soltar();
  assert.match(enviados[2].cuerpo.subject, /3 solicitudes/);
});

test('sin configurar, o apagados desde el panel, no se envía nada y todo funciona; solo quien administra los cambia', async () => {
  s.cambiar(op({ correo: undefined })); await pedirAcceso(1);
  assert.equal((await admin.pedir('GET', '/api/admin')).j.avisos.configurado, false);
  s.cambiar(op({ url: undefined })); await pedirAcceso(2); await calma();
  assert.equal(enviados.length, 0, 'sin dirección fija no se envía: la de la petición se puede falsear');
  s.cambiar(op());
  const otra = await new Navegador(s.url).entrarConClave(bd, 'eva');
  await esperar(() => enviados.length === 1); // al configurarlo, cualquier actividad saca lo que estaba pendiente
  assert.match(enviados[0].cuerpo.subject, /2 solicitudes/);
  await calma(); enviados = []; await pasa(11);
  assert.equal((await otra.pedir('PUT', '/api/admin/avisos', { activo: false })).estado, 403);
  assert.deepEqual((await admin.pedir('PUT', '/api/admin/avisos', { activo: false })).j.avisos, { configurado: true, activo: false, fallo: false });
  await pedirAcceso(3); await calma(); assert.equal(enviados.length, 0);
  await admin.pedir('PUT', '/api/admin/avisos', { activo: true });
  await pedirAcceso(4); await esperar(() => enviados.length === 1);
  assert.match(enviados[0].cuerpo.subject, /: 1 solicitud/, 'lo que pasó apagados no se avisa');
  const o = opcionesDeEntorno({ RESEND_API_KEY: 'x', AVISOS_PARA: 'a@b.cl' });
  assert.equal(o.correo?.de, 'MuebleCAD <onboarding@resend.dev>');
  assert.equal(opcionesDeEntorno({ RESEND_API_KEY: 'x' }).correo, undefined);
});
