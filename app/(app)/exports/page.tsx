import { notFound } from 'next/navigation';
import { Refresh } from '@/components/Refresh';
import { Empty, Section, day, time } from '@/components/ui';
import { listExports } from '@/lib/exports.ts';
import { can } from '@/lib/permissions.ts';
import { requireUser } from '@/lib/session.ts';

export default async function Exports() {
  const u = await requireUser();
  if (!can(u.role, 'export.full') && !can(u.role, 'export.limited') && !can(u.role, 'audit.read')) notFound();
  const list = await listExports(u);
  return (
    <>
      <div className="title"><h1>My exports</h1><span className="muted">Large files are made in the background and kept for a week.</span></div>
      {list.some((e) => e.status === 'QUEUED') && <Refresh />}
      <Section title="Files">
        {list.length === 0 ? <Empty>Exports of more than 1,000 rows appear here.</Empty> : <div className="scroll"><table><thead><tr><th>File</th><th>Status</th><th>Rows</th><th>Asked for (UTC)</th><th>Kept until</th></tr></thead><tbody>{list.map((e) => {
          const open = e.status === 'READY' && e.mine && e.expires_at > new Date();
          return (
            <tr key={e.id}><td>{open ? <a href={`/api/exports/${e.id}`}>{e.file_name}</a> : e.file_name}{e.size !== null && <div className="muted">{Math.ceil(Number(e.size) / 1024)} KB</div>}</td>
              <td>{e.status === 'QUEUED' ? <span className="tag warn">Being made</span> : e.status === 'FAILED' ? <><span className="tag bad"><span aria-hidden="true">!</span> Failed</span> {e.error}</> : open ? <span className="tag good">Ready</span> : <span className="tag off">{e.status === 'READY' && !e.mine ? 'No longer accessible' : 'Expired'}</span>}</td>
              <td className="num">{e.rows}</td><td className="nowrap">{time(e.created_at)}</td><td className="nowrap">{day(e.expires_at)}</td></tr>);
        })}</tbody></table></div>}
      </Section>
    </>
  );
}
