import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function createPool(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10 });
}

/**
 * Ejecuta `fn` dentro de una transacción aislada por workspace:
 *  - cambia al rol `connect_app`, que está sujeto a Row Level Security,
 *  - fija `app.workspace_id`, que es lo que comparan las políticas RLS.
 * Aunque una consulta olvide filtrar por workspace, Postgres no devolverá filas de otro.
 */
export async function withWorkspace<T>(db: Db, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE connect_app');
    await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const here = dirname(fileURLToPath(import.meta.url));

/** Aplica las migraciones .sql pendientes en orden. Busca la carpeta junto al código o en ../migrations. */
export async function migrate(db: Db, log: (msg: string) => void = console.log): Promise<void> {
  const candidates = [join(here, 'migrations'), join(here, '..', 'migrations')];
  let dir = '';
  for (const c of candidates) {
    try {
      await readdir(c);
      dir = c;
      break;
    } catch {
      /* siguiente */
    }
  }
  if (!dir) throw new Error('No encuentro la carpeta de migraciones');
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await db.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = await readFile(join(dir, f), 'utf8');
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
      await client.query('COMMIT');
      log(`migración aplicada: ${f}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Falló la migración ${f}: ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }
}
