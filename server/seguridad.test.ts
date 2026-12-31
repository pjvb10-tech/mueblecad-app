import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const { CSP, enlaceAyuda, mismoOrigen, permisoAceptado } = createRequire(import.meta.url)('../electron/seguridad.cjs') as { CSP: string; enlaceAyuda(u: string): boolean; mismoOrigen(u: string, o: string | null): boolean; permisoAceptado(p: string, u: string, o: string | null): boolean };
const APP = 'http://127.0.0.1:5123';

test('ventana: solo cuenta como propia la dirección exacta de la app', () => {
  assert.ok(mismoOrigen(`${APP}/?debug`, APP));
  for (const u of ['http://127.0.0.1:5124/', 'https://127.0.0.1:5123/', 'http://127.0.0.1:5123.ejemplo.com/', 'http://127.0.0.1:5123@ejemplo.com/', 'file:///C:/x.html', 'about:blank', 'data:text/html,x', '', 'no es una url']) assert.ok(!mismoOrigen(u, APP), u);
  assert.ok(!mismoOrigen(`${APP}/`, null));
});

test('ventana: de los permisos del navegador solo se acepta copiar al portapapeles, y solo a la app', () => {
  assert.ok(permisoAceptado('clipboard-sanitized-write', `${APP}/`, APP));
  assert.ok(!permisoAceptado('clipboard-sanitized-write', 'https://ejemplo.com/', APP));
  for (const p of ['media', 'geolocation', 'notifications', 'clipboard-read', 'openExternal', 'usb', 'fileSystem', 'display-capture']) assert.ok(!permisoAceptado(p, `${APP}/`, APP), p);
});

test('ventana: política de contenido sin Internet ni eval, y Electron aislado', () => {
  assert.doesNotMatch(CSP, /https?:|\*|unsafe-eval/);
  assert.match(CSP, /script-src 'self';/);
  const main = fs.readFileSync(path.resolve(import.meta.dirname, '../electron/main.cjs'), 'utf8');
  for (const s of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true']) assert.ok(main.includes(s), s);
});

test('ventana: fuera de la app solo se abren las páginas de ayuda que enlaza la interfaz', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../src/web/connectDialog.ts'), 'utf8'), urls = [...src.matchAll(/link\('([^']+)'/g)].map((m) => m[1]);
  assert.ok(urls.length >= 3);
  for (const u of urls) assert.ok(enlaceAyuda(u), u);
  for (const u of ['http://support.google.com/', 'https://support.google.com.ejemplo.com/', 'https://x@support.google.com/', 'https://support.google.com:8443/', 'file:///C:/Windows/System32/calc.exe', 'ms-settings:', 'https://ejemplo.com/', '']) assert.ok(!enlaceAyuda(u), u);
});

test('ventana: la página y la interfaz no llevan código en línea (la política de contenido lo bloquearía)', () => {
  const root = path.resolve(import.meta.dirname, '..'), web = path.join(root, 'src/web');
  const files = [path.join(root, 'index.html'), ...fs.readdirSync(web).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts')).map((n) => path.join(web, n))];
  for (const f of files) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /<[a-z][^<>]*\son[a-z]+=["']|<script(?![^>]*\ssrc=)|javascript:/i, f);
});
