import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Empty, Overdue, Section, day } from '@/components/ui';
import { can } from '@/lib/permissions.ts';
import { dashboard } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';
import { workQueue } from '@/lib/work.ts';
import { EXCEPTIONAL, PRIMARY, label } from '@/lib/workflow.ts';

export default async function Dashboard() {
  const u = await requireUser();
  if (!can(u.role, 'project.read')) redirect('/system');
  const [d, work] = await Promise.all([dashboard(u), workQueue(u)]);
  const toDo = work.reduce((n, g) => n + g.total, 0);
  const t = d.totals;
  const counts = new Map(d.byStatus.map((s) => [s.status, s.n as number]));
  const stages = [...PRIMARY, ...EXCEPTIONAL].filter((s) => (PRIMARY as readonly string[]).includes(s) || counts.has(s));
  const max = Math.max(1, ...counts.values());
  const decided = d.ai.filter((a) => a.decision !== 'WAITING' && a.decision !== 'OUTDATED');
  return (
    <>
      <div className="title"><h1>{u.role === 'AUDITOR' ? 'Overview' : toDo ? 'Your work' : 'You are up to date'}</h1>
        <div className="push">{can(u.role, 'comment.import') && <Link className="btn plain" href="/comments/import">Import</Link>}{can(u.role, 'comment.create') && <Link className="btn main" href="/comments/new">New comment</Link>}</div>
      </div>
      {work.length > 0 && <div className="work">{work.map((g) => (
        <section className="panel" key={g.title}>
          <div className="panel-head"><h2>{g.title}</h2><span className="tag">{g.total}</span></div>
          <ul className="todo">{g.items.map((x, n) => <li key={n}><Link href={x.href}><span className="clamp">{x.title}</span><span className="muted">{x.detail}{x.due && `, due ${day(x.due)}`} {x.overdue && <Overdue />}</span></Link></li>)}</ul>
          {g.total > g.items.length && <p className="fine">{g.more ? <Link href={g.more}>See all {g.total}</Link> : `${g.total - g.items.length} more`}</p>}
        </section>))}</div>}
      <div className="figures">
        <Link href="/comments?status=ACTIVE"><strong>{t.open}</strong>Open</Link>
        <Link href="/comments?overdue=1" className={t.overdue ? 'is-bad' : ''}><strong>{t.overdue}</strong>Overdue</Link>
        <Link href="/comments?assignee=none&status=ACTIVE"><strong>{t.unassigned}</strong>Unassigned</Link>
        <Link href="/comments?status=APPROVAL_PENDING"><strong>{t.approval}</strong>Waiting for approval</Link>
        <div><strong>{d.openClarifications}</strong>Open clarifications</div>
        <div><strong>{t.avg_days ?? '–'}</strong>Average days to close</div>
      </div>
      <div className="halves">
        <Section title="Comments by status">
          <table className="bars"><thead className="sr"><tr><th>Status</th><th>Comments</th><th /></tr></thead><tbody>{stages.map((s) => {
            const n = counts.get(s) ?? 0;
            return <tr key={s} title={`${label(s)}: ${n}`}><td><Link href={`/comments?status=${s}`}>{label(s)}</Link></td><td className="num">{n}</td><td style={{ width: '100%' }}>{n > 0 && <span className="bar" style={{ width: `${(n / max) * 100}%` }} />}</td></tr>;
          })}</tbody></table>
        </Section>
        <div>
          <Section title="Projects">
            {d.byProject.length ? <table><thead><tr><th>Project</th><th className="num">Open</th><th className="num">Overdue</th><th className="num">Closed</th></tr></thead>
              <tbody>{d.byProject.map((p) => <tr key={p.code}><td><Link href={`/projects/${p.id}`}>{p.code}</Link><div className="muted">{p.name}</div></td><td className="num">{p.open}</td><td className="num">{p.overdue}</td><td className="num">{p.closed}</td></tr>)}</tbody></table>
              : <Empty>You are not a member of any project with comments.</Empty>}
          </Section>
          {u.role !== 'CUSTOMER' && (
            <Section title="AI suggestions">
              {d.ai.length ? <><table><tbody>{d.ai.map((a) => <tr key={`${a.decision}${a.reject_code}`}><td>{a.decision === 'WAITING' ? 'No decision yet' : a.decision === 'OUTDATED' ? 'Never decided, now out of date' : label(a.decision)}{a.reject_code && `: ${label(a.reject_code).toLowerCase()}`}</td><td className="num">{a.n}</td></tr>)}</tbody></table>
                {d.drafts && d.drafts.drafts > 0 && <><h3>Drafts: acceptance and grounding</h3><table><tbody>
                  <tr><td>Accepted or modified, of those decided</td><td className="num">{d.drafts.accepted} of {d.drafts.decided}</td></tr>
                  <tr><td>With a value found in no source</td><td className="num">{d.drafts.unsupported} of {d.drafts.written}</td></tr>
                  <tr><td>Discarded for wrong citations</td><td className="num">{d.drafts.discarded}</td></tr>
                  <tr><td>Held back for insufficient evidence</td><td className="num">{d.drafts.insufficient} of {d.drafts.drafts}</td></tr>
                  <tr><td>Rejected as a factual error</td><td className="num">{d.drafts.factual}</td></tr></tbody></table></>}
                {decided.length > 0 && <p className="fine">A high acceptance rate is not a quality measure. Read it together with rejections and their reasons.</p>}</>
                : <Empty>No suggestions requested yet.</Empty>}
            </Section>
          )}
        </div>
      </div>
    </>
  );
}
