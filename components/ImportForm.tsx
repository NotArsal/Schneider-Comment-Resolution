'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { label } from '@/lib/workflow.ts';
import { post, type Duplicate } from './Form';

type Row = { row: number; state: 'READY' | 'CHECK' | 'DUPLICATE' | 'ERROR'; message: string; duplicates?: Duplicate[]; document: string; rev: string; text: string };
type Revision = { id: number; projectId: number; name: string };
const STATE = { READY: 'Ready', CHECK: 'Check first', DUPLICATE: 'Possible duplicate', ERROR: 'Cannot import' };
const TONE = { READY: 'good', CHECK: 'warn', DUPLICATE: 'warn', ERROR: 'bad' };

export function ImportForm({ projects, revisions, disciplines }: { projects: { id: number; code: string; name: string }[]; revisions: Revision[]; disciplines: readonly string[] }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [project, setProject] = useState(String(projects[0]?.id ?? ''));
  const [revision, setRevision] = useState('');
  const [discipline, setDiscipline] = useState('');
  const [preview, setPreview] = useState<{ notes: string[]; rows: Row[] } | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pdf = !!file?.name.toLowerCase().endsWith('.pdf');

  async function send(mode: 'preview' | 'commit', e?: FormEvent) {
    e?.preventDefault();
    if (!file) return setError('Choose an Excel or PDF file.');
    const body = new FormData();
    body.set('file', file); body.set('projectId', project); body.set('mode', mode); body.set('rows', [...picked].join(','));
    // The possible duplicates this person saw and ticked anyway. The server refuses any other row that matches by now.
    body.set('confirmed', (preview?.rows ?? []).filter((x) => x.state === 'DUPLICATE' && picked.has(x.row)).map((x) => x.row).join(','));
    if (pdf) { body.set('revisionId', revision); body.set('discipline', discipline); }
    setBusy(true); setError('');
    const r = await post('import', body);
    setBusy(false);
    if (!r.ok) { if (mode === 'preview') setPreview(null); return setError(r.error ?? 'This did not work.'); }
    if (mode === 'commit') { router.push(r.redirect!); router.refresh(); return; }
    const rows = r.rows as Row[];
    setPreview({ notes: r.notes as string[], rows });
    setPicked(new Set(rows.filter((x) => x.state === 'READY').map((x) => x.row)));
  }
  const toggle = (n: number) => setPicked((p) => { const s = new Set(p); if (!s.delete(n)) s.add(n); return s; });
  const changed = () => { setPreview(null); setError(''); };

  return (
    <>
      <form className="form panel" method="post" onSubmit={(e) => send('preview', e)}>
        <label>Project<select value={project} disabled={busy} onChange={(e) => { setProject(e.target.value); setRevision(''); changed(); }}>{projects.map((p) => <option key={p.id} value={p.id}>{p.code}, {p.name}</option>)}</select></label>
        <label>Excel (.xlsx) or PDF file, up to 10 MB<input type="file" accept=".xlsx,.pdf" disabled={busy} onChange={(e) => { setFile(e.target.files?.[0] ?? null); changed(); }} /></label>
        {pdf && <>
          <p className="muted">Review notes in the PDF become comments on the revision you choose. Printed English text in a scan (up to 5 pages) is recognized too; check every row of it.</p>
          <div className="row">
            <label>Document revision the PDF reviews<select required value={revision} disabled={busy} onChange={(e) => { setRevision(e.target.value); changed(); }}><option value="" disabled>Choose</option>{revisions.filter((r) => String(r.projectId) === project).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
            <label>Discipline<select required value={discipline} disabled={busy} onChange={(e) => { setDiscipline(e.target.value); changed(); }}><option value="" disabled>Choose</option>{disciplines.map((d) => <option key={d}>{d}</option>)}</select></label>
          </div>
        </>}
        <div className="row end"><button className="btn main" disabled={busy}>{busy ? 'Reading…' : 'Check file'}</button><a className="btn plain" href="/api/import/template">Download Excel template</a></div>
        {error && <p className="alert" role="alert">{error}</p>}
      </form>
      {preview && (
        <section className="panel">
          <h2>{preview.rows.length} row{preview.rows.length === 1 ? '' : 's'} checked</h2>
          {preview.notes.map((n) => <p key={n} className="note warn">{n}</p>)}
          <p className="muted">Possible duplicates (including matches across revisions) are unticked by default. Tick a row only if you want to create a separate comment — existing records and history are preserved, and nothing is merged or deleted.</p>
          <div className="scroll"><table>
            <thead><tr><th>Import</th><th>Row</th><th>Result</th><th>Document</th><th>Comment</th></tr></thead>
            <tbody>{preview.rows.map((r) => (
              <tr key={r.row}>
                <td><input type="checkbox" aria-label={`Import row ${r.row}`} disabled={busy || r.state === 'ERROR'} checked={picked.has(r.row)} onChange={() => toggle(r.row)} /></td>
                <td className="num">{r.row}</td>
                <td>
                  <span className={`tag ${TONE[r.state]}`}>{STATE[r.state]}</span>
                  {r.duplicates?.length ? (
                    <ul className="dups">
                      {r.duplicates.map((d) => (
                        <li key={d.id} className="item">
                          <div className="cmt-meta">
                            <Link className="cmt-id" href={`/comments/${d.id}`} target="_blank" rel="noopener noreferrer">{d.ref}</Link>
                            {d.rev && <span className="tag off">Rev {d.rev}{d.same_revision === false ? ' (different revision)' : d.same_revision === true ? ' (same revision)' : ''}</span>}
                            <span className="tag off">{label(d.status)}</span>
                            <span className="fine">{d.why}</span>
                          </div>
                          <div className="fine muted clamp">{d.text}</div>
                        </li>
                      ))}
                    </ul>
                  ) : r.message ? <div className="muted">{r.message}</div> : null}
                </td>
                <td>{r.document} {r.rev && `Rev ${r.rev}`}</td><td className="pre">{r.text}</td>
              </tr>))}</tbody>
          </table></div>
          <button className="btn main" disabled={busy || !picked.size} onClick={() => send('commit')}>{busy ? 'Importing…' : `Import ${picked.size} comment${picked.size === 1 ? '' : 's'}`}</button>
        </section>
      )}
    </>
  );
}
