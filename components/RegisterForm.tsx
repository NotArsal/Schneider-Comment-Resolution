'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { post } from './Form';

type Row = { row: number; change: 'NEW_DOCUMENT' | 'NEW_REVISION' | 'UPDATE' | 'SAME' | 'ERROR'; message: string; number: string; title: string; rev: string };
const NAME = { NEW_DOCUMENT: 'New document', NEW_REVISION: 'New revision', UPDATE: 'Update', SAME: 'No change', ERROR: 'Cannot import' };
const TONE = { NEW_DOCUMENT: 'good', NEW_REVISION: 'warn', UPDATE: '', SAME: 'off', ERROR: 'bad' };

/** Previews a document register against what is already known, then applies the ticked rows. */
export function RegisterForm({ project }: { project: number }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ notes: string[]; rows: Row[] } | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0); // a new file input after each apply, so the old file is not still shown

  async function send(mode: 'preview' | 'commit', e?: FormEvent) {
    e?.preventDefault();
    if (!file) return setError('Choose an Excel file.');
    const body = new FormData();
    body.set('file', file); body.set('mode', mode); body.set('rows', [...picked].join(','));
    setBusy(true); setError('');
    const r = await post(`projects/${project}/register`, body);
    setBusy(false);
    if (!r.ok) { if (mode === 'preview') setPreview(null); return setError(r.error ?? 'This did not work.'); }
    if (mode === 'commit') { setPreview(null); setFile(null); setRound((n) => n + 1); router.refresh(); return; }
    const rows = r.rows as Row[];
    setPreview({ notes: r.notes as string[], rows });
    setPicked(new Set(rows.filter((x) => x.change !== 'SAME' && x.change !== 'ERROR').map((x) => x.row)));
  }
  const toggle = (n: number) => setPicked((p) => { const s = new Set(p); if (!s.delete(n)) s.add(n); return s; });

  return (
    <>
      <form className="form" method="post" onSubmit={(e) => send('preview', e)}>
        <label>Document register from the EDMS (.xlsx)<input key={round} type="file" accept=".xlsx" disabled={busy} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); setError(''); }} /></label>
        <div className="row end"><button className="btn main" disabled={busy}>{busy ? 'Reading…' : 'Compare'}</button><a className="btn plain" href="/api/register/template">Download template</a></div>
        {error && <p className="alert" role="alert">{error}</p>}
      </form>
      {preview && <>
        {preview.notes.map((n) => <p key={n} className="note warn">{n}</p>)}
        <div className="scroll"><table><thead><tr><th>Apply</th><th>Result</th><th>Document</th></tr></thead><tbody>{preview.rows.map((r) => (
          <tr key={r.row}><td><input type="checkbox" aria-label={`Apply row ${r.row}`} disabled={busy || r.change === 'ERROR' || r.change === 'SAME'} checked={picked.has(r.row)} onChange={() => toggle(r.row)} /></td>
            <td><span className={`tag ${TONE[r.change]}`}>{NAME[r.change]}</span><div className="muted">{r.message}</div></td><td>{r.number} Rev {r.rev}<div className="muted">{r.title}</div></td></tr>))}</tbody></table></div>
        <button className="btn main" disabled={busy || !picked.size} onClick={() => send('commit')}>{busy ? 'Applying…' : `Apply ${picked.size} change${picked.size === 1 ? '' : 's'}`}</button>
      </>}
    </>
  );
}
