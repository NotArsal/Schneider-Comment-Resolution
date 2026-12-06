// Scheduled synchronization with an EDMS (8.3): reads its list of documents per project and takes it over with the same rules as a register.
// One direction only (8.1). What the EDMS must answer is in docs/edms-interface.md, part B2.
//   EDMS_URL           https://…; documents are read from EDMS_URL/documents?project=CODE
//   EDMS_TOKEN         sent as a bearer token
//   EDMS_USER          the e-mail of the account whose access it runs with; it serves the projects this account is a member of
//   EDMS_SYNC_MINUTES  how often, 15 when not set
import { createHash } from 'node:crypto';
import { need, audit, member } from './access.ts';
import { userByEmail, type Ctx, type User } from './auth.ts';
import { as, one, q, tx } from './db.ts';
import { AppError } from './errors.ts';
import { can } from './permissions.ts';
import { applyRows, compareRows, listed, type RawRow } from './register.ts';

const FIELDS = { 'Document Number': 'number', Title: 'title', Type: 'type', Discipline: 'discipline', Revision: 'revision', 'Effective Date': 'effectiveDate', 'Approval Status': 'approvalStatus', 'EDMS Reference': 'url', 'Security Classification': 'security' } as const;
const MAX_PAGE = 10 * 1024 * 1024, MAX_ROWS = 20_000;
const minutes = () => Math.min(1440, Math.max(1, Number(process.env.EDMS_SYNC_MINUTES) || 15));
export const edmsOn = () => !!process.env.EDMS_URL;

/** One answer, never more than MAX_PAGE of it: the EDMS is trusted for its documents, not for this server's memory. */
async function page(url: URL): Promise<{ items: unknown[]; next: string | null }> {
  const r = await fetch(url, { headers: { Accept: 'application/json', ...(process.env.EDMS_TOKEN ? { Authorization: `Bearer ${process.env.EDMS_TOKEN}` } : {}) }, redirect: 'error', signal: AbortSignal.timeout(30_000) })
    .catch((e: Error & { cause?: { code?: string } }) => { throw new Error(e.name === 'TimeoutError' ? 'the EDMS did not answer within 30 seconds' : `the EDMS cannot be reached (${e.cause?.code ?? 'it answers with a redirect or not at all'})`); });
  if (!r.ok) throw new Error(`the EDMS answered ${r.status}`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += p.length) > MAX_PAGE) throw new Error('one page of the EDMS is larger than 10 MB');
    parts.push(p);
  }
  let b: { items?: unknown; next?: unknown };
  try { b = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new Error('the EDMS did not answer with JSON'); }
  if (!Array.isArray(b?.items) || (b.next != null && typeof b.next !== 'string')) throw new Error('the EDMS answered without a list of items');
  return { items: b.items, next: b.next as string | null || null };
}

// ponytail: the whole list each time, so a missed change heals by itself. Ask for changes since a time when a project has tens of thousands of documents.
async function fetchAll(code: string) {
  const items: unknown[] = [];
  for (let cursor: string | null = null, n = 0; ; n++) {
    const url = new URL(`${process.env.EDMS_URL!.replace(/\/+$/, '')}/documents`);
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('EDMS_URL must begin with https://');
    url.searchParams.set('project', code);
    if (cursor) url.searchParams.set('cursor', cursor);
    const p = await page(url);
    items.push(...p.items);
    if (items.length > MAX_ROWS || n > 1000) throw new Error(`the EDMS lists more than ${MAX_ROWS} documents for this project`);
    if (!p.next) return items;
    if (p.next === cursor) throw new Error('the EDMS gives the same page again and again');
    cursor = p.next;
  }
}

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '');
const row = (v: unknown, n: number): RawRow & { problem?: string } => {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const documentId = text(o.documentId), revisionId = text(o.revisionId);
  // Without these a renumbered document would look like a new one.
  const problem = !documentId || !revisionId ? 'documentId or revisionId is missing' : documentId.length > 200 || revisionId.length > 200 ? 'documentId or revisionId is longer than 200 characters' : undefined;
  return { row: n + 1, documentId, revisionId, get: (c) => text(o[FIELDS[c]]), problem };
};

type Refused = { number: string; rev: string; why: string };
const key = (list: Refused[]) => list.map((r) => `${r.number} ${r.rev} ${r.why}`).join('|'); // jsonb does not keep the order of keys

/** Reads one project from the EDMS and takes over what changed, in one transaction. */
export async function syncProject(ctx: Ctx, projectId: number) {
  const p = await one(as(ctx.user), 'select code, clock_timestamp() as started from projects where id = $1', [projectId]);
  if (!p) throw new AppError(404, 'This project is not there any more.');
  const items = await fetchAll(p.code); // outside the transaction: the EDMS may be slow
  return tx(ctx.user, async (db) => {
    need(ctx.user, 'reference.manage', await member(db, ctx.user, projectId, true), 'synchronize with the EDMS');
    const before = await one(db, 'select refused from edms_sync where project_id = $1 for update', [projectId]);
    const all = items.map(row), usable = all.filter((r) => !r.problem);
    const refused: Refused[] = all.filter((r) => r.problem).map((r) => ({ number: r.get('Document Number').slice(0, 100), rev: r.get('Revision').slice(0, 20), why: r.problem! }));
    const compared = await compareRows(db, projectId, usable, can(ctx.user.role, 'document.limit'));
    const no = (r: { number: string; rev: string }, why: string) => void refused.push({ number: r.number.slice(0, 100), rev: r.rev.slice(0, 20), why });
    for (const r of compared) if (r.change === 'ERROR') no(r, r.message);
    const changes = compared.filter((r) => r.change !== 'ERROR' && r.change !== 'SAME');
    const { counts, affected } = await applyRows(db, ctx, projectId, changes, 'From the EDMS', no);
    // Not every quarter of an hour: only when something was taken over, or when what is refused changed.
    const news = changes.length > 0 || key(refused.slice(0, 500)) !== key(before?.refused ?? []);
    if (news) await audit(db, ctx, { project: projectId, entity: 'register', id: null, action: 'SYNC', new: { source: 'EDMS', sha256: createHash('sha256').update(JSON.stringify(items)).digest('hex'), ...counts, refused: refused.length, rows: listed(changes) } });
    // "Read it now" pressed while this was reading: read again at once, as this run may have missed what was asked for.
    await db.query(`update edms_sync set last_ok_at = now(), attempts = 0, last_error = null, refused = $3, counts = $4, seen = $5,
      next_at = case when asked_at > $6 then now() else now() + make_interval(mins => $2) end, asked_at = null where project_id = $1`,
      [projectId, minutes(), JSON.stringify(refused.slice(0, 500)), JSON.stringify(counts), items.length, p.started]);
    return { ...counts, affected, refused, seen: items.length };
  });
}

/** Does every project that is due. Returns how many. Several workers can call this at once: each project is taken by one of them. */
export async function runEdms(): Promise<number> {
  if (!edmsOn()) return 0;
  const user = process.env.EDMS_USER ? await userByEmail(process.env.EDMS_USER) : undefined;
  if (!user || !can(user.role, 'reference.manage', { can_approve: false, can_close: false })) throw new Error('EDMS_USER must be the e-mail of an active project manager or reviewer account');
  const ctx: Ctx = { user, ip: 'edms' };
  await tx(user, (db) => db.query(`insert into edms_sync (project_id) select m.project_id from project_members m join projects p on p.id = m.project_id where m.user_id = $1 and p.status = 'ACTIVE' on conflict do nothing`, [user.id]));
  for (let done = 0; ; done++) {
    // Taken by moving its next time first. A worker that dies here only delays the project to its next turn.
    const due = await tx(user, (db) => one(db, `update edms_sync set next_at = now() + make_interval(mins => $2) where project_id = (
        select s.project_id from edms_sync s join projects p on p.id = s.project_id join project_members m on m.project_id = p.id and m.user_id = $1
        where p.status = 'ACTIVE' and s.next_at <= now() order by s.next_at limit 1 for update of s skip locked) returning project_id, attempts`, [user.id, minutes()]));
    if (!due) return done;
    try { await syncProject(ctx, due.project_id); } catch (e) {
      const why = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      console.warn(`[edms] project ${due.project_id}: ${why}`);
      // After 1, 2, 4 … minutes, at most an hour.
      await tx(user, (db) => db.query(`update edms_sync set attempts = attempts + 1, last_error = $2, next_at = now() + make_interval(mins => least(60, (2 ^ least(attempts, 6))::int)) where project_id = $1`, [due.project_id, why]));
    }
  }
}

// ---- Project and status page

export type EdmsState = { next_at: Date; last_ok_at: Date | null; attempts: number; last_error: string | null; refused: Refused[]; counts: { documents?: number; revisions?: number; updated?: number }; seen: number };
export const edmsState = (user: User, projectId: number) => (edmsOn() ? one<EdmsState>(as(user), 'select * from edms_sync where project_id = $1', [projectId]) : undefined);

export async function syncSoon(ctx: Ctx, projectId: number) {
  const robot = process.env.EDMS_USER ? await userByEmail(process.env.EDMS_USER) : undefined;
  return tx(ctx.user, async (db) => {
    need(ctx.user, 'reference.manage', await member(db, ctx.user, projectId, true), 'synchronize with the EDMS');
    if (!edmsOn()) throw new AppError(409, 'This project is not connected to the EDMS.');
    // The connector reads only the projects its account belongs to: saying "ok" here would promise a reading that never comes.
    if (!robot || !can(robot.role, 'reference.manage', { can_approve: false, can_close: false }) || !(await one(db, 'select 1 from project_members where project_id = $1 and user_id = $2', [projectId, robot.id]))) {
      throw new AppError(409, "The EDMS connector's account is not a member of this project, so it is not read. Ask an administrator to add it.");
    }
    await db.query('insert into edms_sync (project_id, asked_at, next_at) values ($1, now(), now()) on conflict (project_id) do update set asked_at = now(), next_at = now()', [projectId]);
    return { ok: true };
  });
}

export async function edmsSetup(user: User): Promise<string> {
  need(user, 'system.view', undefined, 'view the EDMS connection');
  if (!edmsOn()) return 'Not connected. Registers are imported by hand.';
  const u = process.env.EDMS_USER ? await userByEmail(process.env.EDMS_USER) : undefined;
  return u ? `Every ${minutes()} minutes, with the access of ${u.name}` : 'EDMS_USER is not an active account, so nothing is synchronized.';
}
