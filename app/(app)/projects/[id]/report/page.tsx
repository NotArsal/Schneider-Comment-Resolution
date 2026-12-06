import Link from 'next/link';
import { Empty, Overdue, Section, StatusTag, day, time } from '@/components/ui';
import { refOf } from '@/lib/comments.ts';
import { outcome } from '@/lib/export.ts';
import { can } from '@/lib/permissions.ts';
import { projectReport } from '@/lib/report.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { ENDED, label } from '@/lib/workflow.ts';

export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id);
  const r = await orNotFound(projectReport(u, Number.isInteger(id) && id > 0 && id < 2147483648 ? id : 0));
  const open = r.comments.filter((c) => !(ENDED as string[]).includes(c.status));
  return (
    <>
      <div className="title"><h1>Report for {r.project.code}</h1>{r.project.status === 'CLOSED' && <span className="tag off">Closed</span>}<span className="muted">{r.project.name}, {r.project.customer}. Generated {time(r.generatedAt)} UTC</span>
        <div className="push"><Link className="btn plain" href={`/projects/${id}`}>Back to project</Link>{can(u.role, 'export.full') && <a className="btn main" href={`/api/projects/${id}/report`}>Download Excel</a>}</div></div>
      <div className="figures">{r.figures.map((f) => <div key={f.label} className={f.label === 'Overdue' && f.value ? 'is-bad' : ''}><strong>{f.value ?? '–'}</strong>{f.label}</div>)}</div>
      <div className="halves">
        <Section title="By status">{r.byStatus.length ? <table><thead><tr><th>Status</th><th>Comments</th></tr></thead><tbody>{r.byStatus.map((s) => <tr key={s.status}><td>{label(s.status)}</td><td className="num">{s.n}</td></tr>)}</tbody></table> : <Empty>No comments yet.</Empty>}</Section>
        <Section title="By discipline">{r.byDiscipline.length ? <table><thead><tr><th>Discipline</th><th>Open</th><th>Overdue</th><th>Closed</th></tr></thead><tbody>{r.byDiscipline.map((d) => <tr key={d.discipline}><td>{d.discipline}</td><td className="num">{d.open}</td><td className="num">{d.overdue}</td><td className="num">{d.closed}</td></tr>)}</tbody></table> : <Empty>No comments yet.</Empty>}</Section>
        <Section title="Open work by person">{r.byPerson.length ? <table><thead><tr><th>Responsible</th><th>Open</th><th>Overdue</th></tr></thead><tbody>{r.byPerson.map((p) => <tr key={p.name ?? ''}><td>{p.name ?? 'Unassigned'}</td><td className="num">{p.open}</td><td className="num">{p.overdue}</td></tr>)}</tbody></table> : <Empty>Nothing is open.</Empty>}</Section>
        <Section title="AI suggestions">{r.ai.length ? <table><thead><tr><th>Function</th><th>Outcome</th><th>Count</th></tr></thead><tbody>{r.ai.map((a) => <tr key={`${a.kind}${a.decision}${a.reject_code}`}><td>{label(a.kind)}</td><td>{outcome(a as never)}</td><td className="num">{a.n}</td></tr>)}</tbody></table> : <Empty>No suggestions requested yet.</Empty>}</Section>
      </div>
      <Section title="Documents"><div className="scroll"><table><thead><tr><th>Document</th><th>Current revision</th><th>Open</th><th>Closed</th><th>Latest resolution sheet</th></tr></thead><tbody>{r.documents.map((d) => (
        <tr key={d.number}><td>{d.number}<div className="muted">{d.title}</div></td><td>{d.rev}</td><td className="num">{d.open}</td><td className="num">{d.closed}</td><td>{d.crs ? `Version ${d.crs.version}, revision ${d.crs.rev}, ${label(d.crs.status).toLowerCase()}` : 'None'}</td></tr>))}</tbody></table></div></Section>
      <Section title={`${open.length} open comment${open.length === 1 ? '' : 's'}`}>{open.length ? <div className="scroll"><table><thead><tr><th>Comment</th><th>Document</th><th>Status</th><th>Responsible</th><th>Due</th></tr></thead><tbody>{open.map((c) => (
        <tr key={c.id}><td className="wide"><Link href={`/comments/${c.id}`}>{refOf(c.id)}</Link><div className="clamp">{c.raw_text}</div></td><td>{c.number} Rev {c.rev}</td><td><StatusTag status={c.status} /></td><td>{c.responsible ?? <span className="muted">Unassigned</span>}</td><td className="nowrap">{day(c.due_date)} {c.overdue && <Overdue />}</td></tr>))}</tbody></table></div> : <Empty>Every comment in this project is finished.</Empty>}</Section>
    </>
  );
}
