import Link from 'next/link';
import { Form } from '@/components/Form';
import { PrintButton } from '@/components/PrintButton';
import { DISPOSITION } from '@/components/disposition';
import { Section, day } from '@/components/ui';
import { getCrs, standing } from '@/lib/crs.ts';
import { can } from '@/lib/permissions.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

type Item = Record<string, any>;

export default async function CrsPage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id);
  const { crs, m } = await orNotFound(getCrs(u, Number.isInteger(id) && id > 0 && id < 2147483648 ? id : 0));
  const h = crs.snapshot.header;
  const internal = u.role !== 'CUSTOMER';
  const step = (action: string, submit: string, tone?: 'plain' | 'danger') => <Form to={`crs/${crs.id}`} fixed={{ action }} submit={submit} tone={tone} />;
  return (
    <>
      <div className="title"><h1>{h.document} Rev {h.revision}</h1><span className={`tag ${crs.status === 'PUBLISHED' ? 'good' : crs.status === 'WITHDRAWN' ? 'off' : ''}`}>{label(crs.status)}</span><span className="muted">Resolution sheet version {crs.version}</span>
        <div className="push">
          {crs.status === 'DRAFT' && can(u.role, 'crs.generate', m) && step('SUBMIT', 'Send for review')}
          {crs.status === 'REVIEW' && can(u.role, 'crs.approve', m) && <>{step('RETURN', 'Return to draft', 'plain')}{step('APPROVE', 'Approve sheet')}</>}
          {crs.status === 'APPROVED' && can(u.role, 'crs.approve', m) && step('PUBLISH', 'Publish sheet')}
          {['DRAFT', 'REVIEW', 'APPROVED'].includes(crs.status) && can(u.role, crs.status === 'APPROVED' ? 'crs.approve' : 'crs.generate', m) && step('WITHDRAW', 'Withdraw this version', 'danger')}
          <PrintButton />
          {internal && <a className="btn plain" href={`/api/crs/${crs.id}/export`}>Download Excel</a>}
        </div>
      </div>
      <div className="print-head"><strong>Comment Resolution Sheet</strong><span>{h.document} Rev {h.revision}</span><span>Version {crs.version}, {label(crs.status).toLowerCase()}</span></div>
      <Section title="Sheet">
        <dl className="facts"><dt>Customer</dt><dd>{h.customer}</dd><dt>Project</dt><dd>{h.project}, {h.project_name}</dd><dt>Document</dt><dd>{h.document}, {h.document_title}</dd><dt>Generated</dt><dd>{h.generated_by}, {day(h.generated_at)}</dd>
          {crs.approver && <><dt>Approved</dt><dd>{crs.approver}, {day(crs.approved_at)}</dd></>}{crs.publisher && <><dt>Published</dt><dd>{crs.publisher}, {day(crs.published_at)}. This version is locked.</dd></>}</dl>
      </Section>
      {crs.snapshot.items.map((c: Item) => (
        <Section key={c.ref} title={c.ref} aside={<Link href={`/comments/${c.id}`}>Open comment</Link>}>
          <p className="quote">{c.raw_text}</p>
          <dl className="facts">
            <dt>Classification</dt><dd>{c.category}, {c.severity && label(c.severity)}</dd>
            {c.disposition && <><dt>Disposition</dt><dd>{DISPOSITION[c.disposition as keyof typeof DISPOSITION]}</dd></>}
            <dt>Response</dt><dd className="pre">{c.response}</dd>
            {c.clarifications?.length > 0 && <><dt>Clarifications</dt><dd>{c.clarifications.map((x: Item, i: number) => <div key={i}>{x.question} {x.answer}{standing({ earlier: x.earlier })}</div>)}</dd></>}
            {internal && c.decisions?.length > 0 && <><dt>Decisions</dt><dd>{c.decisions.map((x: Item, i: number) => <div key={i}>{x.decision}{standing(x)}</div>)}</dd></>}
            {internal && c.actions?.length > 0 && <><dt>Actions</dt><dd>{c.actions.map((x: Item, i: number) => <div key={i}>{x.action}{standing(x)}</div>)}</dd></>}
            {internal && c.evidence?.length > 0 && <><dt>Evidence</dt><dd>{c.evidence.map((x: Item, i: number) => <div key={i}>{x.file}, version {x.version}</div>)}</dd></>}
            {c.reopened_at && <><dt>Reopened</dt><dd>{day(c.reopened_at)}. The response above was written after that.</dd></>}
            <dt>Approval</dt><dd>{c.approval ? `${c.approval.by}, ${day(c.approval.at)}` : 'None'}</dd>
            <dt>Closure</dt><dd>{c.closure ? `${c.closure.reason} (${c.closure.governing_ref})` : 'Open when this version was generated'}</dd>
          </dl>
        </Section>))}
    </>
  );
}
