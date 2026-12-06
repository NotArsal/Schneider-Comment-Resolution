import pg from 'pg';

pg.types.setTypeParser(1082, (v) => v); // keep DATE as 'YYYY-MM-DD', not a timezone-shifted Date

const g = globalThis as typeof globalThis & { ecpPool?: pg.Pool };

/** No identity: row-level security shows it no project data. Only lib/auth.ts needs it, to sign people in. */
export const pool = (g.ecpPool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 }));

export type Db = { query(sql: string, params?: unknown[]): Promise<pg.QueryResult> };
export type Row = Record<string, any>;

async function scoped<T>(userId: number, mode: 'read only' | 'read write', fn: (db: Db) => Promise<T>): Promise<T> {
  if (!Number.isInteger(userId)) throw new Error('A database call needs a user.');
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    // Local to this transaction, so the identity cannot leak to the next user of the connection.
    await client.query(`begin ${mode}; select set_config('app.user_id', '${userId}', true)`);
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch((x: Error) => { broken = x; });
    throw e;
  } finally {
    client.release(broken); // a connection that could not roll back is thrown away
  }
}

/** Reads as this user: each query sees only what row-level security allows, and cannot write. */
export const as = (user: { id: number }): Db => ({ query: (sql, params) => scoped(user.id, 'read only', (db) => db.query(sql, params)) });

/** Writes as this user, all or nothing. */
export const tx = <T>(user: { id: number }, fn: (db: Db) => Promise<T>) => scoped(user.id, 'read write', fn);

export async function q<T = Row>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query(sql, params)).rows as T[];
}

export async function one<T = Row>(db: Db, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(db, sql, params))[0];
}

export { vec } from './vec.ts';
