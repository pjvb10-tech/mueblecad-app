// Controla desde la app el proceso del MCP por HTTP: encender, apagar, puerto, token y estado. Apagado por omisión.
const net = require('node:net');
const { spawn } = require('node:child_process');
const cfgLib = require('./mcpHttpConfig.cjs');

const START_TIMEOUT = 30000;

const free = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen({ port, host: '127.0.0.1', exclusive: true }, () => s.close(() => resolve(true)));
});
async function suggestPort(from) {
  for (let p = from + 1; p < from + 50 && p <= 65535; p++) if (await free(p)) return p;
  return null;
}

/** `launch()` = { command, args, env } del proceso HTTP; `onChange` avisa de cada cambio de estado. */
module.exports = function createMcpHttpManager({ configFile, launch, onChange = () => {} }) {
  let cfg = cfgLib.readConfig(configFile);
  let child = null;
  let state = 'off'; // off | starting | on | error
  let error = null;
  let suggestion = null;
  let clients = [];
  let activePort = null;
  let queue = Promise.resolve();
  /** Encender, apagar y cambiar el puerto van de a uno: dos clics seguidos no dejan dos procesos. */
  const serial = (fn) => { const r = queue.then(fn); queue = r.catch(() => {}); return r; };
  const save = (patch) => { cfg = { ...cfg, ...patch }; cfgLib.writeConfig(configFile, cfg); };
  const set = (next, err = null) => { state = next; error = err; if (next !== 'on') { clients = []; activePort = null; } onChange(); };
  const redact = (s) => (cfg.token ? String(s).split(cfg.token).join('[token]') : String(s));

  const status = () => ({
    state, error, suggestion, port: activePort ?? cfg.port, url: `http://127.0.0.1:${activePort ?? cfg.port}/mcp`,
    autoStart: cfg.autoStart, hasToken: !!cfg.token, clients: clients.map((c) => ({ ...c })), connected: clients.filter((c) => c.connected).length,
  });

  function doStart() {
    if (child) return Promise.resolve();
    if (!cfg.token) save({ token: cfgLib.newToken() });
    suggestion = null;
    set('starting');
    return new Promise((resolve) => {
      const { command, args, env } = launch();
      let stderr = '';
      let settled = false;
      const port = cfg.port;
      const p = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true });
      child = p;
      const settle = () => { if (!settled) { settled = true; clearTimeout(timer); resolve(); } };
      const failWith = async (message, code) => {
        if (settled) return;
        if (code === 'EADDRINUSE') suggestion = await suggestPort(port);
        if (child === p) child = null;
        p.kill();
        set('error', redact(message));
        settle();
      };
      const timer = setTimeout(() => void failWith('El servidor MCP no respondió a tiempo.'), START_TIMEOUT);
      p.stderr.on('data', (d) => { stderr = (stderr + d).slice(-600); });
      p.on('error', (e) => void failWith(`No se pudo lanzar el servidor MCP: ${e.message}`));
      p.on('message', (m) => {
        if (m.type === 'ready') p.send({ type: 'start', port, token: cfg.token }, () => {});
        else if (m.type === 'listening') { activePort = m.port; set('on'); settle(); } else if (m.type === 'clients') { clients = m.clients; onChange(); } else if (m.type === 'error') void failWith(m.message, m.code);
      });
      p.on('exit', () => {
        if (!settled) return void failWith(`El servidor MCP se cerró al arrancar. ${stderr.trim().split('\n').slice(-2).join(' ')}`);
        if (child === p) { child = null; set('error', 'El servidor MCP se cerró de forma inesperada.'); }
      });
    });
  }

  function doStop() {
    const p = child;
    child = null;
    if (!p) { set('off'); return Promise.resolve(); }
    return new Promise((resolve) => {
      const kill = setTimeout(() => p.kill(), 3000);
      p.once('exit', () => { clearTimeout(kill); set('off'); resolve(); });
      p.send({ type: 'stop' }, () => {});
    });
  }

  return {
    status,
    token: () => cfg.token,
    start: () => serial(async () => { await doStart(); return status(); }),
    stop: () => serial(async () => { await doStop(); return status(); }),
    /** Cambia puerto y/o «activar al abrir»; si estaba encendido y cambió el puerto, lo reinicia. */
    configure: ({ port, autoStart }) => serial(async () => {
      if (port !== undefined && !cfgLib.validPort(port)) throw new Error('El puerto debe ser un número entre 1024 y 65535.');
      const moved = port !== undefined && port !== cfg.port;
      save({ ...(port !== undefined && { port }), ...(typeof autoStart === 'boolean' && { autoStart }) });
      if (moved) { suggestion = null; if (child) { await doStop(); await doStart(); } else set('off'); } else onChange();
      return status();
    }),
    /** Token nuevo: el anterior deja de valer al momento y se cierran las sesiones abiertas. */
    regenerate: () => serial(async () => {
      save({ token: cfgLib.newToken() });
      const p = child;
      if (p) {
        await new Promise((resolve) => {
          const done = () => { p.off('message', ack); p.off('exit', done); resolve(); };
          const ack = (m) => { if (m.type === 'token-ok') done(); };
          p.on('message', ack);
          p.once('exit', done);
          p.send({ type: 'token', token: cfg.token }, (e) => { if (e) done(); });
        });
      }
      onChange();
      return status();
    }),
    /** Al cerrar la app (síncrono): el proceso se cierra solo al perder el canal. */
    dispose() { const p = child; child = null; if (p && p.connected) p.disconnect(); },
  };
};
