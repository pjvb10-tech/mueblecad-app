// MCP por Streamable HTTP, solo en 127.0.0.1 y con token. Corre en un proceso propio (server/mcp.ts --http) que lanza la app,
// de modo que una herramienta pesada no congela la ventana y al cerrar la app se cierra también el servidor.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import httpConfig from './mcpHttpConfig.cjs';

const HOST = '127.0.0.1';
/** Cuerpo máximo de una petición: deja pasar una textura de 15 MB en base64 (add_texture) y poco más. */
export const MAX_BODY = 24 * 1024 * 1024;
const MAX_SESSIONS = 32;
const IDLE_MS = 6 * 60 * 60 * 1000;
/** Sin un canal abierto, un cliente cuenta como conectado durante este tiempo desde su última petición. */
const RECENT_MS = 2 * 60 * 1000;

export interface HttpClientInfo { name: string; version: string; connected: boolean; lastSeen: number }
interface Session { transport: StreamableHTTPServerTransport; server: McpServer; lastSeen: number; streams: number }

export interface McpHttpOptions {
  port: number;
  token: string;
  createServer: () => McpServer;
  onClients?: (clients: HttpClientInfo[]) => void;
  maxBody?: number;
}
export interface McpHttpServer {
  port: number;
  url: string;
  clients(): HttpClientInfo[];
  /** Cambia el token y cierra las sesiones abiertas con el anterior. */
  setToken(token: string): Promise<void>;
  close(): Promise<void>;
}

const sha = (s: string) => createHash('sha256').update(s).digest();
/** Compara en tiempo constante; se comparan los hash para que tampoco se filtre la longitud. */
const sameToken = (header: string | undefined, expected: Buffer) => {
  const m = /^Bearer +(\S+)$/i.exec(header ?? '');
  return timingSafeEqual(sha(m?.[1] ?? ''), expected) && !!m;
};

/** ¿Hay ya alguien atendiendo en ese puerto? En Windows, listen() en 127.0.0.1 puede funcionar aunque otro programa escuche en 0.0.0.0. */
const inUse = (port: number) => new Promise<boolean>((resolve) => {
  const s = net.connect({ host: HOST, port });
  const done = (v: boolean) => { s.destroy(); resolve(v); };
  s.setTimeout(1000, () => done(false));
  s.once('connect', () => done(true));
  s.once('error', () => done(false));
});

export async function startMcpHttp(opts: McpHttpOptions): Promise<McpHttpServer> {
  if (!httpConfig.validToken(opts.token)) throw new Error('Falta un token válido para el MCP por HTTP.');
  const maxBody = opts.maxBody ?? MAX_BODY;
  let expected = sha(opts.token);
  let port = opts.port;
  let closing = false;
  const sessions = new Map<string, Session>();

  const isOn = (s: Session) => s.streams > 0 || Date.now() - s.lastSeen < RECENT_MS;
  const clients = () => [...sessions.values()].map((s) => {
    const v = s.server.server.getClientVersion();
    return { name: String(v?.name ?? 'cliente').slice(0, 60), version: String(v?.version ?? '').slice(0, 20), connected: isOn(s), lastSeen: s.lastSeen };
  });
  let lastReport = '[]';
  const report = () => {
    const list = clients();
    const sig = JSON.stringify(list.map((c) => [c.name, c.version, c.connected]));
    if (sig !== lastReport) { lastReport = sig; opts.onClients?.(list); }
  };
  const drop = async (id: string) => {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    try { await s.server.close(); } catch { /* ya estaba cerrada */ }
    report();
  };

  const deny = (req: http.IncomingMessage, res: http.ServerResponse, code: number, message: string, headers: http.OutgoingHttpHeaders = {}) => {
    // sin leer el cuerpo: se responde y se corta la conexión
    res.writeHead(code, { 'content-type': 'application/json', connection: 'close', ...headers });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
    req.resume();
  };

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    // DNS rebinding: una web que apunte su dominio a 127.0.0.1 llega con su propio Host; y un navegador siempre manda Origin en POST.
    const host = String(req.headers.host ?? '').toLowerCase();
    if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) return deny(req, res, 403, 'Host no permitido.');
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${host}`) return deny(req, res, 403, 'Origin no permitido.');
    if ((req.url ?? '').split('?')[0] !== '/mcp') return deny(req, res, 404, 'No existe. El MCP está en /mcp.');
    if (!sameToken(req.headers.authorization, expected)) return deny(req, res, 401, 'Falta el token o no es válido.', { 'www-authenticate': 'Bearer' });
    if (!['GET', 'POST', 'DELETE'].includes(req.method ?? '')) return deny(req, res, 405, 'Método no permitido.', { allow: 'GET, POST, DELETE' });
    if (Number(req.headers['content-length'] ?? 0) > maxBody) return deny(req, res, 413, 'Petición demasiado grande.');

    const id = req.headers['mcp-session-id'];
    if (id !== undefined) {
      const s = typeof id === 'string' ? sessions.get(id) : undefined;
      if (!s) return deny(req, res, 404, 'La sesión ya no existe: vuelve a conectar.'); // el cliente debe iniciar otra (así lo pide la especificación)
      s.lastSeen = Date.now();
      s.streams++;
      res.once('close', () => { s.streams--; s.lastSeen = Date.now(); report(); });
      report();
      return s.transport.handleRequest(req, res);
    }
    if (req.method !== 'POST') return deny(req, res, 400, 'Falta la cabecera Mcp-Session-Id.');

    // Sin sesión: el transporte solo acepta «initialize»; con cualquier otra cosa responde 400 y se descarta el servidor recién creado.
    const server = opts.createServer();
    let opened: string | null = null;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      maxRequestBodySize: maxBody,
      onsessioninitialized: async (sid) => {
        if (closing) return;
        opened = sid;
        if (sessions.size >= MAX_SESSIONS) {
          const oldest = [...sessions].sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0];
          await drop(oldest[0]);
        }
        sessions.set(sid, { transport, server, lastSeen: Date.now(), streams: 0 });
      },
    });
    transport.onclose = () => { if (opened && sessions.delete(opened)) report(); };
    await server.connect(transport);
    // el nombre del cliente se conoce cuando el servidor procesa «initialize»
    server.server.oninitialized = report;
    await transport.handleRequest(req, res);
    if (!opened) await server.close();
  };

  const web = http.createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) deny(req, res, 500, 'Error interno.'); else res.destroy(); });
  });
  if (port && await inUse(port)) throw Object.assign(new Error(`El puerto ${port} está ocupado por otro programa.`), { code: 'EADDRINUSE' });
  await new Promise<void>((resolve, reject) => {
    web.once('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EADDRINUSE' || e.code === 'EACCES'
      ? Object.assign(new Error(`El puerto ${port} está ocupado o reservado por otro programa.`), { code: 'EADDRINUSE' }) : e));
    web.listen({ port, host: HOST, exclusive: true }, resolve);
  });
  port = (web.address() as net.AddressInfo).port;

  const sweep = setInterval(() => {
    for (const [id, s] of sessions) if (!s.streams && Date.now() - s.lastSeen > IDLE_MS) void drop(id);
    report();
  }, 15_000);
  sweep.unref();

  return {
    port,
    url: `http://${HOST}:${port}/mcp`,
    clients,
    async setToken(token) {
      if (!httpConfig.validToken(token)) throw new Error('Token no válido.');
      expected = sha(token);
      await Promise.all([...sessions.keys()].map(drop));
    },
    async close() {
      if (closing) return;
      closing = true;
      clearInterval(sweep);
      const done = new Promise<void>((r) => web.close(() => r()));
      await Promise.all([...sessions.keys()].map(drop));
      web.closeAllConnections();
      await done;
    },
  };
}

/** Mensajes entre la app (server/mcpHttpManager.cjs) y este proceso. El token viaja por el canal IPC, nunca por argumentos ni registros. */
type FromApp = { type: 'start'; port: number; token: string } | { type: 'token'; token: string } | { type: 'stop' };

/** Punto de entrada de `mcp.ts --http`: con canal IPC obedece a la app; sin él (npm run mcp:http) usa la configuración de la carpeta de datos. */
export async function runHttpProcess(createServer: () => McpServer, dataDir: string): Promise<void> {
  let running: McpHttpServer | null = null;
  const stop = async () => { try { await running?.close(); } finally { process.exit(0); } };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  if (process.send) {
    const send = (m: object) => { if (process.connected) process.send!(m); };
    process.on('disconnect', stop); // la app se cerró (aunque sea de golpe)
    process.on('message', async (m: FromApp) => {
      try {
        if (m.type === 'start' && !running) {
          running = await startMcpHttp({ port: m.port, token: m.token, createServer, onClients: (clients) => send({ type: 'clients', clients }) });
          send({ type: 'listening', port: running.port });
        } else if (m.type === 'token') { await running?.setToken(m.token); send({ type: 'token-ok' }); } else if (m.type === 'stop') await stop();
      } catch (e) { send({ type: 'error', code: (e as NodeJS.ErrnoException).code, message: (e as Error).message }); }
    });
    send({ type: 'ready' });
    return;
  }

  const file = path.join(dataDir, httpConfig.CONFIG_NAME);
  const cfg = httpConfig.readConfig(file);
  if (process.env.MUEBLECAD_MCP_PORT) cfg.port = Number(process.env.MUEBLECAD_MCP_PORT);
  if (!httpConfig.validPort(cfg.port)) throw new Error('MUEBLECAD_MCP_PORT debe estar entre 1024 y 65535.');
  if (!cfg.token) { cfg.token = httpConfig.newToken(); httpConfig.writeConfig(file, cfg); }
  running = await startMcpHttp({ port: cfg.port, token: cfg.token, createServer });
  console.log(`MCP de MuebleCAD en ${running.url}\nEl token (cabecera Authorization: Bearer …) está en ${file}`);
}
