import Link from 'next/link';
import type { ReactNode } from 'react';
import { refOf } from '@/lib/comments.ts';
import { ENDED, PRIMARY, label, stagesDrawn, type Status } from '@/lib/workflow.ts';

export const day = (d: Date | string | null | undefined) => (!d ? '' : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
export const time = (d: Date | string) => new Date(d).toISOString().slice(0, 16).replace('T', ' ');

export function StatusTag({ status }: { status: string }) {
  const tone = status === 'CLOSED' ? 'good' : (ENDED as string[]).includes(status) ? 'off' : status === 'APPROVAL_PENDING' || status === 'CLARIFICATION_PENDING' ? 'warn' : '';
  return <span className={`tag ${tone}`}>{label(status)}</span>;
}
export const Overdue = () => <span className="tag bad"><span aria-hidden="true">!</span> Overdue</span>;

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return <section className="panel"><div className="panel-head"><h2>{title}</h2>{aside}</div>{children}</section>;
}
export const Empty = ({ children }: { children: ReactNode }) => <p className="muted">{children}</p>;

const GATES = ['DECISION_PENDING', 'APPROVAL_PENDING', 'CRS_PENDING', 'CLOSED']; // approval gates, 6.4
const SHORT: Record<string, string> = { NEW: 'New', IN_REVIEW: 'In review', CLASSIFIED: 'Classified', RESPONSE_DRAFTED: 'Response', CLARIFICATION_PENDING: 'Clarification', DECISION_PENDING: 'Decision',
  ACTION_PENDING: 'Action', EVIDENCE_PENDING: 'Evidence', APPROVAL_PENDING: 'Approval', CRS_PENDING: 'CRS', CLOSED: 'Closed' };

/** The lifecycle drawn as a single-line diagram: live up to the current stage, breakers at approval gates, open switches where a stage was skipped. */
export function LifecycleLine({ status, history }: { status: Status; history: { to_status: string }[] }) {
  const drawn = stagesDrawn(status, history.map((h) => h.to_status));
  const ended = (ENDED as string[]).includes(status) && status !== 'CLOSED';
  return (
    <div className="line-wrap">
      <ol className={`line ${ended ? 'dead' : ''}`} aria-label={`Lifecycle, currently ${label(status)}`}>
        {PRIMARY.map((s, i) => {
          const state = drawn[i], skipped = state === 'skipped';
          return (
            <li key={s} className={`${state} ${GATES.includes(s) ? 'gate' : ''}`} aria-current={state === 'now' && !ended ? 'step' : undefined}>
              <span className="mark" aria-hidden="true" /><span className="name">{SHORT[s]}{skipped && <span className="sub">skipped</span>}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function CommentTable({ rows, empty, pick = false }: { rows: Record<string, any>[]; empty: string; pick?: boolean }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  const ranked = rows.some((r) => r.similarity !== null && r.similarity !== undefined);
  return (
    <div className="scroll"><table>
      <thead><tr>{pick && <th><span className="sr">Select</span></th>}<th>Comment</th><th>Document</th><th>Status</th><th>Severity</th><th>Responsible</th><th>Due</th>{ranked && <th>Match</th>}</tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={r.id}>
          {pick && <td><input type="checkbox" name="pick" value={r.id} form="bulk" aria-label={`Select ${refOf(r.id)}`} /></td>}
          <td className="wide"><Link href={`/comments/${r.id}`}>{refOf(r.id)}</Link>{r.external_id && <span className="muted"> {r.external_id}</span>}<div className="clamp">{r.raw_text}</div></td>
          <td className="nowrap">{r.doc_number}<div className="muted">Rev {r.rev}{r.rev_status === 'SUPERSEDED' && ', superseded'}</div></td>
          <td><StatusTag status={r.status} /></td>
          <td>{r.severity ? label(r.severity) : <span className="muted">Not set</span>}</td>
          <td>{r.responsible ?? <span className="muted">Unassigned</span>}</td>
          <td className="nowrap">{day(r.due_date)} {r.overdue && <Overdue />}</td>
          {ranked && <td className="num">{Math.round(r.similarity * 100)}%</td>}
        </tr>))}</tbody>
    </table></div>
  );
}
