import { notFound } from 'next/navigation';
import { Form } from '@/components/Form';
import { DISCIPLINES } from '@/lib/comments.ts';
import { can } from '@/lib/permissions.ts';
import { commentableRevisions } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';

export default async function NewComment() {
  const u = await requireUser();
  if (!can(u.role, 'comment.create')) notFound();
  const revisions = await commentableRevisions(u);
  const groups = Map.groupBy(revisions, (r) => `${r.code}: ${r.number}, ${r.title}`);
  return (
    <>
      <div className="title"><h1>New comment</h1></div>
      <div className="panel" style={{ maxWidth: 760 }}>
        <Form to="comments" submit="Create comment" busy="Creating">
          <label>Document revision<select name="revisionId" required defaultValue=""><option value="" disabled>Choose the exact revision you reviewed</option>
            {[...groups].map(([g, rs]) => <optgroup key={g} label={g}>{rs.map((r) => <option key={r.id} value={r.id}>{r.number} Rev {r.rev}{r.status === 'SUPERSEDED' ? ' (superseded)' : ''}</option>)}</optgroup>)}</select></label>
          <label>Comment<textarea name="text" rows={5} required minLength={10} /></label>
          <label>What would resolve it (optional, but it saves a round of questions)<textarea name="proposedResolution" rows={2} /></label>
          <div className="row">
            <label>Discipline<select name="discipline" required defaultValue=""><option value="" disabled>Choose</option>{DISCIPLINES.map((d) => <option key={d}>{d}</option>)}</select></label>
            <label>Location in the document<input name="location" placeholder="Sheet, section or grid" /></label>
            <label>Due date<input type="date" name="dueDate" /></label>
          </div>
          <div className="row">
            <label>Package or system<input name="packageSystem" /></label>
            <label>Comment type<input name="commentType" placeholder="Query, correction, requirement" /></label>
            <label>External ID<input name="externalId" /></label>
          </div>
        </Form>
      </div>
    </>
  );
}
