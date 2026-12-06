// Project report (Table 1) with the business figures of section 16.2.
import { as, one, q, type Row } from './db.ts';
import { ESCALATION_OPEN, OWNERLESS, member, need } from './access.ts';
import type { User } from './auth.ts';
import { ENDED_SQL as ENDED } from './workflow.ts';

const OPEN = `c.status <> all(${ENDED})`;
const OVERDUE = `(${OPEN} and c.due_date < current_date)`;

export async function projectReport(user: User, projectId: number) {
  const m = await member(as(user), user, projectId);
  need(user, 'internal.read', m, 'read the project report');
  const get = (sql: string) => q(as(user), sql, [projectId]);
  const [project, t, byStatus, byDiscipline, byPerson, ai, documents, comments] = await Promise.all([
    one(as(user), 'select p.code, p.name, p.status, c.name as customer from projects p join customers c on c.id = p.customer_id where p.id = $1', [projectId]),
    one(as(user), `select count(*)::int as total, count(*) filter (where ${OPEN})::int as open, count(*) filter (where ${OVERDUE})::int as overdue, count(*) filter (where c.status = 'CLOSED')::int as closed,
        count(*) filter (where ${OPEN} and ${OWNERLESS})::int as unassigned,
        (select count(*)::int from clarifications x join comments y on y.id = x.comment_id where y.project_id = $1 and x.state <> 'RESOLVED' and y.status <> all(${ENDED})) as clarifications,
        (select round(avg(extract(epoch from x.at - y.created_at) / 86400)::numeric, 1)::float8 from closures x join comments y on y.id = x.comment_id where y.project_id = $1) as days_to_close,
        (select round(avg(hours)::numeric, 1)::float8 from (
          select extract(epoch from min(h.at) filter (where h.to_status = 'RESPONSE_DRAFTED') - min(h.at) filter (where h.to_status = 'IN_REVIEW')) / 3600 as hours
          from status_history h join comments y on y.id = h.comment_id where y.project_id = $1 group by h.comment_id) s where hours is not null) as hours_to_response,
        (select count(*)::int from escalations e join comments c on c.id = e.comment_id and ${OPEN} left join actions a on a.id = e.action_id
          where c.project_id = $1 and ${ESCALATION_OPEN}) as escalations,
        (select count(*)::int from knowledge k where k.project_id = $1 and k.state in ('REVIEWED','APPROVED')) as knowledge,
        (select count(*)::int from ai_records a join comments y on y.id = a.comment_id where y.project_id = $1 and a.kind = 'DRAFT' and a.decision in ('ACCEPTED','MODIFIED')) as reused
      from comments c where c.project_id = $1`, [projectId]),
    get('select c.status, count(*)::int as n from comments c where c.project_id = $1 group by 1 order by 2 desc, 1'),
    get(`select c.discipline, count(*) filter (where ${OPEN})::int as open, count(*) filter (where ${OVERDUE})::int as overdue, count(*) filter (where c.status = 'CLOSED')::int as closed from comments c where c.project_id = $1 group by 1 order by 1`),
    get(`select u.name, count(*)::int as open, count(*) filter (where ${OVERDUE})::int as overdue from comments c left join users u on u.id = c.responsible_id where c.project_id = $1 and ${OPEN} group by 1 order by 2 desc, 1`),
    get('select a.kind, a.decision, a.reject_code, count(*)::int as n from ai_records a join comments c on c.id = a.comment_id where c.project_id = $1 group by 1, 2, 3 order by 1, 2, 3'),
    get(`select d.number, d.title, (select rev from revisions r where r.document_id = d.id and r.status = 'CURRENT') as rev,
        (select count(*)::int from comments c where c.document_id = d.id and ${OPEN}) as open, (select count(*)::int from comments c where c.document_id = d.id and c.status = 'CLOSED') as closed,
        (select json_build_object('version', s.version, 'status', s.status, 'rev', r.rev) from crs s join revisions r on r.id = s.revision_id where r.document_id = d.id and s.status <> 'WITHDRAWN' order by s.id desc limit 1) as crs
      from documents d where d.project_id = $1 order by d.number`),
    get(`select c.id, c.external_id, c.status, c.severity, c.priority, c.due_date, c.raw_text, ${OVERDUE} as overdue, d.number, r.rev, u.name as responsible
      from comments c join documents d on d.id = c.document_id join revisions r on r.id = c.revision_id left join users u on u.id = c.responsible_id
      where c.project_id = $1 order by ${OVERDUE} desc, c.due_date nulls last, c.id limit 5000`),
  ]);
  const figures: { label: string; value: number | null }[] = [
    { label: 'All comments', value: t!.total }, { label: 'Open', value: t!.open }, { label: 'Overdue', value: t!.overdue }, { label: 'Closed', value: t!.closed },
    { label: 'Unassigned', value: t!.unassigned }, { label: 'Unresolved clarifications', value: t!.clarifications }, { label: 'Open escalations', value: t!.escalations },
    { label: 'Average days to close', value: t!.days_to_close }, { label: 'Average hours from review to first response', value: t!.hours_to_response },
    { label: 'Cases approved for reuse', value: t!.knowledge }, { label: 'Responses built on earlier cases', value: t!.reused },
  ];
  return { project: project as Row, generatedAt: new Date().toISOString(), generatedBy: user.name, figures, byStatus, byDiscipline, byPerson, ai, documents, comments };
}

export type Report = Awaited<ReturnType<typeof projectReport>>;
