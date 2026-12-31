import fs from 'node:fs';
import path from 'node:path';
import type { BD } from './bd';

const DIR = path.join(import.meta.dirname, 'migraciones');

/** Aplica en orden las migraciones que falten (NNN-nombre.sql), cada una en su transacción. Devuelve las aplicadas. */
export async function migrar(bd: BD, hasta = '999'): Promise<string[]> {
  await bd.q('create table if not exists migraciones (nombre text primary key, aplicada timestamptz not null default now())');
  const nuevas: string[] = [];
  for (const nombre of fs.readdirSync(DIR).filter((f) => /^\d{3}-.*\.sql$/.test(f) && f.slice(0, 3) <= hasta).sort()) {
    await bd.tx(async (q) => {
      await q('lock table migraciones'); // dos migradores a la vez: el segundo espera y no repite
      if ((await q('select 1 from migraciones where nombre = $1', [nombre])).length) return;
      await q(fs.readFileSync(path.join(DIR, nombre), 'utf8'));
      await q('insert into migraciones (nombre) values ($1)', [nombre]);
      nuevas.push(nombre);
    });
  }
  return nuevas;
}
