import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { BD } from './bd';
import type { Opciones } from './opciones';

const TIPOS: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
type Ruta = { src?: string; handle?: string; dest?: string; headers?: Record<string, string>; continue?: boolean };

/** Imita a Vercel sirviendo su misma carpeta de salida: rutas y cabeceras de config.json, archivos de static y la función compilada. */
export async function servir(salida: string, bd: BD, puerto: number, op?: Partial<Opciones>): Promise<{ url: string; cerrar: () => Promise<void> }> {
  const { routes } = JSON.parse(fs.readFileSync(path.join(salida, 'config.json'), 'utf8')) as { routes: Ruta[] };
  const estaticos = path.join(salida, 'static');
  const funcion = createRequire(import.meta.url)(path.join(salida, 'functions', 'api.func', 'index.js')) as typeof import('./funcion');
  const api = funcion.manejadorCon(bd, op);
  const servidor = http.createServer((req, res) => {
    let ruta = (req.url ?? '/').split('?')[0];
    for (const r of routes) {
      const m = r.src && new RegExp(`^${r.src}$`).exec(ruta);
      if (!m) continue;
      for (const [k, v] of Object.entries(r.headers ?? {})) res.setHeader(k, v);
      if (r.continue) continue;
      if (r.dest) ruta = r.dest.replace('$1', m[1] ?? '');
      break;
    }
    if (ruta === '/api') { void api(req, res); return; }
    const archivo = path.join(estaticos, path.normalize(decodeURIComponent(ruta === '/' ? '/index.html' : ruta)));
    if (!archivo.startsWith(estaticos + path.sep) || !fs.existsSync(archivo) || !fs.statSync(archivo).isFile()) { res.statusCode = 404; res.end('No existe'); return; }
    res.setHeader('content-type', TIPOS[path.extname(archivo)] ?? 'application/octet-stream');
    if (!res.hasHeader('cache-control')) res.setHeader('cache-control', 'public, max-age=0, must-revalidate');
    fs.createReadStream(archivo).pipe(res);
  });
  await new Promise<void>((ok, mal) => servidor.once('error', mal).listen(puerto, '127.0.0.1', ok));
  return {
    url: `http://localhost:${(servidor.address() as { port: number }).port}`,
    cerrar: () => new Promise((ok) => { servidor.close(() => ok()); servidor.closeAllConnections(); }),
  };
}
