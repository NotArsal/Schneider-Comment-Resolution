'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Fragment, startTransition, useState, type FormEvent, type ReactNode } from 'react';
import { label } from '@/lib/workflow.ts';

export type Duplicate = {
  id: number;
  ref: string;
  text: string;
  status: string;
  why: string;
  rev?: string;
  rev_status?: string;
  same_revision?: boolean;
  match_kind?: 'EXTERNAL_ID' | 'EXACT_TEXT' | 'SEMANTIC';
  similarity?: number | null;
};
export type Reply = { error?: string; redirect?: string; details?: { duplicates?: Duplicate[]; checks?: unknown } } & Record<string, unknown>;

/** `maxMb`: the file itself is the request, so that the server can take it in pieces. */
export async function post(to: string, body: FormData, maxMb?: number): Promise<Reply & { ok: boolean }> {
  const files = [...body.values()].filter((v) => v instanceof File), hasFile = files.length > 0;
  if (maxMb && files[0]?.size > maxMb * 1048576) return { ok: false, error: `Files are limited to ${maxMb} MB.` };
  try {
    const res = await fetch(`/api/${to}`, maxMb && files[0] ? { method: 'POST', body: files[0], headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(files[0].name), 'X-Fields': encodeURIComponent(JSON.stringify(Object.fromEntries([...body].filter(([, v]) => typeof v === 'string')))) } } : hasFile ? { method: 'POST', body }
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(body)) });
    // Not every answer is the app's own: a proxy or gateway answers with a page of its own.
    const reply = (await res.json().catch(() => ({ error: `The server answered with an error (${res.status}). Try again; if it keeps happening, tell an administrator.` }))) as Reply;
    return { ...reply, ok: res.ok };
  } catch {
    return { ok: false, error: 'The server could not be reached. Check your connection and try again.' };
  }
}

type Props = { to: string; fixed?: Record<string, string | number | boolean>; submit: string; busy?: string; tone?: 'main' | 'plain' | 'danger'; className?: string; maxMb?: number; children?: ReactNode };

/** One form for every write: posts to the API, shows the refusal, then refreshes the page. */
export function Form({ to, fixed, submit, busy = 'Saving', tone = 'main', className = '', maxMb, children }: Props) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [saves, setSaves] = useState(0);
  const [duplicates, setDuplicates] = useState<Duplicate[]>([]);
  const [dupConfirmed, setDupConfirmed] = useState(false);

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const body = new FormData(form);
    for (const [k, v] of Object.entries(fixed ?? {})) body.set(k, String(v));
    if (duplicates.length && dupConfirmed) body.set('confirmDuplicate', 'true');
    setWorking(true);
    setError('');
    const r = await post(to, body, maxMb);
    setWorking(false);
    if (!r.ok) {
      setError(r.error ?? 'This did not work.');
      setDuplicates(r.details?.duplicates ?? []);
      setDupConfirmed(false);
      return;
    }
    setDuplicates([]);
    setDupConfirmed(false);
    form.reset();
    if (r.redirect) router.push(r.redirect);
    // New fields with the refreshed page: a list keeps the choice it was first given, and would show the old value.
    startTransition(() => { router.refresh(); setSaves((n) => n + 1); });
  }

  return (
    // method="post": if someone submits before the page's script has loaded, fields must not end up in the URL.
    <form method="post" onSubmit={send} className={`form ${className}`} onChange={(e) => {
      if (duplicates.length && !(e.target instanceof HTMLInputElement && e.target.dataset.dupConfirm === '1')) {
        setDuplicates([]);
        setDupConfirmed(false);
      }
    }}>
      <Fragment key={saves}>{children}</Fragment>
      {error && <p className="alert" role="alert">{error}</p>}
      {duplicates.length > 0 && (
        <div className="note warn">
          <p><strong>Matching comment{duplicates.length === 1 ? '' : 's'} found</strong></p>
          <ul className="dups">
            {duplicates.map((d) => (
              <li key={d.id} className="item">
                <div className="cmt-meta">
                  <Link className="cmt-id" href={`/comments/${d.id}`} target="_blank" rel="noopener noreferrer">{d.ref}</Link>
                  {d.rev && <span className="tag off">Rev {d.rev}{d.same_revision === false ? ' (different revision)' : d.same_revision === true ? ' (same revision)' : ''}</span>}
                  <span className="tag off">{label(d.status)}</span>
                  <span className="fine">{d.why}</span>
                </div>
                <div className="fine pre clamp">{d.text}</div>
              </li>
            ))}
          </ul>
          <label className="check top">
            <input type="checkbox" data-dup-confirm="1" checked={dupConfirmed} onChange={(e) => setDupConfirmed(e.target.checked)} />
            <span>I reviewed the match{duplicates.length === 1 ? '' : 'es'} above and want to create a separate record. Existing comments and their history will be preserved (nothing is merged or deleted).</span>
          </label>
        </div>
      )}
      <button className={`btn ${tone}`} disabled={working || (duplicates.length > 0 && !dupConfirmed)}>{working ? `${busy}…` : duplicates.length ? 'Create anyway' : submit}</button>
    </form>
  );
}
