import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import { build } from 'vite';

/**
 * Prepara lo que se publica con el formato de salida de Vercel (Build Output API v3): `.vercel/output/{config.json, static, functions}`.
 * El servidor local sirve esta misma carpeta, así que lo que se prueba es lo que se publicaría.
 */
const raiz = path.resolve(import.meta.dirname, '..');
const salida = path.join(raiz, '.vercel', 'output');

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob: data:", "connect-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

export const config = {
  version: 3,
  routes: [
    {
      src: '/(.*)', continue: true,
      headers: {
        'content-security-policy': CSP, 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow, noarchive', 'x-content-type-options': 'nosniff',
        'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      },
    },
    { src: '/assets/(.*)', continue: true, headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
    { src: '/(?:api|oauth)/(.*)', dest: '/api' },
    { src: '/\\.well-known/oauth-(.*)', dest: '/api' },
    { src: '/mcp', dest: '/api' },
    { src: '/ver', dest: '/ver.html' },
    { src: '/(autorizar|privacidad|condiciones)', dest: '/$1.html' },
    { handle: 'filesystem' },
  ],
};

export async function construir() {
  fs.rmSync(salida, { recursive: true, force: true });
  await build({ configFile: path.join(raiz, 'online', 'vite.config.ts'), logLevel: 'warn' });
  const fn = path.join(salida, 'functions', 'api.func');
  await esbuild.build({
    entryPoints: [path.join(raiz, 'online', 'servidor', 'funcion.ts')], outfile: path.join(fn, 'index.js'),
    bundle: true, platform: 'node', target: 'node22', format: 'cjs', external: ['pg-native'], legalComments: 'inline',
    footer: { js: 'module.exports = Object.assign(module.exports.default, module.exports);' },
  });
  // el package.json del repositorio es de tipo «module»; el de la función, no
  fs.writeFileSync(path.join(fn, 'package.json'), '{"type":"commonjs"}\n');
  fs.writeFileSync(path.join(fn, '.vc-config.json'), JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.js', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 30, regions: ['gru1'] }, null, 2));
  fs.writeFileSync(path.join(salida, 'config.json'), JSON.stringify(config, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await construir();
