import pg from 'pg';
import pgvector from 'pgvector/pg';
import { config } from '../config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
pool.on('connect', async (client) => {
  await pgvector.registerTypes(client);
});

export type Db = pg.PoolClient;

/**
 * Run `fn` in a transaction as `userId`. Row-level security limits every query to that
 * user's rows. The setting is transaction-local (is_local = true), so it never leaks to
 * the next request that reuses this pooled connection.
 */
export async function withUser<T>(userId: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Run without a user. Only SECURITY DEFINER functions (auth, job queue) return rows here. */
export async function withAnon<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
