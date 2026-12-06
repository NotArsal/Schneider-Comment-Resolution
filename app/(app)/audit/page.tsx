import Link from 'next/link';
import { Section, time } from '@/components/ui';
import { refOf } from '@/lib/comments.ts';
import { listAudit } from '@/lib/projects.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

const show = (v: unknown) => (v ? <code style={{ fontSize: '0.8rem', overflowWrap: 'anywhere' }}>{JSON.stringify(v).slice(0, 240)}</code> : null);

export default async function Audit() {
  const u = await requireUser();
  // listAudit checks permission before its first await, so wrap it to turn the refusal into a page.
  const rows = await orNotFound((async () => listAudit(u))());
  return (
    <>
      <div className="title"><h1>Audit trail</h1><span className="muted">Append-only. Times in UTC.</span><div className="push"><Link className="btn plain" href="/exports">My exports</Link><a className="btn plain" href="/api/export/audit">Export CSV</a></div></div>
      <Section title={`Last ${rows.length} events`}><div className="scroll"><table><thead><tr><th>When</th><th>Who</th><th>Project</th><th>Record</th><th>Event</th><th>Before</th><th>After</th></tr></thead><tbody>{rows.map((a) => (
        <tr key={a.id}><td className="nowrap num">{time(a.at)}</td><td className="nowrap">{a.user_name}</td><td className="nowrap">{a.code}</td><td className="nowrap">{a.entity === 'comment' ? refOf(a.entity_id) : `${label(a.entity.toUpperCase())} ${a.entity_id ?? ''}`}</td><td className="nowrap">{label(a.action)}</td><td>{show(a.old_value)}</td><td>{show(a.new_value)}</td></tr>))}</tbody></table></div></Section>
    </>
  );
}
