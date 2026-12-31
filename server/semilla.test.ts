import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { debeSembrar, sembrarEjemplo } from './semilla.cjs';

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;
const createApi = createRequire(import.meta.url)('./api.cjs') as (dir: string, opts?: object) => Handler;
const SEED = path.resolve(import.meta.dirname, '..', 'docs', 'ejemplos', 'porton.json');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mueblecad-semilla-'));

test('debeSembrar: solo si no hay proyecto activo ni biblioteca', () => {
  assert.equal(debeSembrar({ hayProyecto: false, proyectosEnBiblioteca: 0 }), true);
  assert.equal(debeSembrar({ hayProyecto: true, proyectosEnBiblioteca: 0 }), false);
  assert.equal(debeSembrar({ hayProyecto: false, proyectosEnBiblioteca: 2 }), false);
});

test('sembrarEjemplo: carpeta vacía siembra; sin ejemplo o dañado no hace nada', () => {
  const d = tmp();
  try {
    assert.equal(sembrarEjemplo(d, null), false);
    assert.equal(sembrarEjemplo(d, path.join(d, 'no-existe.json')), false);
    assert.equal(fs.existsSync(path.join(d, 'project.json')), false);
    assert.equal(sembrarEjemplo(d, SEED), true);
    assert.equal(fs.readFileSync(path.join(d, 'project.json'), 'utf8'), fs.readFileSync(SEED, 'utf8'));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('API: vacía → siembra portón activo y en la biblioteca; segundo arranque no reescribe', async () => {
  const d = tmp();
  try {
    createApi(d, { seedFile: SEED });
    const p = path.join(d, 'project.json');
    assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).name, 'porton');
    assert.ok(fs.existsSync(path.join(d, 'projects', 'porton.json')));
    const marca = JSON.parse(fs.readFileSync(p, 'utf8'));
    marca.name = 'editado';
    fs.writeFileSync(p, JSON.stringify(marca));
    fs.rmSync(path.join(d, 'projects', 'porton.json'));
    createApi(d, { seedFile: SEED });
    assert.equal(JSON.parse(fs.readFileSync(p, 'utf8')).name, 'editado', 'no pisa project.json');
    assert.equal(fs.readdirSync(path.join(d, 'projects')).length, 0, 'no vuelve a registrar el ejemplo');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('API: con project.json o con biblioteca no vacía no toca nada', () => {
  const a = tmp();
  const b = tmp();
  try {
    fs.writeFileSync(path.join(a, 'project.json'), '{"name":"mio"}');
    createApi(a, { seedFile: SEED });
    assert.equal(fs.readFileSync(path.join(a, 'project.json'), 'utf8'), '{"name":"mio"}');
    assert.equal(fs.readdirSync(path.join(a, 'projects')).length, 0);
    fs.mkdirSync(path.join(b, 'projects'));
    fs.writeFileSync(path.join(b, 'projects', 'otro.json'), '{"name":"otro"}');
    createApi(b, { seedFile: SEED });
    assert.equal(fs.existsSync(path.join(b, 'project.json')), false);
    assert.deepEqual(fs.readdirSync(path.join(b, 'projects')), ['otro.json']);
  } finally { fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); }
});
