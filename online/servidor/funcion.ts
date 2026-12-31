import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { crearApp, type App } from './app';
import { abrirPg, type BD } from './bd';

export { envolverPglite } from './bd';

/** Pasa las peticiones de Node (Vercel y servidor local) a la API estándar. */
export function crearManejador(app: () => Promise<App>) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    // en Vercel la dirección del visitante la pone la plataforma; fuera de ahí esas cabeceras las podría inventar cualquiera
    const ip = (process.env.VERCEL && String(req.headers['x-real-ip'] ?? '')) || req.socket?.remoteAddress || '';
    const cabeceras = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !k.startsWith(':')) cabeceras.set(k, Array.isArray(v) ? v.join(', ') : v);
    const conCuerpo = req.method !== 'GET' && req.method !== 'HEAD';
    let r: Response;
    try {
      const peticion = new Request(new URL(req.url ?? '/', 'http://interno'), { method: req.method, headers: cabeceras, ...(conCuerpo ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } : {}) } as RequestInit);
      r = await (await app())(peticion, ip);
    } catch (e) {
      console.error('Error al atender:', (e as Error).message);
      r = new Response(JSON.stringify({ error: 'El servicio no está disponible por ahora. Inténtalo de nuevo en unos minutos.' }), { status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
    }
    res.statusCode = r.status;
    r.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await r.arrayBuffer()));
  };
}

/** Manejador con una base ya abierta: lo usan el servidor local y las pruebas con este mismo archivo compilado. */
export const manejadorCon = (bd: BD) => { const app = crearApp(bd); return crearManejador(async () => app); };

let app: Promise<App> | undefined;
/** Entrada de Vercel. */
export default crearManejador(() => (app ??= (async () => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Falta la variable DATABASE_URL');
  return crearApp(await abrirPg(url));
})().catch((e) => { app = undefined; throw e; })));
