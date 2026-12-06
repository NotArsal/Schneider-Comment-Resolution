import Link from 'next/link';
import { Form } from '@/components/Form';
import { RegisterForm } from '@/components/RegisterForm';
import { Empty, Section, StatusTag, day, time } from '@/components/ui';
import { DISCIPLINES, PRIORITIES, refOf } from '@/lib/comments.ts';
import { edmsState } from '@/lib/edms.ts';
import { onHold } from '@/lib/governance.ts';
import { can } from '@/lib/permissions.ts';
import { SECURITY_CLASSES, projectDetail } from '@/lib/projects.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { CLOSURE_RULES, label } from '@/lib/workflow.ts';

export default async function Project({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id);
  const d = await orNotFound(projectDetail(u, Number.isInteger(id) && id > 0 && id < 2147483648 ? id : 0));
  const hold = u.role !== 'CUSTOMER' && await onHold(u, id);
  const writer = can(u.role, 'document.create', d.m);
  const edms = u.role !== 'CUSTOMER' ? await edmsState(u, id) : undefined;
  const closed = d.project.status === 'CLOSED';
  const manager = can(u.role, 'reference.manage', d.m), internal = can(u.role, 'internal.read', d.m);
  return (
    <>
      <div className="title"><h1>{d.project.code}</h1>{closed && <span className="tag off">Closed</span>}<span className="muted">{d.project.name}, {d.project.customer}</span><div className="push"><Link className="btn plain" href={`/comments?project=${id}`}>See comments</Link>{can(u.role, 'internal.read', d.m) && <Link className="btn plain" href={`/projects/${id}/report`}>Report</Link>}</div></div>
      {closed && <p className="note warn">This project is closed. Its records can be read and exported, but not changed.</p>}
      {hold && <p className="note warn">Legal hold: nothing of this project may be removed or destroyed, here or elsewhere.</p>}
      {d.affected.length > 0 && <Section title="Open comments on superseded revisions">
        <p className="muted">A newer revision exists. Open each one to carry it forward, close it, or mark it superseded.</p>
        <table><tbody>{d.affected.map((c) => <tr key={c.id}><td><Link href={`/comments/${c.id}`}>{refOf(c.id)}</Link><div className="clamp">{c.raw_text}</div></td><td>{c.number} Rev {c.rev}</td><td><StatusTag status={c.status} /></td></tr>)}</tbody></table>
      </Section>}
      <Section title="Documents and revisions" aside={<span className="fine">References only. The EDMS owns the documents.</span>}>
        {d.documents.length === 0 && <Empty>No documents registered yet.</Empty>}
        {d.documents.map((doc) => (
          <div className="item" key={doc.id}>
            <header><h3>{doc.number}</h3><span>{doc.title}</span><span className="tag">{doc.discipline}</span><span className="muted">{doc.doc_type}</span><span className="tag">{label(doc.security_class)}</span>{doc.limited && <span className="tag warn">Limited access</span>}</header>
            {d.revisions.filter((r) => r.document_id === doc.id).map((r) => (
              <div key={r.id} className="rev">
                <span><strong>Rev {r.rev}</strong> <span className={`tag ${r.status === 'CURRENT' ? 'good' : 'off'}`}>{label(r.status)}</span> {r.approval_status === 'APPROVED' ? <span className="tag good">Approved</span> : <span className="tag">For review</span>} <span className="muted">{day(r.effective_date)} {r.comments} comment{r.comments === 1 ? '' : 's'}</span></span>
                {internal && r.reference && <span className="muted">AI copy: {r.reference.name} <span className={`tag ${r.reference.status === 'READY' ? 'good' : r.reference.status === 'FAILED' ? 'bad' : 'warn'}`}>{r.reference.status === 'READY' ? (r.approval_status === 'APPROVED' && r.status === 'CURRENT' ? 'In use' : 'Not used until approved and current') : label(r.reference.status)}</span> {r.reference.message}</span>}
                {manager && r.status === 'CURRENT' && <details><summary>Approval and AI copy</summary>
                  <div className="row end" style={{ padding: '8px 0' }}>
                    <Form to={`revisions/${r.id}/approval`} fixed={{ approvalStatus: r.approval_status === 'APPROVED' ? 'FOR_REVIEW' : 'APPROVED' }} submit={r.approval_status === 'APPROVED' ? 'Set back to for review' : 'Record as approved in the EDMS'} tone="plain" />
                    {r.reference && <Form to={`references/${r.reference.id}/remove`} submit="Remove AI copy" tone="plain" />}
                  </div>
                  <Form to={`revisions/${r.id}/reference`} submit={r.reference ? 'Replace AI copy' : 'Add AI copy'} busy="Uploading" tone="plain"><label>Text PDF or .txt of this revision, so the assistant can quote it once it is approved<input type="file" name="file" required accept=".pdf,.txt" /></label></Form>
                </details>}
              </div>))}
            {writer && <details><summary>Register a new revision</summary><Form to={`documents/${doc.id}/revisions`} submit="Register revision"><div className="row"><label>Revision<input name="rev" required /></label><label>Effective date<input type="date" name="effectiveDate" /></label></div><label>What changed<input name="changeSummary" /></label></Form></details>}
            {can(u.role, 'document.limit', d.m) && <details><summary>Security class and access</summary><Form to={`documents/${doc.id}/access`} submit="Save access" tone="plain">
              <label>Security class<select name="securityClass" defaultValue={doc.security_class}>{SECURITY_CLASSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label>
              <label className="check"><input type="checkbox" name="limited" defaultChecked={doc.limited} />Only the people ticked below may see this document and its comments</label>
              <fieldset className="people"><legend className="muted">Project managers and auditors always see it.</legend>{d.members.filter((m) => !['PROJECT_MANAGER', 'AUDITOR'].includes(m.role)).map((m) => <label className="check" key={m.id}><input type="checkbox" name={`user-${m.id}`} defaultChecked={doc.people.includes(m.id)} />{m.name}, {label(m.role).toLowerCase()}</label>)}</fieldset></Form></details>}
          </div>))}
      </Section>
      <div className="halves">
        {writer && <Section title="Register a document"><Form to={`projects/${id}/documents`} submit="Register document">
          <div className="row"><label>Document number<input name="number" required /></label><label>First revision<input name="rev" required /></label></div><label>Title<input name="title" required /></label>
          <div className="row"><label>Type<input name="docType" required placeholder="Drawing, report, datasheet" /></label><label>Discipline<select name="discipline" required defaultValue=""><option value="" disabled>Choose</option>{DISCIPLINES.map((x) => <option key={x}>{x}</option>)}</select></label></div>
          <div className="row"><label>EDMS reference<input name="edmsUrl" /></label><label>Effective date<input type="date" name="effectiveDate" /></label></div>
          <label>Security class<select name="securityClass" defaultValue="INTERNAL">{SECURITY_CLASSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label></Form></Section>}
        {(manager || edms) && <Section title="Synchronize with the EDMS">
          {edms && <><p>{edms.last_ok_at ? <>Read from the EDMS {time(edms.last_ok_at)}: {edms.seen} document{edms.seen === 1 ? '' : 's'}.</> : 'Connected to the EDMS, not read yet.'}</p>
            {edms.attempts > 0 && <p className="note warn">The last {edms.attempts === 1 ? 'try' : `${edms.attempts} tries`} failed: {edms.last_error}. Work goes on with what was read before.</p>}
            {edms.refused.length > 0 && <details className="step"><summary>{edms.refused.length} document{edms.refused.length === 1 ? ' was' : 's were'} not taken over</summary><ul className="plain">{edms.refused.map((r, n) => <li key={n}><strong>{r.number || '(no number)'}</strong> {r.rev && `Rev ${r.rev}`}: {r.why}</li>)}</ul></details>}
            {manager && !closed && <Form to={`projects/${id}/edms`} submit="Read it now" tone="plain" />}
            {edms.next_at <= new Date() && <p className="fine">It is read again within a minute.</p>}</>}
          {manager && <><p className="muted">{edms ? 'Or upload' : 'Upload'} the document register. You see every change before it is applied. Open comments stay on their revision.</p><RegisterForm project={id} /></>}
        </Section>}
        {can(u.role, 'project.manage', d.m) && <Section title="Manage project">
          {!closed && <details className="step"><summary>Edit name and description</summary><Form to={`projects/${id}`} fixed={{ action: 'EDIT' }} submit="Save changes"><label>Name<input name="name" required defaultValue={d.project.name} /></label><label>Description<textarea name="description" rows={2} defaultValue={d.project.description} /></label></Form></details>}
          {closed ? <details className="step"><summary>Reopen this project</summary><Form to={`projects/${id}`} fixed={{ action: 'REOPEN' }} submit="Reopen project"><label>Reason<input name="reason" required minLength={5} /></label></Form></details>
            : <details className="step"><summary>Close this project</summary><p className="muted">Every comment must be finished first. Records stay readable, and the project can be reopened.</p><Form to={`projects/${id}`} fixed={{ action: 'CLOSE' }} submit="Close project" tone="danger"><label>Reason<input name="reason" required minLength={5} /></label></Form></details>}
        </Section>}
        {internal && <Section title="Closure conditions"><p className="muted">{d.project.closure_rules ? 'Set for this project.' : `Set for ${d.project.customer}.`} An administrator can change them.</p>
          <ul className="plain">{Object.entries(CLOSURE_RULES).map(([k, text]) => <li key={k}>{text}: <strong>{(d.project.closure_rules ?? d.project.customer_rules)[k] ? 'yes' : 'not required here'}</strong></li>)}</ul></Section>}
        {internal && <Section title="Severity and priority"><p className="muted">How the assistant suggests them. {d.project.criteria ? 'Set for this project.' : 'The general rules.'} An engineer or reviewer always decides.</p>
          <ul className="plain"><li>Critical when it mentions: <strong>{d.criteria.critical.join(', ') || 'nothing'}</strong>. Then its priority is at least {label(d.criteria.atLeast.critical).toLowerCase()}</li><li>Major when it mentions: <strong>{d.criteria.major.join(', ') || 'nothing'}</strong>. Then its priority is at least {label(d.criteria.atLeast.major).toLowerCase()}</li>
            <li>Urgent within {d.criteria.days.urgent} days of the due date, high within {d.criteria.days.high}, medium within {d.criteria.days.medium}</li></ul>
          {can(u.role, 'project.manage', d.m) && !closed && <details className="step"><summary>Change these rules</summary><Form to={`projects/${id}/criteria`} submit="Save rules" tone="plain">
            <label className="check"><input type="checkbox" name="general" defaultChecked={!d.project.criteria} />Use the general rules</label>
            <div className="own">
              <label>Critical words, one per line. End with * for any ending<textarea name="critical" rows={5} defaultValue={d.criteria.critical.join('\n')} /></label>
              <label>Major words<textarea name="major" rows={5} defaultValue={d.criteria.major.join('\n')} /></label>
              <div className="row">{([['atLeastCritical', 'Priority of critical comments, at least', d.criteria.atLeast.critical], ['atLeastMajor', 'Priority of major comments, at least', d.criteria.atLeast.major]] as const).map(([name, text, value]) => <label key={name}>{text}<select name={name} defaultValue={value}>{PRIORITIES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label>)}</div>
              <div className="row">{([['urgent', 'Urgent within days'], ['high', 'High within days'], ['medium', 'Medium within days']] as const).map(([name, text]) => <label key={name}>{text}<input type="number" name={name} min={0} max={365} defaultValue={d.criteria.days[name]} /></label>)}</div>
            </div>
            <label>Reason<input name="reason" required minLength={5} /></label></Form></details>}
        </Section>}
        {d.members.length > 0 && <Section title="Members"><table><tbody>{d.members.map((m) => <tr key={m.name}><td>{m.name}</td><td>{label(m.role)}</td><td className="muted">{[m.can_approve && 'may approve', m.can_close && 'may close'].filter(Boolean).join(', ')}</td></tr>)}</tbody></table></Section>}
      </div>
    </>
  );
}
