import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Form } from '@/components/Form';
import { Empty, Section, day } from '@/components/ui';
import { refOf } from '@/lib/comments.ts';
import { can } from '@/lib/permissions.ts';
import { listKnowledge } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

export default async function Knowledge() {
  const u = await requireUser();
  if (!can(u.role, 'internal.read')) notFound();
  const items = await listKnowledge(u);
  const reviewer = can(u.role, 'knowledge.review');
  return (
    <>
      <div className="title"><h1>Knowledge</h1></div>
      <p className="muted" style={{ maxWidth: '75ch' }}>A closed comment starts as a draft. The assistant uses it only after a reviewer marks it reviewed or approved, and only for the same customer.</p>
      <Section title={`${items.length} resolved cases`}>
        {items.length === 0 && <Empty>Closed comments appear here.</Empty>}
        {items.map((k) => (
          <div className="item" key={k.id}>
            <header><h3>{k.problem}</h3><span className={`tag ${k.state === 'APPROVED' ? 'good' : k.state === 'DRAFT' ? 'warn' : k.state === 'RETIRED' ? 'off' : ''}`}>{label(k.state)}</span></header>
            <p className="pre">{k.resolution}</p>
            <p className="muted">{k.code}, <Link href={`/comments/${k.comment_id}`}>{refOf(k.comment_id)}</Link>, {k.discipline}. Reference: {k.governing_ref}. Reused {k.reuse} time{k.reuse === 1 ? '' : 's'}.{k.reviewer && ` Last reviewed by ${k.reviewer}, ${day(k.reviewed_at)}.`}</p>
            {reviewer && k.state !== 'RETIRED' && <div className="row end">
              {k.state === 'DRAFT' && <Form to={`knowledge/${k.id}`} fixed={{ state: 'REVIEWED' }} submit="Mark reviewed" />}
              {k.state === 'REVIEWED' && <Form to={`knowledge/${k.id}`} fixed={{ state: 'APPROVED' }} submit="Approve for reuse" />}
              <Form to={`knowledge/${k.id}`} fixed={{ state: 'RETIRED' }} submit="Retire" tone="plain" /></div>}
          </div>))}
      </Section>
    </>
  );
}
