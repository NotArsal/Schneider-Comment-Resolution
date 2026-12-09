// Comment Resolution Sheet (14.3, 14.4). One sheet per document revision; every generation is a new version.
import { as, one, q, tx } from './db.ts';
import { AppError, forbidden, notFound } from './errors.ts';
import { audit, inMyProjects, member, need } from './access.ts';
import type { Ctx, User } from './auth.ts';
import { refOf } from './comments.ts';
import { notify } from './notify.ts';
import { id, type Input } from './validate.ts';
import { label } from './workflow.ts';

/** Comments closed on sheet `x` that no other approved or published sheet covers. Such a sheet can only be published, never withdrawn. */
const reliedOn = (x: string) => `select i.comment_id from crs_items i join comments c on c.id = i.comment_id and c.status = 'CLOSED' join responses r on r.id = i.response_id and r.state = 'APPROVED'
  where i.crs_id = ${x} and not exists (select 1 from crs_items j join crs t on t.id = j.crs_id where j.comment_id = i.comment_id and j.response_id = i.response_id and t.id <> ${x} and t.status in ('APPROVED','PUBLISHED'))`;

export async function generateCrs(ctx: Ctx, i: Input) {
  const revisionId = id(i, 'revisionId', 'document revision');
  return tx(ctx.user, async (db) => {
    // Locking the parent document gives two people generating at once different version numbers.
    const r = await one(db, `select r.id, r.rev, d.id as document_id, d.number, d.title, d.project_id, p.code, p.name as project_name, c.name as customer
      from revisions r join documents d on d.id = r.document_id join projects p on p.id = d.project_id join customers c on c.id = p.customer_id where r.id = $1`, [revisionId]);
    if (!r) throw notFound();
    const m = await member(db, ctx.user, r.project_id, true);
    need(ctx.user, 'crs.generate', m, 'generate a CRS');
    await db.query('select pg_advisory_xact_lock(71, $1)', [revisionId]);
    // A new version withdraws the older ones that were not published. One that comments were closed on must be published instead.
    const kept = await one(db, `select s.version from crs s where s.revision_id = $1 and s.status = 'APPROVED' and exists (${reliedOn('s.id')}) limit 1`, [revisionId]);
    if (kept) throw new AppError(409, `Comments were closed on version ${kept.version}, which is approved. Publish it before generating a new version.`);

    const items = await q(db, `select c.id, c.external_id, c.raw_text, c.location, c.discipline, c.category, c.severity, c.priority, c.status,
        re.at as reopened_at, rs.id as response_id, rs.version as response_version, rs.body as response, rs.disposition, ra.name as response_author,
        (select json_agg(json_build_object('question', question, 'answer', answer, 'earlier', state = 'RESOLVED' and coalesce(answered_at, asked_at) < re.at) order by id) from clarifications where comment_id = c.id) as clarifications,
        (select json_agg(json_build_object('decision', body, 'rationale', rationale, 'state', state, 'earlier', state <> 'PENDING' and coalesce(approved_at, created_at) < re.at) order by id) from decisions where comment_id = c.id) as decisions,
        (select json_agg(json_build_object('action', description, 'state', state, 'note', note, 'earlier', done_at < re.at) order by id) from actions where comment_id = c.id) as actions,
        (select json_agg(json_build_object('file', file_name, 'version', version, 'type', evidence_type, 'sha256', sha256) order by series) from evidence where comment_id = c.id and not superseded and approval_status <> 'REJECTED' and upload_state = 'STORED') as evidence,
        (select json_build_object('by', u.name, 'at', a.at, 'remarks', a.remarks) from approvals a join users u on u.id = a.user_id
          where a.comment_id = c.id and a.kind = 'TECHNICAL' and a.outcome = 'APPROVED' order by a.id desc limit 1) as approval,
        (select json_build_object('by', u.name, 'at', x.at, 'reason', x.reason, 'governing_ref', x.governing_ref) from closures x join users u on u.id = x.user_id
          where x.comment_id = c.id and x.response_id = rs.id order by x.id desc limit 1) as closure
      from comments c join responses rs on rs.comment_id = c.id and rs.state = 'APPROVED' join users ra on ra.id = rs.created_by
        cross join lateral (select max(at) as at from status_history where comment_id = c.id and to_status = 'REOPENED') re
      where c.revision_id = $1 and c.status in ('CRS_PENDING','CLOSED') and c.disposed_at is null order by c.id`, [revisionId]);
    if (!items.length) throw new AppError(409, 'No approved comments on this revision yet. Approve a response first.');

    const version = (await one(db, 'select coalesce(max(version), 0) + 1 as n from crs where revision_id = $1', [revisionId]))!.n;
    const snapshot = {
      header: { customer: r.customer, project: r.code, project_name: r.project_name, document: r.number, document_title: r.title, revision: r.rev,
        crs_version: version, generated_by: ctx.user.name, generated_at: new Date().toISOString() },
      items: items.map(({ response_id, ...rest }) => ({ ref: refOf(rest.id), ...rest })),
    };
    const crs = (await one(db, 'insert into crs (project_id, revision_id, version, snapshot, created_by) values ($1,$2,$3,$4,$5) returning id',
      [r.project_id, revisionId, version, JSON.stringify(snapshot), ctx.user.id]))!;
    for (const it of items) await db.query('insert into crs_items (crs_id, comment_id, response_id) values ($1,$2,$3)', [crs.id, it.id, it.response_id]);
    // Only the newest version can still be published: older ones that were not are withdrawn.
    for (const old of await q(db, `update crs set status = 'WITHDRAWN' where revision_id = $1 and id <> $2 and status in ('DRAFT','REVIEW','APPROVED') returning id, version`, [revisionId, crs.id])) {
      await audit(db, ctx, { project: r.project_id, entity: 'crs', id: old.id, action: 'WITHDRAW', new: { status: 'WITHDRAWN', reason: `Replaced by version ${version}` } });
    }
    await audit(db, ctx, { project: r.project_id, entity: 'crs', id: crs.id, action: 'GENERATE', new: { revision: r.rev, version, comments: items.map((x) => x.id) } });
    return { id: crs.id, redirect: `/crs/${crs.id}` };
  });
}

/** How a sheet names a record: its state, and whether it is from before the comment was last reopened. Older sheets do not say. */
export const standing = (x: { state?: string; earlier?: boolean }) => {
  const t = [x.state && label(x.state), x.earlier && 'before the reopening'].filter(Boolean).join(', ');
  return t && ` (${t})`;
};

const STEPS: Record<string, { from: string[]; to: string; permission: 'crs.generate' | 'crs.approve' }> = {
  SUBMIT: { from: ['DRAFT'], to: 'REVIEW', permission: 'crs.generate' },
  RETURN: { from: ['REVIEW'], to: 'DRAFT', permission: 'crs.approve' },
  APPROVE: { from: ['REVIEW'], to: 'APPROVED', permission: 'crs.approve' },
  PUBLISH: { from: ['APPROVED'], to: 'PUBLISHED', permission: 'crs.approve' },
  WITHDRAW: { from: ['DRAFT', 'REVIEW', 'APPROVED'], to: 'WITHDRAWN', permission: 'crs.generate' }, // a version nobody will publish
};

export async function crsAct(ctx: Ctx, crsId: number, action: string) {
  if (!Object.hasOwn(STEPS, action)) throw new AppError(400, 'Unknown action.');
  const step = STEPS[action];
  return tx(ctx.user, async (db) => {
    const c = await one(db, 'select id, project_id, status, version, created_by from crs where id = $1 for update', [crsId]);
    if (!c) throw notFound();
    const m = await member(db, ctx.user, c.project_id, true);
    // Taking back an approved sheet undoes an approval, so it needs the right to approve.
    need(ctx.user, action === 'WITHDRAW' && c.status === 'APPROVED' ? 'crs.approve' : step.permission, m, 'change this CRS');
    if (!step.from.includes(c.status)) throw new AppError(409, `This CRS is ${c.status.toLowerCase()}, so it cannot be moved to ${step.to.toLowerCase()}.`);
    if (action === 'WITHDRAW' && c.status === 'APPROVED') {
      const closed = await q(db, reliedOn('$1'), [crsId]);
      if (closed.length) throw new AppError(409, `${closed.map((x) => refOf(x.comment_id)).join(', ')} ${closed.length === 1 ? 'was' : 'were'} closed on this version, so it cannot be withdrawn. Publish it instead.`);
    }
    if (action === 'APPROVE' || action === 'PUBLISH') {
      // A response returned or reopened, a comment withdrawn, or evidence rejected after the sheet was generated makes the sheet out of date.
      const stale = await q(db, `select i.comment_id from crs_items i join crs s on s.id = i.crs_id join responses r on r.id = i.response_id join comments c on c.id = i.comment_id
        where i.crs_id = $1 and (r.state <> 'APPROVED' or c.status not in ('CRS_PENDING','CLOSED') or exists (select 1 from evidence e where e.comment_id = c.id and e.reviewed_at > s.created_at))`, [crsId]);
      if (stale.length) throw new AppError(409, `Out of date: ${stale.map((s) => refOf(s.comment_id)).join(', ')} changed after this version was generated. Generate a new version.`);
    }
    await db.query(`update crs set status = $2
      ${action === 'APPROVE' ? ', approved_by = $3, approved_at = now()' : action === 'PUBLISH' ? ', published_by = $3, published_at = now()' : ''} where id = $1`,
      action === 'APPROVE' || action === 'PUBLISH' ? [crsId, step.to, ctx.user.id] : [crsId, step.to]);
    if (action === 'APPROVE') {
      await db.query(`insert into approvals (comment_id, kind, outcome, response_id, remarks, user_id)
        select comment_id, 'CRS', 'APPROVED', response_id, $2, $3 from crs_items where crs_id = $1`, [crsId, `CRS version ${c.version}`, ctx.user.id]);
    }
    await audit(db, ctx, { project: c.project_id, entity: 'crs', id: crsId, action, old: { status: c.status }, new: { status: step.to } });
    const about = { project: c.project_id, link: `/crs/${crsId}` };
    if (action === 'SUBMIT') await notify(db, ctx, about, { approvers: true }, `Resolution sheet version ${c.version} is waiting for review`);
    if (action === 'RETURN') await notify(db, ctx, about, { users: [c.created_by] }, `Resolution sheet version ${c.version} was returned to draft`);
    if (action === 'PUBLISH') await notify(db, ctx, about, { roles: ['CUSTOMER', 'PROJECT_MANAGER'] }, `Resolution sheet version ${c.version} was published`);
    return { ok: true };
  });
}

export async function getCrs(user: User, crsId: number) {
  const c = await one(as(user), `select crs.*, a.name as approver, p.name as publisher from crs
    left join users a on a.id = crs.approved_by left join users p on p.id = crs.published_by where crs.id = $1`, [crsId]);
  if (!c) throw notFound();
  const m = await member(as(user), user, c.project_id);
  // Customers see a sheet only once it is published.
  if (user.role === 'CUSTOMER' && c.status !== 'PUBLISHED') throw notFound();
  return { crs: c, m };
}

export const listCrs = (user: User) => q(as(user), `select crs.id, crs.project_id, crs.version, crs.status, crs.created_at, crs.published_at, d.number, d.title, r.rev, p.code,
    (select count(*)::int from crs_items i where i.crs_id = crs.id) as items
  from crs join revisions r on r.id = crs.revision_id join documents d on d.id = r.document_id join projects p on p.id = crs.project_id
  where ${inMyProjects('crs.project_id', 1)} and ($2 or crs.status = 'PUBLISHED') order by crs.id desc limit 200`, [user.id, user.role !== 'CUSTOMER']);

/** Revisions with approved comments, offered when generating. */
export const crsCandidates = (user: User) => q(as(user), `select r.id, d.project_id, d.number, r.rev, count(*)::int as n, count(*) filter (where c.status = 'CRS_PENDING')::int as waiting
  from comments c join revisions r on r.id = c.revision_id join documents d on d.id = r.document_id
  join responses rs on rs.comment_id = c.id and rs.state = 'APPROVED'
  where c.status in ('CRS_PENDING','CLOSED') and c.disposed_at is null and c.project_id in (select id from projects where status = 'ACTIVE') and ${inMyProjects('c.project_id', 1)} group by 1,2,3,4 order by waiting desc, d.number`, [user.id]);

export function assertCanExport(user: User) {
  if (user.role === 'CUSTOMER' || user.role === 'PLATFORM_ADMIN') throw forbidden('export records');
}
