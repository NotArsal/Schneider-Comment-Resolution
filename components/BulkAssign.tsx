'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { post } from './Form';

/** Assigns the comments ticked in the table below it. */
export function BulkAssign({ people }: { people: { id: number; name: string }[] }) {
  const router = useRouter();
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, data = new FormData(form);
    const ids = data.getAll('pick');
    if (!ids.length) return setNote({ bad: true, text: 'Tick at least one comment.' });
    data.delete('pick');
    data.set('ids', ids.join(','));
    setBusy(true);
    const r = await post('comments/assign', data);
    setBusy(false);
    setNote({ bad: !r.ok, text: r.ok ? `${r.assigned} assigned.` : r.error ?? 'This did not work.' });
    if (r.ok) document.querySelectorAll<HTMLInputElement>('input[name="pick"]').forEach((x) => { x.checked = false; });
    router.refresh();
  }
  return (
    <form id="bulk" method="post" className="bulk" onSubmit={send}>
      <button type="button" className="btn plain" onClick={() => { const all = [...document.querySelectorAll<HTMLInputElement>('input[name="pick"]')]; const on = all.some((x) => !x.checked); all.forEach((x) => { x.checked = on; }); }}>Select all</button>
      <label>Assign ticked comments to<select name="responsibleId" required defaultValue=""><option value="" disabled>Choose</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label>Due (optional)<input type="date" name="dueDate" /></label>
      <button className="btn main" disabled={busy}>{busy ? 'Assigning…' : 'Assign'}</button>
      {note && <p className={note.bad ? 'alert' : 'note good'} role={note.bad ? 'alert' : 'status'}>{note.text}</p>}
    </form>
  );
}
