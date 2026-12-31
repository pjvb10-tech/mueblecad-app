import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { defaultProject } from '../src/core/types';
import { aPublico } from './publico';
import { envolverPglite } from './servidor/bd';
import { migrar } from './servidor/migrar';
import { resumen, secreto } from './servidor/seguridad';
import { levantar, mcad, Navegador } from './pruebas';

test('una base de la etapa 1 con datos pasa a la etapa 2 sin perder nada', async () => {
  const bd = envolverPglite(await PGlite.create());
  assert.deepEqual(await migrar(bd, '001'), ['001-inicial.sql']);
  const clave = secreto(), token = secreto(), p = { ...defaultProject(), name: 'De antes' };
  const publico = JSON.stringify(aPublico(p, { catalogo: [], notas: [], texturas: [], actualizado: new Date() }));
  await bd.q('insert into usuarios (nombre, clave_hash) values ($1, $2)', ['dueño', resumen(clave)]);
  await bd.q(`insert into proyectos (usuario_id, nombre, contenido, publico, publico_etag, publico_version) select id, 'De antes', $1, $2, '"x"', 1 from usuarios`, [mcad(p), mcad(JSON.parse(publico))]);
  await bd.q('insert into enlaces (proyecto_id, token_hash) select id, $1 from proyectos', [resumen(token)]);
  assert.ok((await migrar(bd)).length >= 1);
  assert.deepEqual((await bd.q('select admin, tope_bytes::int as tope, google_sub, suspendido from usuarios', []))[0], { admin: true, tope: 104857600, google_sub: null, suspendido: null });
  const s = await levantar(bd), n = new Navegador(s.url);
  try {
    assert.equal((await n.pedir('POST', '/api/entrar', { clave })).estado, 200);
    await n.sesion();
    const [q] = (await n.pedir('GET', '/api/proyectos')).j.proyectos;
    assert.deepEqual([q.nombre, q.revision, q.enlaces.length], ['De antes', 1, 1]);
    assert.equal((await n.pedir('GET', '/api/ver', undefined, { 'x-enlace': token })).estado, 200);
    assert.equal((await n.pedir('PUT', `/api/proyectos/${q.id}/notas`, { notas: [{ texto: 'x' }] }, { 'x-revision': '1' })).estado, 200);
    assert.equal((await n.pedir('GET', `/api/proyectos/${q.id}/versiones`)).j.versiones.length, 1);
  } finally { await s.cerrar(); await bd.cerrar(); }
});
