// What each person should do next. One list per kind of work, only the kinds their role can act on.
import { as, q, type Row } from './db.ts';
import { ESCALATION_OPEN, OWNERLESS, ORPHAN_ACTION, REOPEN_ASKED, inMyProjects } from './access.ts';
import type { User } from './auth.ts';
import { refOf } from './comments.ts';
import { ENDED_SQL as ENDED, label } from './workflow.ts';

export type WorkItem = { href: string; title: string; detail: string; due: string | null; overdue: boolean };
export type WorkGroup = { title: string; total: number; items: WorkItem[]; more?: string };

const SHOWN = 6;

export async function workQueue(user: User): Promise<WorkGroup[]> {
  const mine = (column = 'c.project_id') => inMyProjects(column, 1);
  const last = `(select r.created_by from responses r where r.comment_id = c.id order by r.version desc limit 1)`;

  /** Comments matching a condition; $1 is the user. */
  const comments = async (title: string, where: string, detail: (r: Row) => string, more?: string): Promise<WorkGroup> => {
    const rows = await q(as(user), `select c.id, c.raw_text, c.status, c.due_date, (c.due_date < current_date and c.status <> all(${ENDED})) as overdue, p.code, count(*) over ()::int as total
      from comments c join projects p on p.id = c.project_id and p.status = 'ACTIVE' where $1::int is not null and ${mine()} and (${where})
      order by c.due_date nulls last, c.id limit ${SHOWN}`, [user.id]);
    return { title, total: rows[0]?.total ?? 0, more, items: rows.map((r) => ({ href: `/comments/${r.id}`, title: `${refOf(r.id)} ${r.raw_text}`, detail: detail(r), due: r.due_date, overdue: r.overdue })) };
  };
  const list = async (title: string, sql: string, item: (r: Row) => WorkItem, more?: string): Promise<WorkGroup> => {
    const rows = await q(as(user), sql, [user.id]);
    return { title, total: rows.length, more, items: rows.slice(0, SHOWN).map(item) };
  };
  const status = (r: Row) => `${label(r.status)}, ${r.code}`;
  const onComment = (r: Row): WorkItem => ({ href: `/comments/${r.comment_id}`, title: `${refOf(r.comment_id)} ${r.body}`, detail: r.code, due: r.due_date ?? null, overdue: !!r.overdue });

  // The waiting stages are the owner's again once nobody else has anything open in them.
  const assigned = () => comments('Assigned to you', `c.responsible_id = $1 and (c.status in ('NEW','REOPENED','IN_REVIEW','CLASSIFIED','RESPONSE_DRAFTED','EVIDENCE_PENDING')
    or c.status = 'CLARIFICATION_PENDING' and not exists (select 1 from clarifications x where x.comment_id = c.id and x.state <> 'RESOLVED')
    or c.status = 'DECISION_PENDING' and not exists (select 1 from decisions x where x.comment_id = c.id and x.state = 'PENDING')
    or c.status = 'ACTION_PENDING' and not exists (select 1 from actions x where x.comment_id = c.id and x.mandatory and x.state = 'OPEN'))`, status, '/comments?assignee=me&status=ACTIVE');
  const actions = () => list('Actions for you', `select a.comment_id, a.description as body, a.due_date, (a.due_date < current_date) as overdue, p.code from actions a join comments c on c.id = a.comment_id join projects p on p.id = c.project_id
    where a.assignee_id = $1 and a.state = 'OPEN' and c.status <> all(${ENDED}) and p.status = 'ACTIVE' and ${mine()} order by a.due_date nulls last, a.id`, onComment);
  const answered = () => list('Answers to review', `select x.comment_id, x.question as body, p.code from clarifications x join comments c on c.id = x.comment_id join projects p on p.id = c.project_id
    where x.state = 'ANSWERED' and (x.asked_by = $1 or c.responsible_id = $1) and c.status <> all(${ENDED}) and ${mine()} order by x.id`, onComment);

  // A project manager approves only where an administrator let them (can_approve); a reviewer everywhere.
  const approver = user.role === 'REVIEWER' ? 'true' : `exists (select 1 from project_members ap where ap.project_id = %s and ap.user_id = $1 and ap.can_approve)`;
  const toApprove = () => comments('Responses to approve', `c.status = 'APPROVAL_PENDING' and ${last} is distinct from $1 and ${approver.replace('%s', 'c.project_id')}`, status, '/comments?status=APPROVAL_PENDING');
  const sheets = () => list('Resolution sheets to review', `select s.id, s.version, d.number, r.rev from crs s join revisions r on r.id = s.revision_id join documents d on d.id = r.document_id
    join projects p on p.id = s.project_id and p.status = 'ACTIVE' where s.status in ('REVIEW','APPROVED') and ${mine('s.project_id')} and ${approver.replace('%s', 's.project_id')} order by s.id`,
    (r) => ({ href: `/crs/${r.id}`, title: `${r.number} Rev ${r.rev}, version ${r.version}`, detail: 'Review, approve or publish', due: null, overdue: false }), '/crs');
  const reopening = () => list('Reopening requests', `select x.comment_id, x.reason as body, p.code from reopen_requests x join comments c on c.id = x.comment_id join projects p on p.id = c.project_id
    where c.status in ('CLOSED','REJECTED','DUPLICATE','WITHDRAWN') and ${REOPEN_ASKED} and p.status = 'ACTIVE' and ${mine()} order by x.id`, onComment);

  const groups: Promise<WorkGroup>[] = [];
  if (user.role === 'ENGINEER') groups.push(assigned(), answered(), actions(),
    comments('Returned to you', `c.status = 'RESPONSE_DRAFTED' and ${last} = $1 and (select r.state from responses r where r.comment_id = c.id order by r.version desc limit 1) = 'REJECTED'`, status));
  if (user.role === 'REVIEWER') groups.push(
    toApprove(),
    list('Decisions to approve', `select d.comment_id, d.body, p.code from decisions d join comments c on c.id = d.comment_id join projects p on p.id = c.project_id where d.state = 'PENDING' and d.created_by <> $1 and c.status = 'DECISION_PENDING' and ${mine()} order by d.id`, onComment),
    sheets(),
    comments('Approved, waiting for a sheet or closure', `c.status = 'CRS_PENDING'`, status, '/crs'),
    reopening(),
    list('Cases to review for reuse', `select k.id, k.problem, p.code from knowledge k join projects p on p.id = k.project_id where k.state in ('DRAFT','REVIEWED') and $1::int is not null and ${mine('k.project_id')} order by k.id`,
      (r) => ({ href: '/knowledge', title: r.problem, detail: r.code, due: null, overdue: false }), '/knowledge'),
    assigned(), actions());
  if (user.role === 'PROJECT_MANAGER') groups.push(
    list('Escalated to you', `select e.comment_id, coalesce(a.description, c.raw_text) as body, e.reason, e.raised_by, coalesce(a.due_date, c.due_date) as due_date, (coalesce(a.due_date, c.due_date) < current_date) as overdue, p.code
      from escalations e join comments c on c.id = e.comment_id and c.status <> all(${ENDED}) join projects p on p.id = c.project_id and p.status = 'ACTIVE' left join actions a on a.id = e.action_id
      where ${ESCALATION_OPEN} and $1::int is not null and ${mine()} order by e.id`, (r) => ({ ...onComment(r), detail: r.raised_by ? `${r.code}. ${r.reason}` : r.code })),
    // Also an owner, or the assignee of an open action, who left the project, was disabled or changed role.
    comments('Work without an owner', `c.status <> all(${ENDED}) and (${OWNERLESS} or ${ORPHAN_ACTION})`, status, '/comments?assignee=none&status=ACTIVE'),
    toApprove(), sheets(), reopening(),
    comments('Overdue', `c.due_date < current_date and c.status <> all(${ENDED})`, status, '/comments?overdue=1'),
    comments('Comments on superseded revisions', `c.status <> all(${ENDED}) and exists (select 1 from revisions r where r.id = c.revision_id and r.status = 'SUPERSEDED')`, status),
    list('Resolution sheets in draft', `select s.id, s.version, d.number, r.rev from crs s join revisions r on r.id = s.revision_id join documents d on d.id = r.document_id where s.status = 'DRAFT' and ${mine('s.project_id')}
      and s.version = (select max(version) from crs x where x.revision_id = s.revision_id) order by s.id`, (r) => ({ href: `/crs/${r.id}`, title: `${r.number} Rev ${r.rev}, version ${r.version}`, detail: 'Send for review', due: null, overdue: false }), '/crs'),
    actions());
  if (user.role === 'CUSTOMER') groups.push(
    list('Questions for you', `select x.comment_id, x.question as body, p.code from clarifications x join comments c on c.id = x.comment_id join projects p on p.id = c.project_id where x.state = 'OPEN' and c.status <> all(${ENDED}) and $1::int is not null and ${mine()} order by x.id`, onComment),
    list('Responses to review', `select r.comment_id, r.body, p.code from responses r join comments c on c.id = r.comment_id join projects p on p.id = c.project_id where r.state = 'APPROVED' and c.status <> all(${ENDED}) and p.status = 'ACTIVE'
      and not exists (select 1 from response_feedback f where f.response_id = r.id) and $1::int is not null and ${mine()} order by r.id`, onComment),
    list('Published resolution sheets', `select s.id, s.version, d.number, r.rev, s.published_at from crs s join revisions r on r.id = s.revision_id join documents d on d.id = r.document_id where s.status = 'PUBLISHED' and $1::int is not null and ${mine('s.project_id')} order by s.published_at desc limit 5`,
      (r) => ({ href: `/crs/${r.id}`, title: `${r.number} Rev ${r.rev}, version ${r.version}`, detail: 'Published', due: null, overdue: false }), '/crs'));
  if (user.role === 'ADMIN') groups.push(
    list('People without a project', `select u.id, u.name, u.role from users u where u.active and u.role not in ('ADMIN','PLATFORM_ADMIN') and $1::int is not null and not exists (select 1 from project_members m where m.user_id = u.id) order by u.name`,
      (r) => ({ href: '/admin', title: r.name, detail: label(r.role), due: null, overdue: false }), '/admin'));
  return (await Promise.all(groups)).filter((x) => x.total > 0);
}
