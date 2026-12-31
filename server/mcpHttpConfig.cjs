// Configuración local del MCP por HTTP (puerto, activar al abrir y token). La comparten la app (server/mcpHttpManager.cjs) y `npm run mcp:http` (server/mcpHttp.ts).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** Puerto por omisión: poco común y fuera de los rangos de puertos efímeros de Windows (49152+) y Linux (32768+). */
const DEFAULT_PORT = 28417;
const CONFIG_NAME = 'mcp-http.json';

const validPort = (p) => Number.isInteger(p) && p >= 1024 && p <= 65535;
const validToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(t);
const newToken = () => crypto.randomBytes(32).toString('base64url');

function readConfig(file) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* no existe o es ilegible: valores por omisión */ }
  return { port: validPort(raw.port) ? raw.port : DEFAULT_PORT, autoStart: raw.autoStart === true, token: validToken(raw.token) ? raw.token : null };
}

/** Escritura atómica y con permisos solo para el usuario (en Windows valen los de la carpeta). */
function writeConfig(file, cfg) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, port: cfg.port, autoStart: cfg.autoStart, token: cfg.token }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = { DEFAULT_PORT, CONFIG_NAME, validPort, validToken, newToken, readConfig, writeConfig };
