// Every read and write passes through here: project membership first, then role permission, then audit.
import { one, tx, type Db, type Row } from './db.ts';
import { AppError, forbidden, notFound } from './errors.ts';
import type { Ctx, User } from './auth.ts';
import { can, type Member, type Permission } from './permissions.ts';
import type { Status } from './workflow.ts';

/** `lock` stops the project being closed until this write finishes. */
export async function member(db: Db, user: User, projectId: number, lock = false): Promise<Member> {
  const m = await one<Member & { customer_id: number }>(db, `select m.can_approve, m.can_close, p.customer_id, p.status = 'CLOSED' as closed
    from project_members m join projects p on p.id = m.project_id where m.project_id = $1 and m.user_id = $2 ${lock ? 'for share of p' : ''}`, [projectId, user.id]);
  // A customer login is also pinned to its own customer, whatever the membership table says.
  if (!m || !can(user.role, 'project.read') || (user.customer_id !== null && user.customer_id !== m.customer_id)) throw notFound();
  return m;
}

export function need(user: User, p: Permission, m?: Member, what?: string) {
  if (!can(user.role, p, m && { ...m, closed: false })) throw forbidden(what);
  if (!can(user.role, p, m)) throw new AppError(409, 'This project is closed. A project manager can reopen it.');
}

export type Comment = Row & { id: number; project_id: number; status: Status; raw_text: string };

/** Loads a comment the user may see. `lock` serializes concurrent changes to it. */
export async function loadComment(db: Db, user: User, id: number, lock = false): Promise<{ c: Comment; m: Member }> {
  const c = await one<Comment>(db, `select id, customer_id, project_id, document_id, revision_id, external_id, source, discipline,
      package_system, responsible_id, comment_type, raw_text, location, category, priority, severity, due_date, status, governing_ref,
      evidence_required, duplicate_of, carried_from, proposed_resolution, created_by, created_at, updated_at, disposed_at
    from comments where id = $1 ${lock ? 'for update' : ''}`, [id]);
  if (!c) throw notFound();
  return { c, m: await member(db, user, c.project_id, lock) };
}

/** SQL condition limiting a query to projects the user belongs to. `$n` must hold the user id. */
export const inMyProjects = (column: string, n: number) => `${column} in (
  select pm.project_id from project_members pm join projects pj on pj.id = pm.project_id join users pu on pu.id = pm.user_id
  where pm.user_id = $${n} and pu.role <> 'PLATFORM_ADMIN' and (pu.customer_id is null or pu.customer_id = pj.customer_id))`;

/** A comment whose owner can no longer do the work: none, disabled, out of the project, or now in a role that does not do it. Alias c. */
export const OWNERLESS = `(c.responsible_id is null or not exists (select 1 from project_members om join users ou on ou.id = om.user_id
  where om.project_id = c.project_id and ou.id = c.responsible_id and ou.active and ou.role in ('ENGINEER','REVIEWER')))`;
/** An open action of comment c whose assignee can no longer do it. */
export const ORPHAN_ACTION = `exists (select 1 from actions oa where oa.comment_id = c.id and oa.state = 'OPEN' and not exists (select 1 from project_members am join users au on au.id = am.user_id
  where am.project_id = c.project_id and au.id = oa.assignee_id and au.active and au.role in ('ENGINEER','REVIEWER','PROJECT_MANAGER')))`;
/** An escalation still waiting: not handled, its action still open, and for the system's own, still about the current due date. Aliases e, c, a. */
export const ESCALATION_OPEN = `(e.handled_by is null and (a.id is null or a.state = 'OPEN') and (e.raised_by is not null or e.due_date = coalesce(a.due_date, c.due_date)))`;
/** A reopen request of comment c nobody has answered: not declined, and made after the comment was last reopened. Alias x. */
export const REOPEN_ASKED = `(x.declined_at is null and x.at > coalesce((select max(h.at) from status_history h where h.comment_id = x.comment_id and h.to_status = 'REOPENED'), '-infinity'))`;

/** What the assistant finds is stored with the comment, where everyone who can open the comment reads it. So a document with limited
 *  access, or of the highest class, is a source only for its own comments. $n holds the comment's document. */
export const mayBeQuoted = (n: number) => `((not d.limited and d.security_class <> 'RESTRICTED') or d.id = $${n})`;

/** Records that data left the platform. Runs before the file is sent: no record, no file. */
/** In `db` when given, so that the entry stands or falls with what it records. */
export async function auditExport(ctx: Ctx, entity: string, id: number | null, action: 'DOWNLOAD' | 'EXPORT', perProject: Map<number, unknown>, db?: Db) {
  const write = async (db: Db) => {
    for (const [project, details] of perProject) await audit(db, ctx, { project, entity, id, action, new: details });
    // An export that matched nothing still happened.
    if (!perProject.size) await audit(db, ctx, { project: null, entity, id, action, new: { rows: 0 } });
  };
  await (db ? write(db) : tx(ctx.user, write));
}

export async function audit(db: Db, ctx: Ctx, e: { project: number | null; entity: string; id: number | null; action: string; old?: unknown; new?: unknown }) {
  await db.query(`insert into audit_log (user_id, project_id, entity, entity_id, action, old_value, new_value, ip)
    values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [ctx.user.id, e.project, e.entity, e.id, e.action, e.old === undefined ? null : JSON.stringify(e.old), e.new === undefined ? null : JSON.stringify(e.new), ctx.ip]);
}
