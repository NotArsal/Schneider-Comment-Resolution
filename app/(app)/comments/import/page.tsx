import { notFound } from 'next/navigation';
import { ImportForm } from '@/components/ImportForm';
import { DISCIPLINES } from '@/lib/comments.ts';
import { can } from '@/lib/permissions.ts';
import { commentableRevisions, listProjects } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';

export default async function Import() {
  const u = await requireUser();
  if (!can(u.role, 'comment.import')) notFound();
  const [projects, revisions] = await Promise.all([listProjects(u), commentableRevisions(u)]);
  return <><div className="title"><h1>Import comments</h1></div><ImportForm
    projects={projects.filter((p) => p.status === 'ACTIVE').map((p) => ({ id: p.id, code: p.code, name: p.name }))}
    revisions={revisions.map((r) => ({ id: r.id, projectId: r.project_id, name: `${r.number} Rev ${r.rev}${r.status === 'SUPERSEDED' ? ' (superseded)' : ''}` }))}
    disciplines={DISCIPLINES} /></>;
}
