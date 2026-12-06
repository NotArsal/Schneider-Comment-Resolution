// A fresh throwaway database with demo data, and everyone's identity. Import this before anything from lib/.
import assert from 'node:assert/strict';
import pg from 'pg';

const owner = new URL(process.env.DATABASE_OWNER_URL!), app = new URL(process.env.DATABASE_URL!);
owner.pathname = app.pathname = '/ecp_test';
process.env.DATABASE_URL = app.href;
process.env.ANTHROPIC_API_KEY = process.env.GROQ_API_KEY = ''; // tests never call a paid service
for (const k of ['CLAMAV_HOST', 'FIRST_ADMIN_EMAIL', 'JOB_KINDS', 'REMIND_DAYS', 'ESCALATE_DAYS', 'ALERT_WEBHOOK_URL', 'SCIM_TOKEN', 'AUDIT_BUCKET', 'EVENT_BUS', 'JOB_QUEUE_URL', 'JOB_DLQ_URL', 'BEDROCK_MODEL', 'AI_PROVIDER', 'EDMS_URL', 'EDMS_USER']) process.env[k] = ''; // nor what this machine is set up with
process.env.STORAGE_DIR = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'ecp-test-'));

const { setup } = await import('../db/setup.ts');
export const { pool, one, q, tx, as: reads } = await import('../lib/db.ts');
const { AppError } = await import('../lib/errors.ts');
type Ctx = import('../lib/auth.ts').Ctx;

/** The test's own view of the database, past row-level security. */
export const dbo = new pg.Pool({ connectionString: owner.href, max: 3 });
export const as: Record<string, Ctx> = {};
export const at = { sub: 0, revB: 0, sld: 0 };

export async function start() {
  const root = new URL(owner.href);
  root.pathname = '/postgres';
  const c = new pg.Client({ connectionString: root.href });
  await c.connect();
  await c.query('drop database if exists ecp_test with (force)');
  await c.query('create database ecp_test');
  await c.end();
  await setup(owner.href, app.href, 'new');
  for (const u of await q(dbo, 'select id, email, name, role, customer_id from users')) as[u.email.split('@')[0]] = { user: u as Ctx['user'], ip: 'test' };
  at.sub = (await one(dbo, `select id from projects where code = 'NG-SUB-01'`))!.id;
  at.sld = (await one(dbo, `select id from documents where number = 'NG-SUB-01-EL-SLD-001'`))!.id;
  at.revB = (await one(dbo, `select id from revisions where document_id = ${at.sld} and rev = 'B'`))!.id;
}
export const stop = () => Promise.all([pool.end(), dbo.end()]);

export const fails = (status: number, p: Promise<unknown>, match?: RegExp) => assert.rejects(p, (e: unknown) => {
  assert.ok(e instanceof AppError, String(e));
  assert.equal(e.status, status, e.message);
  if (match) assert.match(e.message, match);
  return true;
});
