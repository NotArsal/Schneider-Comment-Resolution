import { Form } from '@/components/Form';
import { Empty, Section, day, time } from '@/components/ui';
import { CLASSES, archiveList, governance } from '@/lib/governance.ts';
import { can } from '@/lib/permissions.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

const Reason = () => <label>Reason<input name="reason" required minLength={5} /></label>;
const what = (c: string) => CLASSES[c as keyof typeof CLASSES];

export default async function Records() {
  const u = await requireUser();
  const [g, archives] = await orNotFound((async () => Promise.all([governance(u), archiveList(u)]))());
  const manage = can(u.role, 'retention.manage');
  const open = g.dispositions.filter((d) => d.status === 'PROPOSED'), past = g.dispositions.filter((d) => d.status !== 'PROPOSED');
  const held = g.holds.filter((h) => !h.released_at), released = g.holds.filter((h) => h.released_at);
  const scope = (h: (typeof held)[number]) => h.code ? `Project ${h.code}` : h.customer ? `All projects of ${h.customer}` : h.project_id || h.customer_id ? 'A project or customer' : 'Everything';
  return (
    <>
      <div className="title"><h1>Records and retention</h1><span className="muted">Nothing is removed without a period, a second person and a reason.</span></div>
      <Section title="Waiting for a decision">
        {open.length === 0 ? <Empty>No removal is proposed.</Empty> : open.map((d) => (
          <div className="item" key={d.id}>
            <p><strong>{d.records} {d.records === 1 ? 'record' : 'records'}</strong> older than {day(d.cutoff)}. {what(d.data_class)}. Proposed {day(d.proposed_at)}.</p>
            <div className="halves">
              <details className="step"><summary>Approve and remove</summary><p className="note warn">This cannot be undone. Backups keep a copy for up to 30 more days.</p><Form to={`dispositions/${d.id}`} fixed={{ action: 'APPROVE' }} submit={`Remove ${d.records} ${d.records === 1 ? 'record' : 'records'}`} busy="Removing" tone="danger"><Reason /></Form></details>
              <details className="step"><summary>Keep them</summary><p className="muted">Not proposed again for 30 days.</p><Form to={`dispositions/${d.id}`} fixed={{ action: 'REJECT' }} submit="Keep" tone="plain"><Reason /></Form></details>
            </div>
          </div>))}
      </Section>
      <Section title="Retention periods" aside={<span className="fine">Comments in progress, published sheets and the audit trail are always kept</span>}>
        <div className="scroll"><table><thead><tr><th>Kind of data</th><th>Removable after</th><th>Set</th>{manage && <th />}</tr></thead><tbody>{g.rules.map((r) => (
          <tr key={r.data_class}><td>{what(r.data_class)}</td><td className="nowrap">{r.months ? `${r.months} ${r.months === 1 ? 'month' : 'months'}` : 'Never, kept'}</td><td>{r.by ? <>{r.by}, {day(r.updated_at)}<div className="muted">{r.reason}</div></> : <span className="muted">Not set</span>}</td>
            {manage && <td><details><summary>Change</summary><Form to="retention" fixed={{ dataClass: r.data_class }} submit="Save period" tone="plain"><label>Months (empty: keep)<input name="months" type="number" min={1} max={1200} defaultValue={r.months ?? ''} /></label><Reason /></Form></details></td>}</tr>))}</tbody></table></div>
        <p className="fine">The organization&apos;s records and legal owner decides the periods (21.2). Whoever sets one cannot approve a removal under it.</p>
      </Section>
      <Section title="Legal holds">
        {held.length === 0 ? <Empty>None.</Empty> : <div className="scroll"><table><thead><tr><th>Held</th><th>Reason</th><th>Placed</th>{manage && <th />}</tr></thead><tbody>{held.map((h) => (
          <tr key={h.id}><td>{scope(h)}</td><td>{h.reason}</td><td className="nowrap">{h.by}, {day(h.placed_at)}</td>{manage && <td><details><summary>Release</summary><Form to={`holds/${h.id}`} submit="Release hold" tone="danger"><Reason /></Form></details></td>}</tr>))}</tbody></table></div>}
        {manage && <details className="step"><summary>Place a hold</summary><Form to="holds" submit="Place hold">
          <div className="row"><label>What is held<select name="scope" defaultValue="PROJECT"><option value="PROJECT">One project</option><option value="CUSTOMER">All projects of a customer</option><option value="EVERYTHING">Everything</option></select></label>
            <label>Project<select name="projectId">{g.projects.map((p) => <option key={p.id} value={p.id}>{p.code}, {p.name}</option>)}</select></label>
            <label>Customer<select name="customerId">{g.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label></div><Reason /></Form></details>}
        {released.length > 0 && <details className="step"><summary>Released ({released.length})</summary><ul className="plain">{released.map((h) => <li key={h.id}>{scope(h)}: {h.reason} Placed by {h.by}, {day(h.placed_at)}. Released by {h.released_by}, {day(h.released_at)}: {h.release_reason}</li>)}</ul></details>}
      </Section>
      <Section title="Audit archive" aside={<span className="fine">Each file holds the fingerprint of the one before it</span>}>
        {archives.length === 0 ? <Empty>The first file is written within a day.</Empty> : <>
          <p>{g.archives.entries} audit entries in {g.archives.files} {g.archives.files === 1 ? 'file' : 'files'}, up to entry {g.archives.to_id}. {g.archives.bad ? <span className="tag bad"><span aria-hidden="true">!</span> {g.archives.bad} damaged</span> : <span className="tag good">All checked files agree with the database</span>}</p>
          <div className="scroll"><table><thead><tr><th>Entries</th><th>Written (UTC)</th><th>Checked (UTC)</th><th>SHA-256</th></tr></thead><tbody>{archives.map((a) => (
            <tr key={a.id}><td className="nowrap num">{a.from_id} to {a.to_id}</td><td className="nowrap">{time(a.created_at)}</td><td className="nowrap">{a.verified_at && time(a.verified_at)} {a.problem && <span className="tag bad">{a.problem}</span>}</td><td style={{ overflowWrap: 'anywhere' }}><code>{a.sha256.slice(0, 16)}…</code></td></tr>))}</tbody></table></div></>}
      </Section>
      {past.length > 0 && <Section title="Decided"><div className="scroll"><table><thead><tr><th>Kind of data</th><th>Records</th><th>Outcome</th><th>By</th><th>Reason</th></tr></thead><tbody>{past.map((d) => (
        <tr key={d.id}><td>{what(d.data_class)}</td><td className="num">{d.records}</td><td>{label(d.status === 'DONE' ? 'REMOVED' : 'KEPT')}</td><td className="nowrap">{d.by}, {day(d.decided_at)}</td><td>{d.reason}</td></tr>))}</tbody></table></div></Section>}
    </>
  );
}
