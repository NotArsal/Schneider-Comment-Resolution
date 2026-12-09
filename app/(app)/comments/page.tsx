import Link from 'next/link';
import { BulkAssign } from '@/components/BulkAssign';
import { CommentTable, Section } from '@/components/ui';
import { DISCIPLINES, listComments, type Filters } from '@/lib/comments.ts';
import { can } from '@/lib/permissions.ts';
import { listProjects, projectDetail } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';
import { EXCEPTIONAL, PRIMARY, label } from '@/lib/workflow.ts';

export default async function Comments({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const u = await requireUser();
  const raw = await searchParams;
  const f: Filters = Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'));
  const [rows, projects] = await Promise.all([listComments(u, f), listProjects(u)]);
  // Owners differ per project, so assigning several at once needs one project to be chosen.
  const project = projects.find((p) => String(p.id) === f.project && p.status === 'ACTIVE');
  const people = project && can(u.role, 'comment.assign') ? (await projectDetail(u, project.id)).members.filter((m) => m.role === 'ENGINEER' || m.role === 'REVIEWER').map((m) => ({ id: m.id as number, name: m.name as string })) : [];
  const { sort: _sort, ...exportFilters } = f;
  const query = new URLSearchParams(f as Record<string, string>).toString();
  const exportQuery = new URLSearchParams(exportFilters as Record<string, string>).toString();
  const baseProject = f.project ? `project=${encodeURIComponent(f.project)}` : '';
  const linkWith = (extra: Record<string, string>) => {
    const p = new URLSearchParams(extra);
    if (f.project) p.set('project', f.project);
    const s = p.toString();
    return s ? `/comments?${s}` : '/comments';
  };
  const chips: { label: string; href: string; active: boolean }[] = [
    { label: 'All', href: baseProject ? `/comments?${baseProject}` : '/comments', active: !f.status && !f.assignee && !f.overdue && !f.discipline && !f.q },
    { label: 'Open', href: linkWith({ status: 'ACTIVE' }), active: f.status === 'ACTIVE' && !f.assignee && !f.overdue },
    ...(u.role !== 'CUSTOMER' ? [{ label: 'Assigned to me', href: linkWith({ assignee: 'me', status: 'ACTIVE' }), active: f.assignee === 'me' && f.status === 'ACTIVE' }] : []),
    { label: 'Needs approval', href: linkWith({ status: 'APPROVAL_PENDING' }), active: f.status === 'APPROVAL_PENDING' && !f.assignee && !f.overdue },
    { label: 'Overdue', href: linkWith({ overdue: '1' }), active: !!f.overdue && !f.status && !f.assignee },
    { label: 'Unassigned', href: linkWith({ assignee: 'none', status: 'ACTIVE' }), active: f.assignee === 'none' && f.status === 'ACTIVE' },
  ];
  const moreOpen = !!(f.discipline || f.meaning || (f.status && !['ACTIVE', 'APPROVAL_PENDING'].includes(f.status)) || (f.assignee && !['me', 'none'].includes(f.assignee)));
  return (
    <>
      <div className="title"><h1>Comments</h1>
        <div className="push">
          {(can(u.role, 'export.full') || can(u.role, 'export.limited')) && <a className="btn plain" href={exportQuery ? `/api/export/comments?${exportQuery}` : '/api/export/comments'}>{can(u.role, 'export.full') ? 'Export CSV' : 'Export my comments'}</a>}
          {can(u.role, 'comment.import') && <Link className="btn plain" href="/comments/import">Import</Link>}
          {can(u.role, 'comment.create') && <Link className="btn main" href="/comments/new">New comment</Link>}
        </div>
      </div>
      <div className="chips" role="navigation" aria-label="Quick views">
        {chips.map((c) => <Link key={c.label} className={`chip ${c.active ? 'active' : ''}`} href={c.href}>{c.label}</Link>)}
      </div>
      <form className="panel form" key={query}>
        <div className="row">
          <label style={{ flexBasis: 300 }}>Search<input name="q" defaultValue={f.q} placeholder="Words, CMT-00012, external ID or document number" /></label>
          <label>Project<select name="project" defaultValue={f.project ?? ''}><option value="">All</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code}</option>)}</select></label>
          <label>Sort<select name="sort" defaultValue={f.sort ?? ''}><option value="">Newest</option><option value="overdue">Overdue first</option><option value="due">Due soon</option></select></label>
          <button className="btn main">Search</button>
          {query && <Link className="btn plain" href="/comments">Clear</Link>}
        </div>
        <details open={moreOpen}>
          <summary>More filters</summary>
          <div className="row" style={{ marginTop: 8 }}>
            <label>Status<select name="status" defaultValue={f.status ?? ''}><option value="">All</option><option value="ACTIVE">Open</option>{[...PRIMARY, ...EXCEPTIONAL].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></label>
            <label>Discipline<select name="discipline" defaultValue={f.discipline ?? ''}><option value="">All</option>{DISCIPLINES.map((d) => <option key={d}>{d}</option>)}</select></label>
            <label>Responsible<select name="assignee" defaultValue={f.assignee ?? ''}><option value="">Anyone</option><option value="me">Me</option><option value="none">Unassigned</option></select></label>
          </div>
          <div className="row end" style={{ marginTop: 8 }}>
            <label className="check" style={{ flex: '0 0 auto' }}><input type="checkbox" name="overdue" value="1" defaultChecked={!!f.overdue} />Overdue only</label>
            <label className="check" style={{ flex: '0 0 auto' }}><input type="checkbox" name="meaning" value="1" defaultChecked={!!f.meaning} />Search by meaning</label>
          </div>
        </details>
      </form>
      <Section title={`${rows.length}${rows.length === 200 ? ' most recent' : ''} comment${rows.length === 1 ? '' : 's'}`}>{people.length > 0 && rows.length > 0 && <BulkAssign people={people} />}{can(u.role, 'comment.assign') && !project && rows.length > 0 && <p className="fine">Choose a project to assign several comments at once.</p>}<CommentTable rows={rows} empty={`No comments match. Clear a filter${f.q && !f.meaning ? ', try other words or tick "Search by meaning"' : ' or try other words'}.`} pick={people.length > 0} /></Section>
    </>
  );
}
