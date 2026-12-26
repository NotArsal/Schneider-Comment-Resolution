import Link from 'next/link';
import type { ReactNode } from 'react';
import { AiCard, type AiRecord } from '@/components/AiCard';
import { DISPOSITION } from '@/components/disposition';
import { Form } from '@/components/Form';
import { Refresh } from '@/components/Refresh';
import { Tabs, type TabItem } from '@/components/Tabs';
import { Empty, LifecycleLine, Overdue, Section, SeverityBadge, StatusTag, day, time } from '@/components/ui';
import { KINDS, openAiRequests } from '@/lib/ai.ts';
import { PRIORITIES, SEVERITIES, commentDetail, refOf } from '@/lib/comments.ts';
import { MAX_UPLOAD } from '@/lib/files.ts';
import { can, type Permission } from '@/lib/permissions.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { CATEGORIES } from '@/lib/training.ts';
import { ENDED, closureChecks, isActive, label, refusal, rule, skippedStages, type Status, type WorkflowAction } from '@/lib/workflow.ts';

const AI_BUTTON = { CLASSIFY: 'Suggest classification', SIMILAR: 'Find similar cases', SUMMARIZE: 'Summarize', DRAFT: 'Draft a response', RELATED: 'Find related comments' };
const dispositionName = (d: string | null) => (d ? DISPOSITION[d as keyof typeof DISPOSITION] : null);
const DispositionSelect = () => <label>Disposition<select name="disposition" defaultValue=""><option value="">Not stated</option>{Object.entries(DISPOSITION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>;
const FORWARD = [['TO_DECISION', 'Go to decision'], ['TO_ACTION', 'Go to actions'], ['TO_EVIDENCE', 'Go to evidence']] as const;

export default async function CommentPage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id);
  const d = await orNotFound(commentDetail(u, Number.isInteger(id) && id > 0 && id < 2147483648 ? id : 0));
  const { c, m, facts: f } = d;
  const status: Status = c.status;
  const may = (p: Permission) => can(u.role, p, m);
  const active = isActive(status);
  const to = `comments/${c.id}/act`;
  /** Offers a step only when this role could take it from this state. */
  const offered = (a: WorkflowAction) => may(rule(a).permission) && rule(a).from.includes(status);
  const why = (a: WorkflowAction) => refusal(a, status, f, u.id);
  const Act = ({ action, submit, tone, children, fixed }: { action: string; submit: string; tone?: 'main' | 'plain' | 'danger'; children?: ReactNode; fixed?: Record<string, string | number> }) =>
    <Form to={to} fixed={{ action, ...fixed }} submit={submit} tone={tone}>{children}</Form>;
  const Reason = ({ text = 'Reason' }: { text?: string }) => <label>{text}<input name="reason" required minLength={5} /></label>;
  const Blocked = ({ action }: { action: WorkflowAction }) => { const w = offered(action) && why(action); return w ? <p className="note warn">{w}</p> : null; };

  const forward = FORWARD.filter(([a]) => offered(a));
  const checks = closureChecks(f, { authorized: may('comment.close'), reason: 'entered below', governingRef: 'entered below' });
  const overdue = active && c.past_due;
  const asking = may('ai.use') ? await openAiRequests(u, c.id) : [];
  const newest = d.ai.filter((a, n) => d.ai.findIndex((x) => x.kind === a.kind) === n), older = d.ai.filter((a) => !newest.includes(a));
  const card = (a: (typeof d.ai)[number]) => ({ ...a, at: a.at.toISOString(), decided_at: a.decided_at?.toISOString() ?? null }) as AiRecord;
  const options = { categories: CATEGORIES, severities: SEVERITIES, priorities: PRIORITIES };
  const lastReopen = d.history.findLast((h) => h.to_status === 'REOPENED')?.at ?? 0;
  const asked = d.reopenRequests.filter((r) => r.at > lastReopen && !r.declined_at), declined = d.reopenRequests.filter((r) => r.at > lastReopen && r.declined_at);
  const latestResponse = d.responses[0];
  const workCount =
    d.clarifications.filter((x) => x.state !== 'RESOLVED').length +
    d.escalations.filter((x) => x.open && active).length +
    d.decisions.filter((x) => x.state === 'PENDING').length +
    d.actions.filter((x) => x.state === 'OPEN').length +
    d.evidence.filter((x) => !x.superseded && x.approval_status !== 'REJECTED').length;
  const hasWork = d.clarifications.length > 0 || d.escalations.length > 0 || d.decisions.length > 0 || d.actions.length > 0 || d.evidence.length > 0;
  const activityCount = d.approvals.length + d.closures.length + d.history.length;

  const workContent = (
    <>
      {!hasWork && <Empty>No clarifications, decisions, actions, or evidence recorded yet.</Empty>}
      {d.clarifications.length > 0 && <><h3>Clarifications</h3>{d.clarifications.map((x) => (
        <div className="item" key={x.id}><header><strong>{x.question}</strong><span className={`tag ${x.state === 'RESOLVED' ? 'good' : 'warn'}`}>{label(x.state)}</span></header>
          <p className="muted">{x.asker}, {time(x.asked_at)}</p>
          {x.answer && <p className="pre">{x.answer} <span className="muted">({x.answerer}, {time(x.answered_at)})</span></p>}
          {x.state === 'OPEN' && active && may('clarification.answer') && <Act action="ANSWER_CLARIFICATION" fixed={{ clarificationId: x.id }} submit="Send answer"><label>Answer<textarea name="answer" rows={2} required /></label></Act>}
          {x.state === 'ANSWERED' && active && may('clarification.resolve') && <Act action="RESOLVE_CLARIFICATION" fixed={{ clarificationId: x.id }} submit="Mark resolved" />}
        </div>))}</>}

      {d.escalations.length > 0 && <><h3 style={{ marginTop: d.clarifications.length ? 14 : 0 }}>Escalations</h3>{d.escalations.map((x) => (
        <div className="item" key={x.id}><header><strong>{x.reason}</strong><span className={`tag ${x.handled_by ? 'good' : x.open && active ? 'warn' : 'off'}`}>{x.handled_by ? 'Handled' : x.open && active ? 'Open' : 'Ended'}</span></header>
          {x.action && <p>Action: {x.action}</p>}
          <p className="muted">{x.raiser}, {time(x.raised_at)}</p>
          {x.handled_by && <p className="pre">{x.note} <span className="muted">({x.handler}, {time(x.handled_at)})</span></p>}
          {x.open && active && may('escalation.handle') && <Act action="HANDLE_ESCALATION" fixed={{ escalationId: x.id }} submit="Mark handled"><label>What was decided<textarea name="note" rows={2} required minLength={5} /></label></Act>}
        </div>))}</>}

      {d.decisions.length > 0 && <><h3 style={{ marginTop: d.clarifications.length || d.escalations.length ? 14 : 0 }}>Decisions</h3>{d.decisions.map((x) => (
        <div className="item" key={x.id}><header><strong>{x.body}</strong><span className={`tag ${x.state === 'APPROVED' ? 'good' : x.state === 'REJECTED' ? 'bad' : x.state === 'WITHDRAWN' ? 'off' : 'warn'}`}>{label(x.state)}</span></header>
          <p>{x.rationale}</p><p className="muted">{x.author}, {time(x.created_at)}{x.approver && ` · Reviewed by ${x.approver}`}</p>
          {x.state === 'PENDING' && status === 'DECISION_PENDING' && (x.created_by === u.id
            ? <><p className="note">You recorded this, so another reviewer must approve it.</p><div className="row end"><Act action="WITHDRAW_DECISION" fixed={{ decisionId: x.id }} submit="Withdraw decision" tone="plain" /></div></>
            : may('decision.approve') && <div className="row end"><Act action="REVIEW_DECISION" fixed={{ decisionId: x.id, outcome: 'APPROVED' }} submit="Approve decision" /><Act action="REVIEW_DECISION" fixed={{ decisionId: x.id, outcome: 'REJECTED' }} submit="Reject decision" tone="danger" /></div>)}
        </div>))}</>}

      {d.actions.length > 0 && <><h3 style={{ marginTop: d.clarifications.length || d.escalations.length || d.decisions.length ? 14 : 0 }}>Actions</h3>{d.actions.map((x) => (
        <div className="item" key={x.id}><header><strong>{x.description}</strong><span className={`tag ${x.state === 'DONE' ? 'good' : 'warn'}`}>{label(x.state)}</span>{x.mandatory && <span className="tag">Mandatory</span>}</header>
          <p className="muted">{x.assignee}{x.due_date && `, due ${day(x.due_date)}`}</p>{x.note && <p>{x.note} <span className="muted">({x.doer})</span></p>}
          {x.state === 'OPEN' && active && may('action.complete') && <Act action="COMPLETE_ACTION" fixed={{ actionId: x.id }} submit="Mark complete"><label>What was done<input name="note" required minLength={3} /></label></Act>}
        </div>))}</>}

      {d.evidence.length > 0 && <><h3 style={{ marginTop: d.clarifications.length || d.escalations.length || d.decisions.length || d.actions.length ? 14 : 0 }}>Evidence</h3><div className="scroll"><table><thead><tr><th>Item</th><th>File</th><th>Type</th><th>Status</th><th>Uploaded</th></tr></thead><tbody>{d.evidence.map((x) => (
        <tr key={x.id}><td className="nowrap">E{x.series} v{x.version}</td><td>{x.disposed_at ? <>{x.file_name} <span className="tag off">Removed</span></> : <a href={`/api/evidence/${x.id}`}>{x.file_name}</a>}<div className="muted">{Math.ceil(x.size / 1024)} KB · Rev {x.rev}</div></td><td>{x.evidence_type}</td><td><span className={`tag ${x.superseded ? 'off' : x.approval_status === 'APPROVED' ? 'good' : x.approval_status === 'REJECTED' ? 'bad' : ''}`}>{x.superseded ? 'Superseded' : label(x.approval_status)}</span>{x.upload_state === 'PENDING' && <span className="tag warn">Upload pending</span>}
          {x.approval_status === 'REJECTED' && <div className="muted">{x.rejecter}: {x.review_remark}</div>}
          {!x.superseded && x.approval_status !== 'REJECTED' && may('comment.approve') && ['EVIDENCE_PENDING', 'APPROVAL_PENDING', 'CRS_PENDING'].includes(status) && <details className="step"><summary>Reject</summary><Act action="REJECT_EVIDENCE" fixed={{ evidenceId: x.id }} submit="Reject evidence" tone="danger"><Reason text="What is wrong with it" /></Act></details>}</td><td>{x.uploader}<div className="muted">{time(x.uploaded_at)}</div></td></tr>))}</tbody></table></div></>}
    </>
  );

  const tabItems: TabItem[] = [
    { id: 'work', label: 'Work', count: workCount || undefined, content: workContent },
    ...(d.responses.length > 1 || d.feedback.length > 0 ? [{
      id: 'responses', label: 'Response history', count: d.responses.length,
      content: (
        <>
          {d.responses.map((r) => (
            <div className="item" key={r.id}><header><h3>Version {r.version}</h3><span className={`tag ${r.state === 'APPROVED' ? 'good' : r.state === 'REJECTED' ? 'bad' : r.state === 'SUPERSEDED' ? 'off' : ''}`}>{label(r.state)}</span>{r.disposition && <span className="tag">{dispositionName(r.disposition)}</span>}<span className="muted">{r.author}, {time(r.created_at)}</span></header><p className="pre">{r.body}</p></div>
          ))}
          {d.feedback.map((x) => <p key={x.id} className="note">{x.author} {x.verdict === 'ACCEPTED' ? 'accepts' : 'does not accept'} version {x.version}. {x.remarks}</p>)}
        </>
      ),
    }] : []),
    {
      id: 'activity', label: 'Activity', count: activityCount || undefined,
      content: (
        <>
          {activityCount === 0 && <Empty>No activity recorded yet.</Empty>}
          {(d.approvals.length > 0 || d.closures.length > 0) && (
            <div style={{ marginBottom: d.history.length ? 12 : 0 }}>
              {d.closures.map((x) => <p key={String(x.at)}><span className="tag good">Closed</span> {x.author}, {time(x.at)} — {x.reason} <span className="muted">({x.governing_ref})</span></p>)}
              {d.approvals.map((x) => <p key={x.id}><span className={`tag ${x.outcome === 'APPROVED' ? 'good' : 'bad'}`}>{x.kind === 'CRS' ? 'CRS' : label(x.kind)} {x.outcome === 'APPROVED' ? 'approved' : 'returned'}</span> {x.author}, {time(x.at)}{x.remarks && ` — ${x.remarks}`}</p>)}
            </div>
          )}
          {d.history.length > 0 && <ol className="history">{d.history.map((h) => (
            <li key={h.id}><StatusTag status={h.to_status} /> <span className="muted">{h.author} · {time(h.at)} UTC</span>{h.reason && <div className="muted" style={{ marginTop: 2 }}>{h.reason}</div>}</li>))}</ol>}
        </>
      ),
    },
    {
      id: 'details', label: 'Details',
      content: (
        <dl className="facts">
          <dt>Document</dt><dd>{c.doc_number}, {c.doc_title}, revision {c.rev}{c.edms_url && <span className="muted"> ({c.edms_url})</span>} <span className="tag">{label(c.security_class)}</span>{c.limited && <span className="tag warn">Limited access</span>}</dd>
          <dt>Location</dt><dd>{c.location ?? 'Not stated'}</dd>
          <dt>Discipline</dt><dd>{c.discipline}{c.package_system && `, ${c.package_system}`}</dd>
          {c.comment_type && <><dt>Comment type</dt><dd>{c.comment_type}</dd></>}
          <dt>Classification</dt><dd>{c.category ? `${c.category}, ${label(c.severity)}, ${label(c.priority)} priority` : 'Not classified'}</dd>
          <dt>Responsible</dt><dd>{c.responsible ?? 'Unassigned'}</dd>
          <dt>Due</dt><dd>{day(c.due_date) || 'No date'}</dd>
          <dt>Raised by</dt><dd>{c.creator}, {day(c.created_at)} ({label(c.source)}{c.external_id && `, external ID ${c.external_id}`})</dd>
          {c.carried_from && <><dt>Carried from</dt><dd><Link href={`/comments/${c.carried_from}`}>{refOf(c.carried_from)}</Link></dd></>}
          {d.links.filter((l) => !l.linked).map((l) => <FactLink key={`${l.rel}${l.id}`} rel={l.rel} id={l.id} />)}
          {d.links.some((l) => l.linked) && <><dt>Related</dt><dd>{d.links.filter((l) => l.linked).map((l) => <span key={l.id} style={{ marginRight: 12 }}><Link href={`/comments/${l.id}`}>{refOf(l.id)}</Link></span>)}</dd></>}
          {c.governing_ref && <><dt>Governing reference</dt><dd>{c.governing_ref}</dd></>}
          {d.crs.length > 0 && <><dt>Resolution sheets</dt><dd>{d.crs.map((x) => <span key={x.id}><Link href={`/crs/${x.id}`}>Version {x.version}</Link> ({label(x.status).toLowerCase()}) </span>)}</dd></>}
        </dl>
      ),
    },
  ];

  const defaultTab = hasWork ? 'work' : activityCount > 0 ? 'activity' : 'details';

  return (
    <>
      <div className="title">
        <h1>{refOf(c.id)}</h1><StatusTag status={status} />{overdue && <Overdue />}
        <span className="muted">{c.project_code}, {c.doc_number} Rev {c.rev}</span>
      </div>
      <LifecycleLine status={status} history={d.history as { to_status: string }[]} />
      {!active && status !== 'CLOSED' && <p className="note warn">This comment ended as {label(status).toLowerCase()}{c.duplicate_of ? <> of <Link href={`/comments/${c.duplicate_of}`}>{refOf(c.duplicate_of)}</Link></> : ''}. {d.history.at(-1)?.reason}</p>}
      {c.disposed_at && <p className="note warn">The content of this comment was removed under the retention policy on {day(c.disposed_at)}. Its number, history and approvals stay.</p>}
      {c.project_status === 'CLOSED' && <p className="note warn">This project is closed, so the comment can be read but not changed. A project manager can reopen the project.</p>}
      {c.rev_status === 'SUPERSEDED' && active && <p className="note warn">Revision {c.rev} has been superseded. Carry this comment forward to the current revision, or finish it here.</p>}

      <div className="cols">
        <div>
          <Section title="Comment" aside={c.location ? <span className="muted">{c.location}</span> : undefined}>
            <p className="quote pre">{c.raw_text}</p>
            {c.proposed_resolution && <p className="pre"><strong>Proposed resolution:</strong> {c.proposed_resolution}</p>}
            <div className="meta-grid">
              <div className="meta-cell"><span className="meta-label">Discipline</span><span>{c.discipline}</span></div>
              <div className="meta-cell"><span className="meta-label">Classification</span><span>{c.category ? <>{c.category} <SeverityBadge severity={c.severity} /> <span className="muted">{label(c.priority)}</span></> : <span className="dim">Unclassified</span>}</span></div>
              <div className="meta-cell"><span className="meta-label">Owner</span><span>{c.responsible ?? <span className="dim">Unassigned</span>}</span></div>
              <div className="meta-cell"><span className="meta-label">Due</span><span className={overdue ? 'due-bad' : day(c.due_date) ? 'num' : 'dim'}>{day(c.due_date) || '–'}</span></div>
            </div>
          </Section>

          <Section title={latestResponse ? `Latest response (v${latestResponse.version})` : 'Response'} aside={d.responses.length > 1 ? <span className="muted">{d.responses.length} versions</span> : undefined}>
            {!latestResponse && <Empty>{d.internal ? 'No response yet.' : 'No approved response yet.'}</Empty>}
            {latestResponse && (
              <div className="item">
                <header>
                  <span className={`tag ${latestResponse.state === 'APPROVED' ? 'good' : latestResponse.state === 'REJECTED' ? 'bad' : latestResponse.state === 'SUPERSEDED' ? 'off' : ''}`}>{label(latestResponse.state)}</span>
                  {latestResponse.disposition && <span className="tag">{dispositionName(latestResponse.disposition)}</span>}
                  <span className="muted">{latestResponse.author}, {time(latestResponse.created_at)}{latestResponse.ai_record_id && ' · AI-assisted'}</span>
                </header>
                <p className="pre" style={{ marginTop: 8 }}>{latestResponse.body}</p>
              </div>
            )}
            {d.feedback.slice(0, 1).map((x) => <p key={x.id} className="note">{x.author} {x.verdict === 'ACCEPTED' ? 'accepts' : 'does not accept'} v{x.version}. {x.remarks}</p>)}
            {may('response.feedback') && d.responses.length > 0 && active && (
              <details className="step"><summary>Review this response</summary><Act action="FEEDBACK" submit="Send review"><label>Verdict<select name="verdict"><option value="ACCEPTED">Accept</option><option value="NOT_ACCEPTED">Do not accept</option></select></label><label>Remarks<textarea name="remarks" rows={2} /></label></Act></details>
            )}
          </Section>

          <Tabs items={tabItems} initial={defaultTab} />
        </div>

        <aside>
          <Section title="Next step">
            {offered('START_REVIEW') && <Act action="START_REVIEW" submit="Start review" />}
            {status === 'IN_REVIEW' && offered('CLASSIFY') && <ClassifyForm to={to} c={c} />}
            {offered('SAVE_RESPONSE') && <Act action="SAVE_RESPONSE" submit={d.responses.length ? 'Save new version' : 'Save response'}><DispositionSelect /><label>{d.responses.length ? 'New response version' : 'Response'}<textarea name="body" rows={5} required minLength={10} /></label></Act>}
            {offered('ASK_CLARIFICATION') && <details className="step"><summary>Ask for clarification</summary><Act action="ASK_CLARIFICATION" submit="Send question"><label>Question<textarea name="question" rows={3} required minLength={10} /></label></Act></details>}
            {status === 'DECISION_PENDING' && may('decision.create') && <details className="step" open={!d.decisions.length}><summary>Record a decision</summary><Act action="ADD_DECISION" submit="Record decision"><label>Decision<textarea name="body" rows={2} required /></label><label>Rationale<textarea name="rationale" rows={2} required /></label></Act></details>}
            {status === 'ACTION_PENDING' && may('action.create') && <details className="step" open={!d.actions.length}><summary>Add an action</summary><Act action="ADD_ACTION" submit="Add action"><label>Action<textarea name="description" rows={2} required /></label><div className="row"><label>Assignee<select name="assigneeId" required defaultValue=""><option value="" disabled>Choose</option>{d.members.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Due<input type="date" name="dueDate" /></label></div><label className="check"><input type="checkbox" name="mandatory" defaultChecked />Mandatory for closure</label></Act></details>}
            {may('evidence.write') && ['RESPONSE_DRAFTED', 'CLARIFICATION_PENDING', 'DECISION_PENDING', 'ACTION_PENDING', 'EVIDENCE_PENDING'].includes(status) && (
              <details className="step" open={status === 'EVIDENCE_PENDING' && !f.currentEvidence}><summary>Upload evidence</summary><Form to={`comments/${c.id}/evidence`} submit="Upload" busy="Uploading" maxMb={MAX_UPLOAD / 1048576}><label>File (up to {MAX_UPLOAD / 1048576} MB)<input type="file" name="file" required accept=".pdf,.png,.jpg,.jpeg,.txt,.csv,.xlsx,.docx" /></label><label>Type<input name="evidenceType" required placeholder="Calculation, drawing, certificate" /></label>
                {d.evidence.length > 0 && <label>Replaces<select name="series" defaultValue=""><option value="">Nothing, this is new</option>{[...new Set(d.evidence.map((e) => e.series as number))].map((s) => <option key={s} value={s}>E{s}</option>)}</select></label>}</Form></details>
            )}
            {forward.map(([a, text]) => {
              const refused = why(a);
              const skipped = skippedStages(status, rule(a).to);
              return <details className="step" key={a}><summary>{text}</summary>{refused ? <p className="note warn">{refused}</p> : <Act action={a} submit={text}>{skipped.length > 0 && <Reason text={`Why skip ${skipped.map((s) => label(s).replace(' pending', '').toLowerCase()).join(', ')}?`} />}</Act>}</details>;
            })}
            {offered('SUBMIT_APPROVAL') && (why('SUBMIT_APPROVAL') ? <Blocked action="SUBMIT_APPROVAL" /> : <Act action="SUBMIT_APPROVAL" submit="Submit for approval" />)}
            {offered('REVISE_RESPONSE') && <details className="step"><summary>Go back and revise response</summary><Act action="REVISE_RESPONSE" submit="Go back" tone="plain"><Reason /></Act></details>}
            {offered('APPROVE') && (why('APPROVE') ? <Blocked action="APPROVE" /> : <Act action="APPROVE" submit="Approve response"><label>Remarks (optional)<input name="remarks" /></label></Act>)}
            {offered('RETURN') && <details className="step"><summary>Return for rework</summary><Act action="RETURN" submit="Return for rework" tone="danger"><Reason text="What must change" /></Act></details>}
            {offered('CLOSE') && <details className="step" open><summary>Close this comment</summary><ul className="checks">{checks.map((x, i) => [5, 6].includes(i) ? null : <li key={x.label} className={x.ok ? 'ok' : ''}>{x.label}{(i === 2 && !f.evidenceRequired) || (i === 7 && !f.crsRequired) ? ' (not required here)' : ''}</li>)}</ul>
              {checks.every((x) => x.ok) ? <Act action="CLOSE" submit="Close comment"><label>Governing document or specification<input name="governingRef" required={f.referenceRequired} defaultValue={c.governing_ref ?? ''} /></label><label>Closure reason<textarea name="reason" rows={2} required minLength={10} /></label></Act>
                : f.crsRequired && !f.crsCovers && <p className="muted">Generate and approve a sheet for {c.doc_number} Rev {c.rev} under <Link href="/crs">Resolution sheets</Link>.</p>}</details>}
            {!active && asked.map((r) => <p key={r.id} className="note warn">{r.author} asked to reopen this: {r.reason}</p>)}
            {!active && !asked.length && declined.slice(0, 1).map((r) => <p key={r.id} className="note">{r.decliner} declined {r.author}&apos;s reopen request: {r.decline_reason}</p>)}
            {offered('REOPEN') && <details className="step" open={asked.length > 0}><summary>Reopen</summary><Act action="REOPEN" submit="Reopen comment"><Reason /></Act></details>}
            {offered('REOPEN') && asked.length > 0 && <details className="step"><summary>Decline reopen request</summary><Act action="DECLINE_REOPEN" submit="Decline request" tone="plain"><Reason text="Why it stays as it is" /></Act></details>}
            {may('comment.requestReopen') && ['CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN'].includes(status) && !asked.length && <details className="step"><summary>Request reopening</summary><Act action="REQUEST_REOPEN" submit="Send request"><Reason /></Act></details>}
            <NothingToDo show={!hasStep()} status={status} />
          </Section>

          {active && (may('comment.assign') || may('comment.dispose') || may('comment.review') || may('escalation.raise')) && (
            <Section title="Manage">
              {may('comment.assign') && !c.responsible_id && <details className="step" open><summary>Assign owner</summary><Act action="ASSIGN" submit="Assign"><div className="row"><label>Responsible<select name="responsibleId" required defaultValue=""><option value="" disabled>Choose</option>{d.members.filter((x) => x.role !== 'PROJECT_MANAGER').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Due (empty: none)<input type="date" name="dueDate" defaultValue={day(c.due_date)} /></label><input type="hidden" name="setDue" value="1" /></div></Act></details>}
              {may('comment.dispose') && c.rev_status === 'SUPERSEDED' && <details className="step" open><summary>Carry forward to current revision</summary><Act action="CARRY_FORWARD" submit="Carry forward" /></details>}
              <details className="step">
                <summary>More actions</summary>
                <div style={{ paddingTop: 4 }}>
                  {may('comment.assign') && c.responsible_id && <details className="step"><summary>Reassign / change due date</summary><Act action="ASSIGN" submit="Assign"><div className="row"><label>Responsible<select name="responsibleId" required defaultValue={c.responsible_id ?? ''}><option value="" disabled>Choose</option>{d.members.filter((x) => x.role !== 'PROJECT_MANAGER').map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><label>Due (empty: none)<input type="date" name="dueDate" defaultValue={day(c.due_date)} /></label><input type="hidden" name="setDue" value="1" /></div></Act></details>}
                  {status !== 'IN_REVIEW' && offered('CLASSIFY') && <details className="step"><summary>Change classification</summary><ClassifyForm to={to} c={c} /></details>}
                  {may('comment.dispose') && (f.evidenceRequired || !c.evidence_required) && <details className="step"><summary>{c.evidence_required ? 'Make evidence optional' : 'Make evidence mandatory'}</summary><Act action="SET_EVIDENCE_RULE" fixed={{ required: c.evidence_required ? 'false' : 'true' }} submit="Save" tone="plain"><Reason /></Act></details>}
                  {may('escalation.raise') && !d.escalations.some((x) => x.open && x.raised_by) && <details className="step"><summary>Escalate to project manager</summary><Act action="ESCALATE" submit="Escalate" tone="plain"><Reason text="What is needed" /></Act></details>}
                  {may('comment.review') && <details className="step"><summary>Link related comment</summary><Form to={`comments/${c.id}/links`} submit="Link" tone="plain"><label>Related comment<input name="other" required placeholder="CMT-00012" /></label><Reason text="How they are related" /></Form></details>}
                  {offered('MARK_DUPLICATE') && <details className="step"><summary>Mark as duplicate</summary><Act action="MARK_DUPLICATE" submit="Mark as duplicate" tone="danger"><label>Duplicate of<input name="duplicateOf" required placeholder="CMT-00012" /></label><Reason /></Act></details>}
                  {([['MARK_REJECTED', 'Reject comment'], ['MARK_WITHDRAWN', 'Withdraw'], ['MARK_SUPERSEDED', 'Mark as superseded']] as const).filter(([a]) => offered(a) && (a !== 'MARK_SUPERSEDED' || c.rev_status === 'SUPERSEDED')).map(([a, text]) => <details className="step" key={a}><summary>{text}</summary><Act action={a} submit={text} tone="danger"><Reason /></Act></details>)}
                </div>
              </details>
            </Section>
          )}

          {may('ai.use') && (
            <Section title="Assistant">
              <details open={asking.some((r) => r.status === 'QUEUED') || newest.some((a) => !a.decision)}>
                <summary>AI suggestions {newest.length > 0 ? `(${newest.length})` : ''}</summary>
                <p className="muted">Suggestions only. Nothing changes until you accept it.</p>
                <div className="row end">{KINDS.filter((k) => active ? k !== 'CLASSIFY' || ['IN_REVIEW', 'CLASSIFIED'].includes(status) : k === 'SUMMARIZE').filter((k) => k !== 'DRAFT' || ['CLASSIFIED', 'RESPONSE_DRAFTED'].includes(status)).map((k) => <Form key={k} to={`comments/${c.id}/ai`} fixed={{ kind: k }} submit={AI_BUTTON[k]} busy="Working" tone="plain" />)}</div>
                {asking.map((r) => r.status === 'QUEUED' ? <p className="note" key={r.id} role="status">{AI_BUTTON[r.kind as keyof typeof AI_BUTTON]}: in progress. This page updates by itself.</p> : <p className="note warn" key={r.id}>{AI_BUTTON[r.kind as keyof typeof AI_BUTTON]}: {r.error}</p>)}
                {asking.some((r) => r.status === 'QUEUED') && <Refresh />}
                {newest.map((a) => <AiCard key={a.id} a={card(a)} canDecide={active} options={options} />)}
                {older.length > 0 && <details className="step"><summary>Earlier suggestions ({older.length})</summary>{older.map((a) => <AiCard key={a.id} a={card(a)} canDecide={false} options={options} />)}</details>}
              </details>
            </Section>
          )}
        </aside>
      </div>
    </>
  );

  /** True when the panel above already offers this person something to do. */
  function hasStep(): boolean {
    return (['START_REVIEW', 'CLASSIFY', 'SAVE_RESPONSE', 'ASK_CLARIFICATION', 'TO_DECISION', 'TO_ACTION', 'TO_EVIDENCE', 'SUBMIT_APPROVAL', 'APPROVE', 'RETURN', 'CLOSE', 'REOPEN'] as const).some(offered)
      || (may('comment.requestReopen') && ENDED.includes(status) && status !== 'SUPERSEDED');
  }
}

const WAIT: Record<string, string> = {
  NEW: 'Waiting for an engineer or reviewer to start the review.', IN_REVIEW: 'Waiting for an engineer or reviewer to classify it.', CLASSIFIED: 'Waiting for an engineer to write the response.',
  RESPONSE_DRAFTED: 'An engineer is preparing the response.', CLARIFICATION_PENDING: 'Waiting for a clarification.', DECISION_PENDING: 'Waiting for a decision.', ACTION_PENDING: 'Waiting for actions to be completed.',
  EVIDENCE_PENDING: 'Waiting for evidence.', APPROVAL_PENDING: 'Waiting for a reviewer to approve the response.', CRS_PENDING: 'Waiting for the resolution sheet and closure.', CLOSED: 'This comment is closed.', REOPENED: 'Reopened. Waiting for an engineer or reviewer to start the review.',
};

function NothingToDo({ show, status }: { show: boolean; status: string }) {
  return show ? <Empty>{WAIT[status] ?? 'This comment has ended.'}</Empty> : null;
}

function FactLink({ rel, id }: { rel: string; id: number }) {
  return <><dt>{rel.charAt(0).toUpperCase() + rel.slice(1)}</dt><dd><Link href={`/comments/${id}`}>{refOf(id)}</Link></dd></>;
}

function ClassifyForm({ to, c }: { to: string; c: Record<string, any> }) {
  return (
    <Form to={to} fixed={{ action: 'CLASSIFY' }} submit="Save classification">
      <label>Category<select name="category" required defaultValue={c.category ?? ''}><option value="" disabled>Choose</option>{CATEGORIES.map((x) => <option key={x}>{x}</option>)}</select></label>
      <div className="row">
        <label>Severity<select name="severity" required defaultValue={c.severity ?? ''}><option value="" disabled>Choose</option>{SEVERITIES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label>
        <label>Priority<select name="priority" required defaultValue={c.priority ?? ''}><option value="" disabled>Choose</option>{PRIORITIES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label>
      </div>
    </Form>
  );
}
