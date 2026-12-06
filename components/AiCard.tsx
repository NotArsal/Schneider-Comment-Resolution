'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Form } from './Form';
import { DISPOSITION } from './disposition';
import { label } from '@/lib/workflow.ts';

type Case = { knowledge_id: number; tag: string; ref: string; project: string; problem: string; resolution: string; governing_ref: string; state: string; similarity: number | null };
type Passage = { chunk_id: number; tag: string; document: string; title: string; rev: string; page: number; body: string; similarity: number | null };
type Source = Case | Passage;
type Related = { id: number; ref: string; text: string; status: string; place: string; similarity: number };
export type AiRecord = {
  id: number; kind: 'CLASSIFY' | 'SIMILAR' | 'SUMMARIZE' | 'DRAFT' | 'RELATED'; output: Record<string, any>; confidence: number | null; sources: Source[]; reason: string; model: string;
  at: string; requester: string; decision: string | null; reject_code: string | null; decision_reason: string | null; decider: string | null; decided_at: string | null; disposed_at?: unknown;
};
const TITLE = { CLASSIFY: 'Suggested classification', SIMILAR: 'Similar cases', SUMMARIZE: 'Summary', DRAFT: 'Suggested response', RELATED: 'Related comments' };
const match = (n: number | null) => (n === null ? 'keyword match' : `${Math.round(n * 100)}% similar`);
const when = (d: string) => d.slice(0, 16).replace('T', ' ');

/** Table 9: recommendation, confidence, sources, reason, accept / modify / reject, and the recorded decision. */
export function AiCard({ a, canDecide, options }: { a: AiRecord; canDecide: boolean; options: { categories: readonly string[]; severities: readonly string[]; priorities: readonly string[] } }) {
  const [edited, setEdited] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const o = a.output;
  const pct = a.confidence === null ? null : `${Math.min(99, Math.round(a.confidence * 100))}%`;
  const open = !a.decision;
  if (a.disposed_at) return <article className="ai"><header><h4>{TITLE[a.kind]}</h4></header><p className="muted">The content was removed under the retention policy. It was made on {when(a.at)} with {a.model}{a.decision && ` and ${label(a.decision).toLowerCase()}`}.</p></article>;
  const passages = a.sources.filter((s): s is Passage => 'chunk_id' in s), cases = a.sources.filter((s): s is Case => 'knowledge_id' in s);
  return (
    <article className="ai">
      <header>
        <h4>{TITLE[a.kind]}</h4>
        {pct && <span className={`tag ${a.kind === 'CLASSIFY' && o.band !== 'HIGH' ? 'warn' : ''}`}>{a.kind === 'CLASSIFY' ? `Confidence ${pct}` : `Closest match ${pct}`}</span>}
      </header>
      <p className="muted">{a.reason}</p>
      {a.kind === 'CLASSIFY' && o.band === 'WARNING' && <p className="note warn">Moderate confidence. Check the category before accepting.</p>}
      {(o.warnings ?? []).map((w: string) => <p key={w} className="note warn">{w}</p>)}
      {o.text && !(a.kind === 'DRAFT' && open && canDecide) && <p className="pre">{o.text}</p>}
      {a.kind === 'CLASSIFY' && !(open && canDecide) && <p>{o.category ?? 'No category'}, {label(o.severity)}, {label(o.priority)} priority</p>}

      {a.sources.length > 0 && (
        <details open={a.kind === 'SIMILAR'}>
          <summary>Sources used ({a.sources.length})</summary>
          <ul className="sources">
            {passages.map((s) => (
              <li key={s.tag}>
                <strong>[{s.tag}] {s.document} Rev {s.rev}, page {s.page}</strong> <span className="tag good">Project document</span> <span className="muted">{match(s.similarity)}</span>
                <p className="pre">{s.body}</p>
              </li>
            ))}
            {cases.map((s) => (
              <li key={s.tag}>
                <strong>[{s.tag}] {s.ref}, {s.project}</strong> <span className="tag">Earlier case, {label(s.state).toLowerCase()}</span> <span className="muted">{match(s.similarity)}</span>
                <p>{s.problem}</p><p className="pre">{s.resolution}</p><p className="muted">Reference: {s.governing_ref}</p>
              </li>
            ))}
          </ul>
        </details>
      )}

      {a.kind === 'RELATED' && !(open && canDecide) && (o.related ?? []).map((r: Related) => <p key={r.id}><Link href={`/comments/${r.id}`}>{r.ref}</Link> {r.text}</p>)}

      {open && canDecide && !o.insufficient && !rejecting && (
        <div onChange={() => setEdited(true)}>
          <Form to={`ai/${a.id}`} fixed={{ decision: 'ACCEPT' }} submit={a.kind === 'RELATED' ? 'Link ticked comments' : edited && (a.kind === 'CLASSIFY' || a.kind === 'DRAFT') ? 'Save modified version' : 'Accept'}>
            {a.kind === 'CLASSIFY' && (
              <div className="row">
                <label>Category<select name="category" defaultValue={o.category ?? ''} required><option value="" disabled>Choose</option>{options.categories.map((x) => <option key={x}>{x}</option>)}</select></label>
                <label>Severity<select name="severity" defaultValue={o.severity}>{options.severities.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label>
                <label>Priority<select name="priority" defaultValue={o.priority}>{options.priorities.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label>
              </div>
            )}
            {a.kind === 'DRAFT' && <label>Disposition<select name="disposition" defaultValue="" onChange={(e) => e.stopPropagation()}><option value="">Not stated</option>{Object.entries(DISPOSITION).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
            {a.kind === 'DRAFT' && <label>Response, edit it as needed<textarea name="body" rows={10} defaultValue={o.text} required /></label>}
            {a.kind === 'RELATED' && (o.related as Related[]).map((r) => <label className="check top" key={r.id}><input type="checkbox" name={`link-${r.id}`} /><span><Link href={`/comments/${r.id}`} target="_blank">{r.ref}</Link> {r.text} <span className="muted">{r.place}, {label(r.status).toLowerCase()}, {match(r.similarity)}</span></span></label>)}
          </Form>
        </div>
      )}
      {open && canDecide && o.insufficient && <Form to={`ai/${a.id}`} fixed={{ decision: 'REJECT', rejectCode: 'MISSING_EVIDENCE', reason: 'Insufficient evidence' }} submit="Dismiss" tone="plain" />}
      {open && canDecide && !o.insufficient && !rejecting && <button className="btn plain" onClick={() => setRejecting(true)}>Reject</button>}
      {open && canDecide && rejecting && (
        <Form to={`ai/${a.id}`} fixed={{ decision: 'REJECT' }} submit="Reject suggestion" tone="danger">
          <label>Why is it rejected?<select name="rejectCode" required defaultValue=""><option value="" disabled>Choose</option><option value="FACTUAL_ERROR">Factual error</option><option value="IRRELEVANT_SOURCE">Irrelevant source</option><option value="MISSING_EVIDENCE">Missing evidence</option><option value="OTHER">Other</option></select></label>
          <label>Details<input name="reason" required minLength={3} /></label>
        </Form>
      )}
      {open && canDecide && rejecting && <button type="button" className="btn plain" onClick={() => { setRejecting(false); setEdited(false); }}>Cancel</button>}
      {a.decision && <p className={`decision ${a.decision.toLowerCase()}`}>{label(a.decision)} by {a.decider}, {when(a.decided_at!)}{a.reject_code ? `: ${label(a.reject_code)}` : ''}{a.decision_reason ? `. ${a.decision_reason}` : ''}</p>}
      <p className="fine">{a.model}, requested by {a.requester}, {when(a.at)}</p>
    </article>
  );
}
