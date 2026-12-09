import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Form } from '@/components/Form';
import { Empty, Section, day } from '@/components/ui';
import { refOf } from '@/lib/comments.ts';
import { can } from '@/lib/permissions.ts';
import { knowledgeCounts, listKnowledge } from '@/lib/projects.ts';
import { requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

const STATES = ['DRAFT', 'REVIEWED', 'APPROVED', 'RETIRED'] as const;

export default async function Knowledge({ searchParams }: { searchParams: Promise<{ state?: string }> }) {
  const u = await requireUser();
  if (!can(u.role, 'internal.read')) notFound();
  const raw = await searchParams;
  const filter = STATES.includes(raw.state as (typeof STATES)[number]) ? raw.state! : '';
  const [shown, countRows] = await Promise.all([listKnowledge(u, filter || undefined), knowledgeCounts(u)]);
  const counts = new Map<string, number>();
  let total = 0;
  for (const r of countRows) { counts.set(r.state, r.n); total += r.n; }
  const reviewer = can(u.role, 'knowledge.review');
  return (
    <>
      <div className="title"><h1>Library</h1><span className="muted">Reusable engineering resolutions</span></div>
      <p className="muted k-body">A closed comment starts as a draft. The assistant uses it only after a reviewer marks it reviewed or approved, and only for the same customer.</p>
      <div className="chips" role="navigation" aria-label="Knowledge state">
        <Link className={`chip ${!filter ? 'active' : ''}`} href="/knowledge">All <span className="tab-count">{total}</span></Link>
        {STATES.map((s) => (
          <Link key={s} className={`chip ${filter === s ? 'active' : ''}`} href={`/knowledge?state=${s}`}>
            {label(s)} <span className="tab-count">{counts.get(s) ?? 0}</span>
          </Link>
        ))}
      </div>
      <Section title={`${shown.length}${shown.length === 200 ? ' most recent' : ''} resolved case${shown.length === 1 ? '' : 's'}`}>
        {shown.length === 0 && <Empty>{total === 0 ? 'Closed comments appear here.' : 'No cases in this state.'}</Empty>}
        {shown.map((k) => (
          <div className="item" key={k.id}>
            <header>
              <p className="k-title">{k.problem}</p>
              {!filter && <span className={`tag pill ${k.state === 'APPROVED' ? 'good' : k.state === 'DRAFT' ? 'warn' : k.state === 'RETIRED' ? 'off' : 'info'}`}>{label(k.state)}</span>}
            </header>
            <p className="pre k-body">{k.resolution}</p>
            <div className="cmt-meta" style={{ marginTop: 6, marginBottom: 6 }}>
              <span>{k.code}</span>
              <Link className="cmt-id" href={`/comments/${k.comment_id}`}>{refOf(k.comment_id)}</Link>
              <span>{k.discipline}</span>
              <span>Ref: {k.governing_ref}</span>
              <span>Reused <span className="num">{k.reuse}</span>×</span>
              {k.reviewer && <span>Reviewed by {k.reviewer}, {day(k.reviewed_at)}</span>}
            </div>
            {reviewer && k.state !== 'RETIRED' && <div className="row end">
              {k.state === 'DRAFT' && <Form to={`knowledge/${k.id}`} fixed={{ state: 'REVIEWED' }} submit="Mark reviewed" />}
              {k.state === 'REVIEWED' && <Form to={`knowledge/${k.id}`} fixed={{ state: 'APPROVED' }} submit="Approve for reuse" />}
              <Form to={`knowledge/${k.id}`} fixed={{ state: 'RETIRED' }} submit="Retire" tone="plain" /></div>}
          </div>))}
      </Section>
    </>
  );
}
