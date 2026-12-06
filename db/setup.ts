// Creates and upgrades the database.
//   npm run db:setup    first run: tables, the limited app role, demo data
//                       (with FIRST_ADMIN_EMAIL and FIRST_ADMIN_PASSWORD: no demo data, only that administrator)
//   npm run db:migrate  applies new files in db/migrations and keeps all data
//   npm run db:reset    deletes everything first
//   npm run platform-admin  with PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD: creates that platform administrator, or sets its password
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { EMBEDDING_MODEL, embedAll } from '../lib/embeddings.ts';
import { hashPassword } from '../lib/passwords.ts';
import { vec } from '../lib/vec.ts';
import { RULES } from '../lib/workflow.ts';
import { seed } from './seed.ts';

const sql = (name: string) => readFile(new URL(name, import.meta.url), 'utf8');

/** Applies each migration once, in file-name order. Returns what it applied. */
async function migrate(c: pg.Client): Promise<string[]> {
  await c.query('create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())');
  const done = new Set((await c.query('select name from schema_migrations')).rows.map((r) => r.name));
  const todo = (await readdir(new URL('./migrations/', import.meta.url))).filter((f) => f.endsWith('.sql') && !done.has(f)).sort();
  for (const f of todo) {
    await c.query(await sql(`./migrations/${f}`));
    await c.query('insert into schema_migrations (name) values ($1)', [f]);
  }
  return todo;
}

/** The database refuses any comment status move that RULES does not allow (migration 007). */
async function syncTransitions(c: pg.Client) {
  const pairs = Object.values(RULES).flatMap((r) => (r.from as string[]).filter((f) => f !== r.to).map((f) => [f, r.to]));
  await c.query('delete from workflow_transitions');
  await c.query('insert into workflow_transitions select * from unnest($1::text[], $2::text[]) on conflict do nothing', [pairs.map((p) => p[0]), pairs.map((p) => p[1])]);
}

/** A real installation starts with one administrator, who creates everyone else. */
async function firstAdmin(c: pg.Client, email: string) {
  const password = process.env.FIRST_ADMIN_PASSWORD ?? '';
  if (password.length < 12) throw new Error('FIRST_ADMIN_PASSWORD needs at least 12 characters.');
  await c.query(`insert into users (email, name, role, password_hash) values ($1, 'First Administrator', 'ADMIN', $2)`, [email.trim().toLowerCase(), await hashPassword(password)]);
}

/** Platform administrators approve what administrators do, so they are made here, by whoever runs the server, never by an administrator. */
export async function platformAdmin(ownerUrl: string, email: string, password: string) {
  if (password.length < 12) throw new Error('PLATFORM_ADMIN_PASSWORD needs at least 12 characters.');
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    await c.query('begin');
    const e = email.trim().toLowerCase(), hash = await hashPassword(password);
    const { rows } = await c.query(`update users set password_hash = $2, active = true where lower(email) = $1 and role = 'PLATFORM_ADMIN' and disposed_at is null returning id`, [e, hash]);
    const id = rows[0]?.id ?? (await c.query(`insert into users (email, name, role, password_hash) values ($1, 'Platform Administrator', 'PLATFORM_ADMIN', $2) returning id`, [e, hash])).rows[0].id;
    await c.query('delete from sessions where user_id = $1', [id]);
    await c.query(`insert into audit_log (entity, entity_id, action, new_value, ip) values ('user', $1, $2, $3, 'server')`, [id, rows.length ? 'RESET_PASSWORD' : 'CREATE', JSON.stringify({ email: e, role: 'PLATFORM_ADMIN' })]);
    await c.query('commit');
    return rows.length ? 'Password set.' : 'Platform administrator created.';
  } finally {
    await c.end();
  }
}

/** Retired knowledge and removed AI copies keep none (Table 16). */
const KEPT: Record<string, string> = { comments: 'and disposed_at is null', knowledge: `and state <> 'RETIRED'`, reference_chunks: `and exists (select 1 from reference_files f where f.id = file_id and f.status <> 'REMOVED')` };

/** Adds the missing or outdated vectors. Skipped when the model is unavailable: keyword search still works. */
export async function reindex(c: pg.Client): Promise<number> {
  let n = 0;
  for (const [table, column] of [['comments', 'raw_text'], ['knowledge', 'problem'], ['reference_chunks', 'body']]) {
    const { rows } = await c.query(`select id, ${column} as body from ${table} where (embedding is null or embedding_model is distinct from $1) ${KEPT[table] ?? ''} order by id`, [EMBEDDING_MODEL]);
    const vectors = rows.length ? await embedAll(rows.map((r) => r.body)) : [];
    if (!vectors) return -1;
    for (const [i, r] of rows.entries()) await c.query(`update ${table} set embedding = $2::vector, embedding_model = $3 where id = $1`, [r.id, vec(vectors[i]), EMBEDDING_MODEL]);
    n += rows.length;
  }
  return n;
}

export async function setup(ownerUrl: string, appUrl: string, mode: 'new' | 'migrate' | 'reset'): Promise<string[]> {
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    const { rows } = await c.query(`select to_regclass('public.comments') is not null as exists`);
    if (mode === 'new' && rows[0].exists) throw new Error('Tables already exist. Use "npm run db:migrate" to upgrade, or "npm run db:reset" to delete all data and start again.');
    if (mode === 'migrate' && !rows[0].exists) throw new Error('There are no tables yet. Run "npm run db:setup" first.');
    await c.query('begin');
    if (mode === 'reset') await c.query('drop schema public cascade; create schema public;');
    if (mode !== 'migrate') await c.query(await sql('./schema.sql'));
    const applied = await migrate(c);
    await syncTransitions(c);
    if (mode !== 'migrate') {
      const pw = decodeURIComponent(new URL(appUrl).password);
      await c.query(`alter role ecp_app password ${c.escapeLiteral(pw)}`);
      const { rows: d } = await c.query('select current_database() as name');
      await c.query(`grant connect on database ${c.escapeIdentifier(d[0].name)} to ecp_app`);
      await (process.env.FIRST_ADMIN_EMAIL ? firstAdmin(c, process.env.FIRST_ADMIN_EMAIL) : seed(c));
    }
    await c.query('commit');
    if ((await reindex(c)) < 0) console.warn('The embedding model is not available yet. Run "npm run db:migrate" again later to add meaning-based search.');
    return applied;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}

if (import.meta.main) {
  const { DATABASE_OWNER_URL, DATABASE_URL } = process.env;
  if (!DATABASE_OWNER_URL || !DATABASE_URL) throw new Error('Copy .env.example to .env.local first.');
  if (process.argv.includes('--platform-admin')) {
    console.log(await platformAdmin(DATABASE_OWNER_URL, process.env.PLATFORM_ADMIN_EMAIL ?? '', process.env.PLATFORM_ADMIN_PASSWORD ?? ''));
    process.exit(0);
  }
  const mode = process.argv.includes('--reset') ? 'reset' : process.argv.includes('--migrate') ? 'migrate' : 'new';
  const applied = await setup(DATABASE_OWNER_URL, DATABASE_URL, mode);
  console.log(applied.length ? `Database ready. Applied: ${applied.join(', ')}` : 'Database ready. Nothing new to apply.');
}
