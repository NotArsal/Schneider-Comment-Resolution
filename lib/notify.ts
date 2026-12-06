// In-app notifications, written in the same transaction as the change they report.
import { as, one, pool, q, tx, type Db } from './db.ts';
import type { Ctx, User } from './auth.ts';
import type { Role } from './permissions.ts';
import { optId, type Input } from './validate.ts';
import { ENDED } from './workflow.ts';

type To = { users?: (number | null | undefined)[]; roles?: Role[]; approvers?: boolean };
type About = { project: number; comment?: number; link: string };

/** Never notifies the person who made the change. */
export async function notify(db: Db, ctx: Ctx, about: About, to: To, message: string) {
  const users = (to.users ?? []).filter((x): x is number => Number.isInteger(x));
  await db.query(`insert into notifications (user_id, project_id, comment_id, link, message, created_by)
    select u.id, $1, $2, $3, $4, $5 from project_members m join users u on u.id = m.user_id
    where m.project_id = $1 and u.active and u.id <> $5 and u.role <> 'PLATFORM_ADMIN'
      and (u.id = any($6::int[]) or u.role = any($7::text[]) or ($8 and (u.role = 'REVIEWER' or (u.role = 'PROJECT_MANAGER' and m.can_approve))))`,
    [about.project, about.comment ?? null, about.link, message.slice(0, 300), ctx.user.id, users, to.roles ?? [], !!to.approvers]);
}

/** Once when the due date is near and once when it has passed, to whoever owes the work (Figure 6). */
export async function sendReminders(): Promise<number> {
  const days = Number(process.env.REMIND_DAYS || 3);
  return (await one(pool, 'select send_reminders($1, $2) as n', [Number.isInteger(days) && days >= 0 ? days : 3, ENDED]))!.n;
}

/** Overdue work that its owner still has not done goes to the project managers (Table 2), once for each due date. */
export async function escalateOverdue(): Promise<number> {
  const days = Number(process.env.ESCALATE_DAYS || 3);
  return (await one(pool, 'select escalate_overdue($1, $2) as n', [Number.isInteger(days) && days >= 0 ? days : 3, ENDED]))!.n;
}

export const unreadCount = async (user: User): Promise<number> =>
  (await one(as(user), 'select count(*)::int as n from notifications where user_id = $1 and read_at is null', [user.id]))!.n;

export const listNotifications = (user: User) => q(as(user), `select n.id, n.link, n.message, n.created_at, n.read_at, p.code, coalesce(u.name, 'System') as sender
  from notifications n left join projects p on p.id = n.project_id left join users u on u.id = n.created_by where n.user_id = $1 order by n.id desc limit 100`, [user.id]);

export async function markRead(ctx: Ctx, i: Input) {
  const one = optId(i, 'id', 'notification');
  await tx(ctx.user, (db) => db.query('update notifications set read_at = now() where user_id = $1 and read_at is null and ($2::int is null or id = $2)', [ctx.user.id, one]));
  return { ok: true };
}
