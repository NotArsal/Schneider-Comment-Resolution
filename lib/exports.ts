// Large exports: made by a background job, kept for a week, opened only by the person who asked (15.3, export worker).
import { createHash, randomUUID } from 'node:crypto';
import { as, one, pool, q, tx, type Db, type Row } from './db.ts';
import { AppError, forbidden, notFound } from './errors.ts';
import { auditExport } from './access.ts';
import { userById, type Ctx, type User } from './auth.ts';
import { listComments, refOf, type Filters } from './comments.ts';
import { toCsv } from './export.ts';
import { can } from './permissions.ts';
import { listAudit } from './projects.ts';
import { savedNothing } from './files.ts';
import { discardFile, getFile, putFile, removeFile } from './storage.ts';

/** Up to here the file comes at once. Above it a job makes it, however many rows there are. */
export const DIRECT_ROWS = 1000;
const CHUNK = 2000, KEPT_DAYS = 7;

export type ExportKind = 'COMMENTS' | 'AUDIT';
const COLUMNS: Record<ExportKind, string[]> = {
  COMMENTS: ['ref', 'external_id', 'project_code', 'doc_number', 'rev', 'status', 'overdue', 'security_class', 'discipline', 'package_system', 'comment_type', 'category', 'severity', 'priority', 'responsible', 'due_date', 'location', 'raw_text', 'source', 'created_at'],
  AUDIT: ['id', 'at', 'user_name', 'code', 'entity', 'entity_id', 'action', 'old_value', 'new_value', 'ip'],
};

/** `limit` at a time, as this person may see them. A long list is read newest first, `before` at a time, so it drops the sort and still has
 *  every row. A search by meaning is never more than 50, made in one go: it keeps the sort, so the file has the same rows as the table. */
async function rows(user: User, kind: ExportKind, params: Filters, limit: number, before?: number): Promise<Row[]> {
  if (kind === 'AUDIT') return listAudit(user, limit, before);
  const full = can(user.role, 'export.full');
  if (!full && !can(user.role, 'export.limited')) throw forbidden('export records');
  const { sort: _sort, ...unsorted } = params;
  const filters = params.meaning && params.q?.trim() ? params : unsorted;
  return (await listComments(user, filters, limit, !full, before)).map((r) => ({ ref: refOf(r.id), ...r }));
}

const perProject = (list: Row[], into = new Map<number, number>()) => {
  for (const r of list) if (r.project_id) into.set(r.project_id, (into.get(r.project_id) ?? 0) + 1);
  return into;
};
const record = (ctx: Ctx, kind: ExportKind, counts: Map<number, number>, details: object, db?: Db) =>
  auditExport(ctx, kind === 'AUDIT' ? 'audit' : 'comments', null, 'EXPORT', new Map([...counts].map(([p, n]) => [p, { format: 'csv', rows: n, ...details }])), db);

/** The file itself when it is small, or the number of the export that is being made. */
export async function exportCsv(ctx: Ctx, kind: ExportKind, params: Filters): Promise<{ csv: string } | { id: number }> {
  const list = await rows(ctx.user, kind, params, DIRECT_ROWS + 1);
  const filters = Object.keys(params).length ? { filters: params } : {};
  if (list.length <= DIRECT_ROWS) {
    await record(ctx, kind, perProject(list), filters);
    return { csv: toCsv(list, COLUMNS[kind]) };
  }
  return tx(ctx.user, async (db) => {
    const open = (await one<{ n: number }>(db, `select count(*)::int as n from exports where status = 'QUEUED'`))!.n;
    if (open >= 3) throw new AppError(429, 'Three of your exports are still being made. Wait for one of them.');
    const e = (await one(db, 'insert into exports (user_id, kind, params, ip, file_name) values ($1, $2, $3, $4, $5) returning id',
      [ctx.user.id, kind, JSON.stringify(params), ctx.ip, `${kind.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`]))!;
    await db.query(`insert into jobs (kind, target_id, created_by) values ('EXPORT', $1, $2)`, [e.id, ctx.user.id]);
    return { id: e.id as number };
  });
}

/** Background job. The person's rights are looked up again now, not when they asked. */
// ponytail: the whole file is put together in memory, about 60 MB for 100,000 comments. Stream it to the store beyond that.
export async function makeExport(who: { id: number }, exportId: number) {
  const user = await userById(who.id);
  const e = user && (await one(as(user), 'select * from exports where id = $1', [exportId]));
  if (!e) throw new AppError(403, 'The person who asked for this has no account any more.');
  if (e.status !== 'QUEUED') return;
  const kind = e.kind as ExportKind, ctx: Ctx = { user, ip: e.ip ?? 'job' }, counts = new Map<number, number>(), parts: Buffer[] = [];
  let before: number | undefined, n = 0;
  for (;;) {
    const list = await rows(user, kind, e.params, CHUNK, before);
    if (list.length || !n) parts.push(Buffer.from((n ? '\r\n' : '') + toCsv(list, COLUMNS[kind], !n)));
    perProject(list, counts);
    n += list.length;
    if (list.length < CHUNK) break;
    before = list.at(-1)!.id;
  }
  const bytes = Buffer.concat(parts), key = randomUUID();
  await putFile(key, bytes);
  try {
    await tx(user, async (db) => {
      const saved = await one(db, `update exports set status = 'READY', storage_key = $2, size = $3, sha256 = $4, rows = $5, projects = $6, ready_at = now(), expires_at = now() + make_interval(days => ${KEPT_DAYS}) where id = $1 and status = 'QUEUED' returning id`,
        [exportId, key, bytes.length, createHash('sha256').update(bytes).digest('hex'), n, [...counts.keys()]]);
      if (!saved) throw new AppError(409, 'another worker made this export');
      // In the same transaction: no record, no file; and no record of a file that another worker made.
      await record(ctx, kind, counts, { job: exportId, ...(Object.keys(e.params).length ? { filters: e.params } : {}) }, db);
      await db.query(`insert into notifications (user_id, link, message) values ($1, '/exports', $2)`, [user.id, `Your export of ${n} ${kind === 'AUDIT' ? 'audit entries' : 'comments'} is ready`]);
    });
  } catch (error) {
    if (savedNothing(error)) await discardFile(key); // an answer that was lost may hide a saved export
    throw error;
  }
}

export const exportFailed = (exportId: number, why: string) => pool.query(`update exports set status = 'FAILED', error = $2 where id = $1 and status = 'QUEUED'`, [exportId, why]);

export const listExports = (user: User) => q(as(user), `select id, kind, status, file_name, size, rows, error, created_at, expires_at, projects <@ my_projects() as mine from exports where user_id = $1 order by id desc limit 30`, [user.id]);

export async function openExport(ctx: Ctx, exportId: number): Promise<{ name: string; bytes: Buffer }> {
  const e = await one(as(ctx.user), `select *, projects <@ my_projects() as mine from exports where id = $1 and user_id = $2`, [exportId, ctx.user.id]);
  if (!e) throw notFound();
  if (e.status !== 'READY' || e.expires_at < new Date()) throw new AppError(410, 'This export is not available any more. Make a new one.');
  if (!e.mine || !(e.kind === 'AUDIT' ? can(ctx.user.role, 'audit.read') : can(ctx.user.role, 'export.full') || can(ctx.user.role, 'export.limited'))) throw new AppError(403, 'You no longer have access to everything in this export. Make a new one.');
  const bytes = await getFile(e.storage_key);
  await auditExport(ctx, 'export', exportId, 'DOWNLOAD', new Map((e.projects as number[]).map((p) => [p, { file: e.file_name, sha256: e.sha256 }])));
  return { name: e.file_name, bytes };
}

/** Background: files older than their week. */
export async function expireExports() {
  for (const e of await q(pool, `select id, storage_key from exports where status = 'READY' and expires_at < now() limit 500`)) {
    try {
      await removeFile(e.storage_key);
      await pool.query(`update exports set status = 'EXPIRED' where id = $1`, [e.id]);
    } catch (error) {
      console.warn(`[exports] export ${e.id} could not be removed, tried again in an hour:`, error instanceof Error ? error.message : error); // one bad file stops no other
    }
  }
}
