import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { envolverPglite } from './servidor/bd';
import { nuevaClave } from './servidor/dueno';
import { manejadorCon } from './servidor/funcion';
import { migrar } from './servidor/migrar';

test('por HTTP: un archivo que se pasa del tope recibe el mensaje, no una conexión cortada', async () => {
  const bd = envolverPglite(await PGlite.create());
  await migrar(bd);
  const clave = await nuevaClave(bd.q, 'ana');
  const s = http.createServer(manejadorCon(bd));
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${(s.address() as { port: number }).port}`;
  try {
    const r = await fetch(`${origin}/api/entrar`, { method: 'POST', headers: { origin }, body: JSON.stringify({ clave }) });
    const cookie = r.headers.get('set-cookie')!.split(';')[0];
    const { csrf } = await (await fetch(`${origin}/api/sesion`, { headers: { cookie } })).json() as { csrf: string };
    const grande = new Uint8Array(6 * 1024 * 1024);
    const porTrozos = () => new ReadableStream({ start(c) { for (let i = 0; i < 6; i++) c.enqueue(grande.subarray(0, 1024 * 1024)); c.close(); } });
    for (const body of [grande, porTrozos()]) {
      const x = await fetch(`${origin}/api/proyectos`, { method: 'POST', headers: { origin, cookie, 'x-csrf': csrf }, body, duplex: 'half' } as RequestInit);
      assert.equal(x.status, 413);
      assert.match((await x.json() as { error: string }).error, /demasiado grande/);
    }
  } finally { s.close(); s.closeAllConnections(); await bd.cerrar(); }
});
