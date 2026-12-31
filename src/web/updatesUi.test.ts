import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, type UpdateState } from './updatesUi';

const s = (x: Partial<UpdateState>): UpdateState => ({ fase: 'quieta', version: '0.2.1', ...x });

test('actualizaciones: cada fase ofrece solo la acción que corresponde', () => {
  assert.equal(describe(s({})).action?.do, 'buscar');
  assert.equal(describe(s({ fase: 'disponible', nueva: '0.3.0', bytes: 100 * 1048576 })).action?.do, 'descargar');
  assert.equal(describe(s({ fase: 'lista', nueva: '0.3.0' })).action?.do, 'instalar');
  for (const fase of ['buscando', 'descargando', 'instalando', 'desactivada'] as const) assert.equal(describe(s({ fase, nueva: '0.3.0' })).action, null, fase);
  assert.equal(describe(s({ fase: 'error', mensaje: 'x' })).action?.do, 'buscar');
  assert.equal(describe(s({ fase: 'error', mensaje: 'x', nueva: '0.3.0' })).action?.do, 'descargar');
});

test('actualizaciones: antes de instalar avisa de los agentes conectados y del archivo .mcad', () => {
  const lista = s({ fase: 'lista', nueva: '0.3.0' });
  assert.match(describe(lista).text, /\.mcad/);
  assert.doesNotMatch(describe(lista).text, /agente/);
  assert.match(describe(lista, 1).text, /un agente conectado/);
  assert.match(describe(lista, 3).text, /3 agentes conectados/);
  assert.match(describe(lista, -1).text, /Si hay un agente/);
});
