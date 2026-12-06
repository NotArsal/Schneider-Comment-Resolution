import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Form } from '@/components/Form';
import { Empty, Section, day } from '@/components/ui';
import { crsCandidates, listCrs } from '@/lib/crs.ts';
import { can } from '@/lib/permissions.ts';
import { requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

export default async function CrsList() {
  const u = await requireUser();
  if (!can(u.role, 'project.read')) notFound(); // the platform administrator has no project records
  const maker = can(u.role, 'crs.generate');
  const [sheets, candidates] = await Promise.all([listCrs(u), maker ? crsCandidates(u) : []]);
  return (
    <>
      <div className="title"><h1>Comment resolution sheets</h1></div>
      {maker && <Section title="Generate a sheet">
        {candidates.length ? <div style={{ maxWidth: 620 }}><Form to="crs" submit="Generate new version" busy="Generating"><label>Document revision<select name="revisionId">{candidates.map((c) => <option key={c.id} value={c.id}>{c.number} Rev {c.rev}: {c.n} approved comment{c.n === 1 ? '' : 's'}, {c.waiting} waiting for a sheet</option>)}</select></label></Form></div>
          : <Empty>No revision has an approved comment yet.</Empty>}
      </Section>}
      <Section title="Sheets">
        {sheets.length ? <div className="scroll"><table><thead><tr><th>Document</th><th>Version</th><th>Status</th><th>Comments</th><th>Created</th><th>Published</th></tr></thead><tbody>{sheets.map((s) => (
          <tr key={s.id}><td><Link href={`/crs/${s.id}`}>{s.number} Rev {s.rev}</Link><div className="muted">{s.title}</div></td><td className="num">{s.version}</td><td><span className={`tag ${s.status === 'PUBLISHED' ? 'good' : s.status === 'REVIEW' ? 'warn' : ''}`}>{label(s.status)}</span></td><td className="num">{s.items}</td><td>{day(s.created_at)}</td><td>{day(s.published_at)}</td></tr>))}</tbody></table></div>
          : <Empty>{u.role === 'CUSTOMER' ? 'No published sheets yet.' : 'No sheets yet.'}</Empty>}
      </Section>
    </>
  );
}
