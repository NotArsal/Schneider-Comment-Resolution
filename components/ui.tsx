import Link from 'next/link';
import type { ReactNode } from 'react';
import { CommentRow } from './CommentRow';
import { refOf } from '@/lib/comments.ts';
import { ENDED, PRIMARY, label, stagesDrawn, type Status } from '@/lib/workflow.ts';

export const day = (d: Date | string | null | undefined) => (!d ? '' : d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
export const time = (d: Date | string) => new Date(d).toISOString().slice(0, 16).replace('T', ' ');

const IN_PROGRESS = new Set(['IN_REVIEW', 'CLASSIFIED', 'RESPONSE_DRAFTED', 'DECISION_PENDING', 'ACTION_PENDING', 'EVIDENCE_PENDING', 'CRS_PENDING', 'REOPENED']);

export function StatusTag({ status }: { status: string }) {
  const tone = status === 'CLOSED' ? 'good' : (ENDED as string[]).includes(status) ? 'off' : status === 'APPROVAL_PENDING' || status === 'CLARIFICATION_PENDING' ? 'warn' : IN_PROGRESS.has(status) ? 'info' : '';
  const mark = status === 'CLOSED' ? '✓' : (ENDED as string[]).includes(status) ? '—' : status === 'APPROVAL_PENDING' || status === 'CLARIFICATION_PENDING' ? '◔' : IN_PROGRESS.has(status) ? '●' : '○';
  return <span className={`tag pill ${tone}`}><span aria-hidden="true">{mark}</span>{label(status)}</span>;
}

export function SeverityBadge({ severity }: { severity: string | null | undefined }) {
  if (!severity) return <span className="dim">–</span>;
  const cls = severity.toLowerCase();
  return <span className={`sev ${cls}`}>{label(severity)}</span>;
}

export const Overdue = () => <span className="tag pill bad"><span aria-hidden="true">!</span>Overdue</span>;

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
      <thead><tr>{pick && <th><span className="sr">Select</span></th>}<th>Status</th><th>Comment</th><th>Document</th><th>Severity</th><th>Responsible</th><th>Due</th>{ranked && <th className="num">Match</th>}</tr></thead>
      <tbody>{rows.map((r) => (
        <CommentRow key={r.id} href={`/comments/${r.id}`} className={r.overdue ? 'is-overdue' : undefined}>
          {pick && <td><input type="checkbox" name="pick" value={r.id} form="bulk" aria-label={`Select ${refOf(r.id)}`} /></td>}
          <td className="nowrap"><StatusTag status={r.status} /></td>
          <td className="wide">
            <div className="cmt-text clamp">{r.raw_text}</div>
            <div className="cmt-meta">
              <Link className="cmt-id" href={`/comments/${r.id}`}>{refOf(r.id)}</Link>
              {r.external_id && <span>{r.external_id}</span>}
            </div>
          </td>
          <td className="nowrap">{r.doc_number}<div className="muted" style={{ fontSize: '0.82rem' }}>{r.project_code ? `${r.project_code} ` : ''}Rev {r.rev}{r.rev_status === 'SUPERSEDED' && ' (superseded)'}</div></td>
          <td className="nowrap"><SeverityBadge severity={r.severity} /></td>
          <td>{r.responsible ?? <span className="dim">Unassigned</span>}</td>
          <td className="nowrap"><span className={r.overdue ? 'due-bad' : r.due_date ? 'num' : 'dim'}>{day(r.due_date) || '–'}</span> {r.overdue && <Overdue />}</td>
          {ranked && <td className="num">{Math.round(r.similarity * 100)}%</td>}
        </CommentRow>))}</tbody>
    </table></div>
  );
}
