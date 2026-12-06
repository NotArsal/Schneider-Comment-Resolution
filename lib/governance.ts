// Retention, legal holds and approved removal (21.2, 21.3, Table 16), and the archive of the audit trail (14.5).
import { createHash } from 'node:crypto';
import { as, one, pool, q, tx } from './db.ts';
import { AppError } from './errors.ts';
import { audit, need } from './access.ts';
import type { Ctx, User } from './auth.ts';
import { getArchive, putArchive, removeFile } from './storage.ts';
import { id as validId, oneOf, str, type Input } from './validate.ts';

export const CLASSES = {
  ENDED_COMMENTS: 'Ended comments of closed projects: their text, responses, and evidence files',
  AI_CONTENT: 'AI prompts and responses',
  REMOVED_COPIES: 'Removed AI copies of documents',
  USERS: 'Disabled accounts: name, email and sign-in',
  OPERATIONS: 'Finished background jobs, read notifications, closed alerts',
} as const;
type DataClass = keyof typeof CLASSES;

export async function governance(user: User) {
  need(user, 'retention.approve', undefined, 'see retention');
  const db = as(user);
  const [rules, holds, dispositions, archives, projects, customers] = await Promise.all([
    q(db, `select r.data_class, r.months, r.reason, r.updated_at, u.name as by from retention_rules r left join users u on u.id = r.updated_by`),
    q(db, `select h.id, h.reason, h.placed_at, h.released_at, h.release_reason, a.name as by, b.name as released_by, p.code, c.name as customer, h.project_id, h.customer_id
      from legal_holds h join users a on a.id = h.placed_by left join users b on b.id = h.released_by left join projects p on p.id = h.project_id left join customers c on c.id = h.customer_id order by h.released_at nulls first, h.id desc`),
    q(db, `select d.id, d.data_class, d.cutoff, d.records, d.status, d.proposed_at, d.decided_at, d.reason, u.name as by from dispositions d left join users u on u.id = d.decided_by where d.status <> 'LAPSED' order by d.status = 'PROPOSED' desc, d.id desc limit 50`),
    one(db, `select count(*)::int as files, coalesce(sum(entries), 0)::int as entries, max(created_at) as last, min(verified_at) as verified, count(*) filter (where problem is not null)::int as bad, max(to_id) as to_id from audit_archives`),
    q(db, 'select id, code, name from projects order by code'),
    q(db, 'select id, name from customers order by name'),
  ]);
  const order = Object.keys(CLASSES);
  return { rules: rules.sort((a, b) => order.indexOf(a.data_class) - order.indexOf(b.data_class)), holds, dispositions, archives: archives!, projects, customers };
}

export const openProposals = async (user: User): Promise<number> => (await one(as(user), `select count(*)::int as n from dispositions where status = 'PROPOSED'`))!.n;
export const onHold = async (user: User, projectId: number): Promise<boolean> => (await one(as(user), 'select my_project_held($1) as held', [projectId]))!.held;

export async function setRetention(ctx: Ctx, i: Input) {
  need(ctx.user, 'retention.manage', undefined, 'set retention');
  const dataClass = oneOf(i, 'dataClass', Object.keys(CLASSES) as DataClass[], 'Kind of data');
  const months = i.months === undefined || i.months === '' || i.months === null ? null : Number(i.months);
  if (months !== null && (!Number.isInteger(months) || months < 1 || months > 1200)) throw new AppError(400, 'Months must be a whole number from 1 to 1200, or empty to keep the data.');
  const reason = str(i, 'reason', { min: 5, max: 1000, label: 'Reason' });
  return tx(ctx.user, async (db) => {
    const old = (await one(db, 'select set_retention($1, $2, $3) as months', [dataClass, months, reason]))!.months;
    await audit(db, ctx, { project: null, entity: 'retention', id: null, action: 'SET', old: { data_class: dataClass, months: old }, new: { data_class: dataClass, months, reason } });
    return { ok: true };
  });
}

export async function placeHold(ctx: Ctx, i: Input) {
  need(ctx.user, 'retention.manage', undefined, 'place a legal hold');
  const scope = oneOf(i, 'scope', ['PROJECT', 'CUSTOMER', 'EVERYTHING'] as const, 'What is held');
  const projectId = scope === 'PROJECT' ? validId(i, 'projectId', 'project') : null, customerId = scope === 'CUSTOMER' ? validId(i, 'customerId', 'customer') : null;
  const reason = str(i, 'reason', { min: 5, max: 1000, label: 'Reason' });
  return tx(ctx.user, async (db) => {
    if (projectId && !(await one(db, 'select 1 from projects where id = $1', [projectId]))) throw new AppError(400, 'Choose a project.');
    if (customerId && !(await one(db, 'select 1 from customers where id = $1', [customerId]))) throw new AppError(400, 'Choose a customer.');
    const h = (await one(db, 'insert into legal_holds (project_id, customer_id, reason, placed_by) values ($1, $2, $3, $4) returning id', [projectId, customerId, reason, ctx.user.id]))!;
    await audit(db, ctx, { project: null, entity: 'legal hold', id: h.id, action: 'PLACE', new: { project: projectId, customer: customerId, reason } });
    return { ok: true };
  });
}

export async function releaseHold(ctx: Ctx, holdId: number, i: Input) {
  need(ctx.user, 'retention.manage', undefined, 'release a legal hold');
  const reason = str(i, 'reason', { min: 5, max: 1000, label: 'Reason' });
  return tx(ctx.user, async (db) => {
    const h = await one(db, 'update legal_holds set released_by = $2, released_at = now(), release_reason = $3 where id = $1 and released_at is null returning id', [holdId, ctx.user.id, reason]);
    if (!h) throw new AppError(409, 'This hold has already been released.');
    await audit(db, ctx, { project: null, entity: 'legal hold', id: holdId, action: 'RELEASE', new: { reason } });
    return { ok: true };
  });
}

/** A second person decides; the database checks again and removes in the same step. */
export async function decideDisposition(ctx: Ctx, dispositionId: number, i: Input) {
  need(ctx.user, 'retention.approve', undefined, 'decide on a removal');
  const action = oneOf(i, 'action', ['APPROVE', 'REJECT'] as const, 'Action'), reason = str(i, 'reason', { min: 5, max: 1000, label: 'Reason' });
  const outcome = (await tx(ctx.user, (db) => one(db, 'select decide_disposition($1, $2, $3, $4) as r', [dispositionId, action === 'APPROVE', reason, ctx.ip])))!.r as string;
  if (outcome === 'SAME_PERSON') throw new AppError(403, 'You set this retention period, so someone else must approve the removal.');
  if (outcome === 'CHANGED') throw new AppError(409, 'The records due for removal have changed since it was proposed. Nothing was removed. Look at the new list and decide again.');
  if (outcome === 'GONE') throw new AppError(409, 'This proposal is no longer open.');
  return { ok: true };
}

// ---- Background work. Runs without a person; the database functions refuse anyone who has an identity.

export const proposeDispositions = async (): Promise<number> => (await one(pool, 'select propose_dispositions() as n'))!.n;

/** Removes the files of approved removals. One that fails stays on the list. */
export async function sweepFiles(): Promise<number> {
  let n = 0;
  for (const f of await q(pool, 'select storage_key from files_to_remove order by at limit 500')) {
    try {
      await removeFile(f.storage_key);
      await pool.query('delete from files_to_remove where storage_key = $1', [f.storage_key]);
      n++;
    } catch (e) { console.warn('[retention] could not remove a file, it will be tried again:', e instanceof Error ? e.message : e); }
  }
  return n;
}

const PER_FILE = 10_000;
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
type Archive = { id: number; from_id: number; to_id: number; entries: number; sha256: string; previous_sha256: string | null; storage_key: string };

/** Writes audit entries that are in no archive yet to files. Each file starts with the fingerprint of the file before it. */
export async function archiveAudit(): Promise<number> {
  let files = 0;
  for (;;) {
    const last = await one<Archive>(pool, 'select * from audit_archives order by to_id desc limit 1');
    const rows = await q<{ id: number; entry: string }>(pool, 'select * from audit_entries($1, null, $2)', [last?.to_id ?? 0, PER_FILE]);
    if (!rows.length) return files;
    const from = rows[0].id, to = rows.at(-1)!.id;
    const bytes = Buffer.from([JSON.stringify({ from, to, entries: rows.length, previous_sha256: last?.sha256 ?? null }), ...rows.map((r) => r.entry)].join('\n') + '\n');
    // The first part sorts; the fingerprint keeps apart what two workers write at once. Only one of them can be recorded next.
    const key = `audit-${String(from).padStart(10, '0')}-${String(to).padStart(10, '0')}-${sha(bytes).slice(0, 16)}.jsonl`;
    await putArchive(key, bytes).catch(async (e: { code?: string; name?: string }) => {
      if (e.code !== 'EEXIST' && e.name !== 'PreconditionFailed') throw e;
      // Written before, by another worker or by a try that stopped halfway: recorded only if it is this very file.
      const there = await getArchive(key).catch(() => null);
      if (!there || sha(there) !== sha(bytes)) throw new Error(`${key} is there already and is not this archive. Move it aside (runbook "audit archive"), then it is written again.`);
    });
    const saved = await one(pool, `insert into audit_archives (from_id, to_id, entries, sha256, previous_sha256, storage_key, verified_at) values ($1, $2, $3, $4, $5, $6, now()) on conflict do nothing returning id`,
      [from, to, rows.length, sha(bytes), last?.sha256 ?? null, key]);
    if (!saved) return files; // another worker was faster
    files++;
  }
}

/** What is wrong with an archive: its file, its place in the chain, or the audit entries it was made from. Null when all three agree. */
export async function archiveProblem(a: Archive, before: Archive | undefined): Promise<string | null> {
  let bytes: Buffer;
  try { bytes = await getArchive(a.storage_key); } catch (e) { return `the file cannot be read: ${e instanceof Error ? e.message : e}`.slice(0, 300); }
  if (sha(bytes) !== a.sha256) return 'the file was changed';
  const [head, ...lines] = bytes.toString('utf8').trimEnd().split('\n');
  if (a.previous_sha256 !== (before?.sha256 ?? null) || JSON.parse(head).previous_sha256 !== a.previous_sha256) return 'it does not follow the archive before it';
  const rows = await q<{ entry: string }>(pool, 'select * from audit_entries($1, $2, $3)', [a.from_id - 1, a.to_id, a.entries + 1]);
  if (rows.length !== lines.length) return `the database has ${rows.length > lines.length ? 'more' : 'fewer'} entries than the archive`;
  const n = rows.findIndex((r, i) => r.entry !== lines[i]);
  return n < 0 ? null : `entry ${JSON.parse(lines[n]).id} differs from the database`;
}

/** Checks every archive that was not checked for `days`. */
export async function verifyArchives(days = 7): Promise<string[]> {
  const all = await q<Archive & { verified_at: Date | null; problem: string | null }>(pool, 'select * from audit_archives order by from_id');
  const problems: string[] = [];
  for (const [n, a] of all.entries()) {
    if (!a.problem && a.verified_at && Date.now() - a.verified_at.getTime() < days * 86_400_000) continue;
    const problem = await archiveProblem(a, all[n - 1]);
    await pool.query('update audit_archives set verified_at = now(), problem = $2 where id = $1', [a.id, problem]);
    if (problem) { problems.push(problem); console.error(`[audit archive] ${a.storage_key}: ${problem}`); }
  }
  return problems;
}

export async function archiveList(user: User) {
  need(user, 'retention.approve', undefined, 'see the audit archive');
  return q(as(user), 'select id, from_id, to_id, entries, sha256, created_at, verified_at, problem from audit_archives order by id desc limit 20');
}

let lastRun = 0;
/** Hourly, by every worker that does it. The archive is written when it is a day old or has enough for a file; each step is safe to run twice. */
export async function governanceTasks(now = Date.now()) {
  if (now - lastRun < 3_500_000) return;
  lastRun = now;
  // Each step on its own: an archive that cannot be reached stops none of the others.
  const step = (name: string, work: () => Promise<unknown>) => work().catch((e: unknown) => console.warn(`[governance] ${name}:`, e instanceof Error ? e.message : e));
  await step('audit archive', async () => {
    if ((await one(pool, `select coalesce(max(created_at) < now() - interval '23 hours', true) as due from audit_archives`))!.due) await archiveAudit();
  });
  await step('archive check', () => verifyArchives());
  await step('retention', proposeDispositions);
  await step('file removal', sweepFiles);
  await step('language model figures', () => pool.query(`delete from llm_calls where at < now() - interval '30 days'`)); // kept 30 days (16.1)
}
