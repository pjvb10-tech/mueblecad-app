import type { Pool as PgPool } from 'pg';

/** Capa mínima de acceso a Postgres: la misma para Neon (pg) y para la base local sin instalar nada (PGlite). */
export type Fila = Record<string, any>;
export type Consulta = (sql: string, params?: unknown[]) => Promise<Fila[]>;
export interface BD {
  q: Consulta;
  /** Ejecuta `f` dentro de una transacción; si lanza, se deshace. */
  tx<T>(f: (q: Consulta) => Promise<T>): Promise<T>;
  cerrar(): Promise<void>;
}

/** Postgres por red (Neon u otro). Sin parámetros, `q` admite varias sentencias (migraciones). */
export async function abrirPg(url: string): Promise<BD> {
  const { default: pg } = await import('pg');
  // pocas conexiones y de vida corta: cada instancia de la función tiene las suyas y Neon debe poder suspenderse
  const pool: PgPool = new pg.Pool({ connectionString: url, max: 4, idleTimeoutMillis: 5000, connectionTimeoutMillis: 15000 });
  pool.on('error', (e) => console.error('Conexión de base de datos cerrada:', e.message)); // Neon corta las inactivas al suspenderse
  const filas = (r: any): Fila[] => (Array.isArray(r) ? r[r.length - 1] : r).rows;
  return {
    q: async (sql, params) => filas(await pool.query(sql, params)),
    async tx(f) {
      const c = await pool.connect();
      let roto: Error | undefined;
      try {
        await c.query('begin');
        const r = await f(async (sql, params) => filas(await c.query(sql, params)));
        await c.query('commit');
        return r;
      } catch (e) {
        await c.query('rollback').catch((x) => { roto = x; });
        throw e;
      } finally { c.release(roto); }
    },
    cerrar: () => pool.end(),
  };
}

/** Lo que se usa de PGlite. Se recibe ya abierta para que la función publicada no la incluya. */
interface Pglite {
  query(sql: string, params?: any[]): Promise<{ rows: any[] }>;
  exec(sql: string): Promise<{ rows: any[] }[]>;
  transaction<T>(f: (tx: Pick<Pglite, 'query' | 'exec'>) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export function envolverPglite(db: Pglite): BD {
  const hacer = (x: Pick<Pglite, 'query' | 'exec'>): Consulta => async (sql, params) =>
    (params ? (await x.query(sql, params)).rows : (await x.exec(sql)).at(-1)?.rows ?? []);
  return { q: hacer(db), tx: (f) => db.transaction((t) => f(hacer(t))), cerrar: () => db.close() };
}
