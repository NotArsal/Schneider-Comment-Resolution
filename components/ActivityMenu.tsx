'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

export type MiniNotice = { id: number; link: string; message: string; code: string | null };
export type MiniExport = { id: number; file_name: string; status: string; rows: number | null; ready: boolean };

type Lists = { notices: MiniNotice[]; exports: MiniExport[] };

/** The lists are asked for each time the menu opens, not with every page. */
export function ActivityMenu({ unread }: { unread: number }) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<Lists | 'loading' | 'failed'>('loading');
  const boxRef = useRef<HTMLDivElement>(null);

  function toggle() {
    if (open) return setOpen(false);
    setOpen(true);
    setLists('loading');
    fetch('/api/activity').then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then(setLists, () => setLists('failed'));
  }

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);

  return (
    <div className="topbar-pop" ref={boxRef}>
      <button type="button" className="topbar-btn" aria-expanded={open} aria-haspopup="dialog" onClick={toggle}>
        Activity
        {unread > 0 && <span className="tab-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="pop-panel" role="dialog" aria-label="Activity">
          <h3>Notifications {unread > 0 ? `(${unread} unread)` : ''}</h3>
          {lists === 'loading' ? <p className="muted" style={{ fontSize: '0.86rem' }}>Loading…</p>
            : lists === 'failed' ? <p className="muted" style={{ fontSize: '0.86rem' }}>Your activity could not be loaded. Open the menu again, or see All activity.</p>
            : lists.notices.length === 0 ? <p className="muted" style={{ fontSize: '0.86rem' }}>No recent notifications.</p> : (
            <ul className="todo">{lists.notices.map((n) => (
              <li key={n.id}><Link href={n.link} onClick={() => setOpen(false)}><span className="clamp">{n.message}</span>{n.code && <span className="muted">{n.code}</span>}</Link></li>
            ))}</ul>
          )}
          {typeof lists === 'object' && lists.exports.length > 0 && (
            <>
              <h3 style={{ marginTop: 12 }}>Downloads</h3>
              <ul className="todo">{lists.exports.map((f) => (
                <li key={f.id}>
                  {f.ready ? <a href={`/api/exports/${f.id}`} onClick={() => setOpen(false)}><span>{f.file_name}</span><span className="muted">Ready · {f.rows} rows</span></a>
                    : <Link href="/activity?tab=downloads" onClick={() => setOpen(false)}><span>{f.file_name}</span><span className="muted">{f.status === 'QUEUED' ? 'Generating…' : f.status}</span></Link>}
                </li>
              ))}</ul>
            </>
          )}
          <div className="pop-foot">
            <Link href="/activity" onClick={() => setOpen(false)}>All activity</Link>
            <Link href="/activity?tab=downloads" onClick={() => setOpen(false)}>Downloads</Link>
          </div>
        </div>
      )}
    </div>
  );
}
