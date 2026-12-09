import Link from 'next/link';
import { Form } from '@/components/Form';
import { Refresh } from '@/components/Refresh';
import { Tabs, type TabItem } from '@/components/Tabs';
import { Empty, day, time } from '@/components/ui';
import { orLog } from '@/lib/errors.ts';
import { listExports } from '@/lib/exports.ts';
import { listNotifications } from '@/lib/notify.ts';
import { can } from '@/lib/permissions.ts';
import { requireUser } from '@/lib/session.ts';

export default async function Activity({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const u = await requireUser();
  const inProjects = can(u.role, 'project.read');
  const canExport = can(u.role, 'export.full') || can(u.role, 'export.limited') || can(u.role, 'audit.read');
  type Notices = Awaited<ReturnType<typeof listNotifications>>;
  type Files = Awaited<ReturnType<typeof listExports>>;
  const [noticeRes, exportRes, raw] = await Promise.all([
    inProjects ? listNotifications(u).then((data) => ({ ok: true as const, data }), orLog('activity notifications', { ok: false as const, data: [] as Notices })) : { ok: true as const, data: [] as Notices },
    canExport ? listExports(u).then((data) => ({ ok: true as const, data }), orLog('activity exports', { ok: false as const, data: [] as Files })) : { ok: true as const, data: [] as Files },
    searchParams,
  ]);
  const items = noticeRes.data, exportsList = exportRes.data;
  const unread = items.filter((n) => !n.read_at).length;
  const jobs = exportsList.filter((e) => e.status === 'QUEUED' || e.status === 'FAILED');

  const tabItems: TabItem[] = [
    ...(inProjects ? [{
      id: 'notifications',
      label: 'Notifications',
      count: unread || undefined,
      content: (
        <>
          {unread > 0 && <div style={{ marginBottom: 12 }}><Form to="notifications" submit="Mark all as read" tone="plain" /></div>}
          {!noticeRes.ok ? <p className="note warn">Notifications could not be loaded. Try again in a moment.</p> : items.length === 0 ? <Empty>You will see assignments, questions, approvals and returns here.</Empty> : (
            <ul className="todo">{items.map((n) => (
              <li key={n.id} className={n.read_at ? 'read' : ''}><div className="notice">
                <Link href={n.link}><span>{n.message}</span><span className="muted">{n.sender}{n.code && `, ${n.code}`}, {time(n.created_at)} UTC</span></Link>
                {!n.read_at && <Form to="notifications" fixed={{ id: n.id }} submit="Mark as read" tone="plain" />}
              </div></li>))}</ul>
          )}
        </>
      ),
    }] : []),
    ...(canExport ? [{
      id: 'downloads',
      label: 'Downloads',
      count: exportsList.filter((e) => e.status === 'READY' && e.mine && e.expires_at > new Date()).length || undefined,
      content: (
        <>
          <p className="muted" style={{ marginBottom: 10 }}>Exports of more than 1,000 rows are generated here and kept for 7 days.</p>
          {!exportRes.ok ? <p className="note warn">Downloads could not be loaded. Open <Link href="/exports">My exports</Link> later.</p> : exportsList.length === 0 ? <Empty>No downloads yet.</Empty> : (
            <div className="scroll"><table><thead><tr><th>File</th><th>Status</th><th className="num">Rows</th><th>Requested (UTC)</th><th>Expires</th></tr></thead><tbody>{exportsList.map((e) => {
              const open = e.status === 'READY' && e.mine && e.expires_at > new Date();
              return (
                <tr key={e.id}>
                  <td>{open ? <a href={`/api/exports/${e.id}`}>{e.file_name}</a> : e.file_name}{e.size !== null && <div className="muted">{Math.ceil(Number(e.size) / 1024)} KB</div>}</td>
                  <td>{e.status === 'QUEUED' ? <span className="tag pill info">Generating</span> : e.status === 'FAILED' ? <><span className="tag pill bad">Failed</span> {e.error}</> : open ? <span className="tag pill good">Ready</span> : <span className="tag pill off">{e.status === 'READY' && !e.mine ? 'No access' : 'Expired'}</span>}</td>
                  <td className="num">{e.rows ?? '–'}</td>
                  <td className="nowrap">{time(e.created_at)}</td>
                  <td className="nowrap">{day(e.expires_at)}</td>
                </tr>);
            })}</tbody></table></div>
          )}
        </>
      ),
    }] : []),
    {
      id: 'jobs',
      label: 'Background jobs',
      count: jobs.length || undefined,
      content: (
        <>
          {!exportRes.ok ? <p className="note warn">Background export jobs could not be loaded. Open <Link href="/exports">My exports</Link> later.</p> : jobs.length === 0 ? <Empty>No active or failed background jobs for your account.</Empty> : (
            <div className="scroll"><table><thead><tr><th>Job</th><th>Status</th><th>Requested (UTC)</th><th>Details</th></tr></thead><tbody>{jobs.map((j) => (
              <tr key={j.id}>
                <td>Export: {j.file_name}</td>
                <td><span className={`tag pill ${j.status === 'QUEUED' ? 'info' : 'bad'}`}>{j.status === 'QUEUED' ? 'Running' : 'Failed'}</span></td>
                <td className="nowrap">{time(j.created_at)}</td>
                <td>{j.error ?? 'Waiting for worker…'}</td>
              </tr>))}</tbody></table></div>
          )}
          {can(u.role, 'system.view') && <p className="fine" style={{ marginTop: 12 }}>Platform-wide worker queues and retries are under <Link href="/system">System status</Link>.</p>}
        </>
      ),
    },
  ];

  const initial = tabItems.some((t) => t.id === raw.tab) ? raw.tab : tabItems[0]?.id;

  return (
    <>
      <div className="title"><h1>Activity</h1><span className="muted">Notifications, downloads, and background exports.</span></div>
      {exportsList.some((e) => e.status === 'QUEUED') && <Refresh />}
      <Tabs items={tabItems} initial={initial} />
    </>
  );
}
