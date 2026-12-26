import Link from 'next/link';
import { ExcelMapperPanel, type SavedMappingRow } from '@/components/ExcelMapperPanel';
import { Form } from '@/components/Form';
import { RegisterForm } from '@/components/RegisterForm';
import { TraceabilityPanel, type ConflictRow, type DocCategoryRow, type ProjectDocRow } from '@/components/TraceabilityPanel';
import { CommentTable, Empty, Overdue, Section, StatusTag, day, time } from '@/components/ui';
import { DISCIPLINES, PRIORITIES, listComments, refOf } from '@/lib/comments.ts';
import { listProjectConflicts, listProjectDocCategories } from '@/lib/conflicts.ts';
import { listTemplateMappings } from '@/lib/excel/roundtrip.ts';
import { crsCandidates, listCrs } from '@/lib/crs.ts';
import { edmsState } from '@/lib/edms.ts';
import { outcome } from '@/lib/export.ts';
import { onHold } from '@/lib/governance.ts';
import { can } from '@/lib/permissions.ts';
import { SECURITY_CLASSES, projectDetail } from '@/lib/projects.ts';
import { projectReport } from '@/lib/report.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { CLOSURE_RULES, ENDED, label } from '@/lib/workflow.ts';

const TABS = ['overview', 'comments', 'documents', 'templates', 'crs', 'report', 'settings'] as const;
type TabKey = (typeof TABS)[number];

export default async function Project({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const u = await requireUser();
  const id = Number((await params).id);
  const safeId = Number.isInteger(id) && id > 0 && id < 2147483648 ? id : 0;
  const d = await orNotFound(projectDetail(u, safeId));
  const rawTab = (await searchParams).tab;
  const internal = can(u.role, 'internal.read', d.m);
  const availableTabs: { id: TabKey; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'comments', label: 'Comments' },
    { id: 'documents', label: 'Documents and revisions' },
    ...(internal ? [{ id: 'templates' as const, label: 'Excel templates' }] : []),
    { id: 'crs', label: 'Resolution sheets' },
    ...(internal ? [{ id: 'report' as const, label: 'Reports' }] : []),
    ...(internal ? [{ id: 'settings' as const, label: 'Settings' }] : []),
  ];
  const tab: TabKey = availableTabs.some((t) => t.id === rawTab) ? (rawTab as TabKey) : 'overview';

  const hold = u.role !== 'CUSTOMER' && await onHold(u, id);
  const writer = can(u.role, 'document.create', d.m);
  const closed = d.project.status === 'CLOSED';
  const manager = can(u.role, 'reference.manage', d.m);
  const maker = can(u.role, 'crs.generate', d.m);

  const [edms, comments, sheets, candidates, report, docCategories, conflicts, templateMappings] = await Promise.all([
    tab === 'settings' && u.role !== 'CUSTOMER' ? edmsState(u, id) : undefined,
    tab === 'overview' || tab === 'comments' ? listComments(u, { project: String(id) }, tab === 'overview' ? 12 : 200) : [],
    tab === 'crs' || tab === 'overview' || (tab === 'documents' && internal) ? listCrs(u).then((all) => all.filter((s) => s.project_id === id)) : [],
    tab === 'crs' && maker ? crsCandidates(u).then((all) => all.filter((c) => c.project_id === id)) : [],
    tab === 'report' && internal ? projectReport(u, id) : undefined,
    tab === 'documents' && internal ? listProjectDocCategories(u, id) : [],
    tab === 'documents' && internal ? listProjectConflicts(u, id) : [],
    tab === 'templates' && internal ? listTemplateMappings(u, id) : [],
  ]);

  const toIso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);
  const serializedCategories: DocCategoryRow[] = docCategories.map((c) => ({
    id: Number(c.id),
    project_id: Number(c.project_id),
    doc_category: String(c.doc_category),
    precedence_rank: Number(c.precedence_rank),
    updated_at: toIso(c.updated_at) ?? '',
    updated_by_name: c.updated_by_name ? String(c.updated_by_name) : null,
  }));
  const serializedDocs: ProjectDocRow[] = d.documents.map((doc) => ({
    id: Number(doc.id),
    number: String(doc.number),
    title: String(doc.title),
    doc_type: String(doc.doc_type),
    doc_category: doc.doc_category ? String(doc.doc_category) : null,
    precedence_rank: doc.precedence_rank === null || doc.precedence_rank === undefined ? null : Number(doc.precedence_rank),
  }));
  const serializedConflicts: ConflictRow[] = conflicts.map((c) => ({
    id: Number(c.id),
    project_id: Number(c.project_id),
    unit: String(c.unit),
    precedence_status: c.precedence_status,
    status: c.status,
    resolution_note: c.resolution_note ?? null,
    resolved_value: c.resolved_value ?? null,
    target_crs_id: c.target_crs_id === null || c.target_crs_id === undefined ? null : Number(c.target_crs_id),
    target_comment_id: c.target_comment_id === null || c.target_comment_id === undefined ? null : Number(c.target_comment_id),
    target_crs_field: c.target_crs_field ?? null,
    decided_by: c.decided_by === null || c.decided_by === undefined ? null : Number(c.decided_by),
    decided_by_name: c.decided_by_name ?? null,
    decided_at: toIso(c.decided_at),
    created_at: toIso(c.created_at) ?? '',
    updated_at: toIso(c.updated_at) ?? '',
    winning_doc_id: c.winning_doc_id === null || c.winning_doc_id === undefined ? null : Number(c.winning_doc_id),
    winning_doc_number: c.winning_doc_number ?? null,
    superseded_doc_id: c.superseded_doc_id === null || c.superseded_doc_id === undefined ? null : Number(c.superseded_doc_id),
    superseded_doc_number: c.superseded_doc_number ?? null,
    side_a: c.side_a,
    side_b: c.side_b,
  }));
  const editableCrs = sheets
    .filter((s) => s.status !== 'PUBLISHED' && s.status !== 'WITHDRAWN')
    .map((s) => ({
      id: Number(s.id),
      number: String(s.number),
      rev: String(s.rev),
      version: Number(s.version),
      status: String(s.status),
    }));
  const serializedMappings: SavedMappingRow[] = templateMappings.map((m) => ({
    id: Number(m.id),
    project_id: Number(m.project_id),
    name: String(m.name),
    customer_name: String(m.customer_name ?? ''),
    sheet_name: String(m.sheet_name),
    header_row_start: Number(m.header_row_start),
    header_row_end: Number(m.header_row_end),
    data_start_row: Number(m.data_start_row),
    column_map_json: m.column_map_json ?? {},
    revision_sheet_config_json: m.revision_sheet_config_json ?? null,
    template_file_name: String(m.template_file_name),
    template_size: Number(m.template_size),
    updated_at: toIso(m.updated_at) ?? '',
    updated_by_name: m.updated_by_name ? String(m.updated_by_name) : null,
  }));
  const docNumById = new Map(d.documents.map((doc) => [Number(doc.id), String(doc.number)]));
  const templateRevisionOptions = d.revisions.map((r) => ({
    id: Number(r.id),
    name: `${docNumById.get(Number(r.document_id)) ?? 'DOC'} Rev ${r.rev}${r.status === 'SUPERSEDED' ? ' (superseded)' : ''}`,
  }));

  const openCount = comments.filter((c) => !(ENDED as string[]).includes(c.status)).length;
  const overdueCount = comments.filter((c) => c.overdue).length;

  return (
    <>
      <div className="title">
        <h1>{d.project.code}</h1>
        {closed && <span className="tag pill off">Closed</span>}
        <span className="muted">{d.project.name}, {d.project.customer}</span>
        <div className="push">
          {d.documents.some((doc) => d.revisions.filter((r) => r.document_id === doc.id).length >= 2) && <Link className="btn plain" href={`/projects/${id}/compare`}>Compare revisions</Link>}
          {can(u.role, 'comment.import', d.m) && <Link className="btn plain" href="/comments/import">Import comments</Link>}
          {can(u.role, 'comment.create', d.m) && <Link className="btn main" href="/comments/new">New comment</Link>}
        </div>
      </div>

      <nav className="subnav" aria-label="Project workspace">
        {availableTabs.map((t) => (
          <Link key={t.id} href={t.id === 'overview' ? `/projects/${id}` : `/projects/${id}?tab=${t.id}`} aria-current={tab === t.id ? 'page' : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>

      {closed && <p className="note warn">This project is closed. Its records can be read and exported, but not changed.</p>}
      {hold && <p className="note warn">Legal hold: nothing of this project may be removed or destroyed, here or elsewhere.</p>}

      {tab === 'overview' && (
        <>
          <div className="figures">
            <Link href={`/projects/${id}?tab=comments`}><strong>{comments.length}{comments.length === 12 ? '+' : ''}</strong>Comments shown</Link>
            <Link href={`/comments?project=${id}&status=ACTIVE`}><strong>{openCount}</strong>Open (recent)</Link>
            <Link href={`/comments?project=${id}&overdue=1`} className={overdueCount ? 'is-bad' : ''}><strong>{overdueCount}</strong>Overdue (recent)</Link>
            <Link href={`/projects/${id}?tab=documents`}><strong>{d.documents.length}</strong>Documents</Link>
            <Link href={`/projects/${id}?tab=crs`}><strong>{sheets.length}</strong>Resolution sheets</Link>
          </div>
          {d.affected.length > 0 && <Section title="Open comments on superseded revisions">
            <p className="muted">A newer revision exists. Open each one to carry it forward, close it, or mark it superseded.</p>
            <table><tbody>{d.affected.map((c) => <tr key={c.id}><td><Link href={`/comments/${c.id}`}>{refOf(c.id)}</Link><div className="clamp">{c.raw_text}</div></td><td>{c.number} Rev {c.rev}</td><td><StatusTag status={c.status} /></td></tr>)}</tbody></table>
          </Section>}
          <Section title="Recent comments" aside={<Link href={`/comments?project=${id}`}>Filter &amp; bulk assign</Link>}>
            <CommentTable rows={comments} empty="No comments in this project yet." />
          </Section>
        </>
      )}

      {tab === 'comments' && (
        <Section title={`${comments.length}${comments.length === 200 ? ' most recent' : ''} comment${comments.length === 1 ? '' : 's'}`} aside={<Link href={`/comments?project=${id}`}>Open full filter &amp; bulk assign view</Link>}>
          <CommentTable rows={comments} empty="No comments in this project yet." />
        </Section>
      )}

      {tab === 'documents' && (
        <>
          <Section title="Documents and revisions" aside={<span className="fine">References only. The EDMS owns the documents.</span>}>
            {d.documents.length === 0 && <Empty>No documents registered yet.</Empty>}
            {d.documents.map((doc) => {
              const docRevs = d.revisions.filter((r) => r.document_id === doc.id);
              return (
              <div className="item" key={doc.id}>
                <header><h3>{doc.number}</h3><span>{doc.title}</span><span className="tag">{doc.discipline}</span><span className="muted">{doc.doc_type}</span><span className="tag">{label(doc.security_class)}</span>{doc.limited && <span className="tag warn">Limited access</span>}{docRevs.length >= 2 && <Link className="btn plain" href={`/projects/${id}/compare?doc=${doc.id}`} style={{ marginLeft: 'auto', padding: '4px 10px', minHeight: 28, fontSize: '0.82rem' }}>Compare revisions</Link>}</header>
                {docRevs.map((r) => (
                  <div key={r.id} className="rev">
                    <span><strong>Rev {r.rev}</strong> <span className={`tag pill ${r.status === 'CURRENT' ? 'good' : 'off'}`}>{label(r.status)}</span> {r.approval_status === 'APPROVED' ? <span className="tag pill good">Approved</span> : <span className="tag pill">For review</span>} <span className="muted">{day(r.effective_date)} {r.comments} comment{r.comments === 1 ? '' : 's'}</span></span>
                    {internal && r.reference && <span className="muted">AI copy: {r.reference.name} <span className={`tag ${r.reference.status === 'READY' ? 'good' : r.reference.status === 'FAILED' ? 'bad' : 'warn'}`}>{r.reference.status === 'READY' ? (r.approval_status === 'APPROVED' && r.status === 'CURRENT' ? 'In use' : 'Not used until approved and current') : label(r.reference.status)}</span> {r.reference.message}</span>}
                    {manager && r.status === 'CURRENT' && <details><summary>Approval and AI copy</summary>
                      <div className="row end" style={{ padding: '8px 0' }}>
                        <Form to={`revisions/${r.id}/approval`} fixed={{ approvalStatus: r.approval_status === 'APPROVED' ? 'FOR_REVIEW' : 'APPROVED' }} submit={r.approval_status === 'APPROVED' ? 'Set back to for review' : 'Record as approved in the EDMS'} tone="plain" />
                        {r.reference && <Form to={`references/${r.reference.id}/remove`} submit="Remove AI copy" tone="plain" />}
                      </div>
                      <Form to={`revisions/${r.id}/reference`} submit={r.reference ? 'Replace AI copy' : 'Add AI copy'} busy="Uploading" tone="plain"><label>Text PDF or .txt of this revision, so the assistant can quote it once it is approved<input type="file" name="file" required accept=".pdf,.txt" /></label></Form>
                    </details>}
                  </div>))}
                {writer && <details><summary>Register a new revision</summary><Form to={`documents/${doc.id}/revisions`} submit="Register revision"><div className="row"><label>Revision<input name="rev" required /></label><label>Effective date<input type="date" name="effectiveDate" /></label></div><label>What changed<input name="changeSummary" /></label></Form></details>}
                {can(u.role, 'document.limit', d.m) && <details><summary>Security class and access</summary><Form to={`documents/${doc.id}/access`} submit="Save access" tone="plain">
                  <label>Security class<select name="securityClass" defaultValue={doc.security_class}>{SECURITY_CLASSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label>
                  <label className="check"><input type="checkbox" name="limited" defaultChecked={doc.limited} />Only the people ticked below may see this document and its comments</label>
                  <fieldset className="people"><legend className="muted">Project managers and auditors always see it.</legend>{d.members.filter((m) => !['PROJECT_MANAGER', 'AUDITOR'].includes(m.role)).map((m) => <label className="check" key={m.id}><input type="checkbox" name={`user-${m.id}`} defaultChecked={doc.people.includes(m.id)} />{m.name}, {label(m.role).toLowerCase()}</label>)}</fieldset></Form></details>}
              </div>);
            })}
          </Section>
          {internal && (
            <TraceabilityPanel
              key={id}
              projectId={id}
              initialDocuments={serializedDocs}
              initialCategories={serializedCategories}
              initialConflicts={serializedConflicts}
              editableCrs={editableCrs}
              canManage={manager}
              closed={closed}
            />
          )}
          {writer && <div style={{ maxWidth: 720 }}><Section title="Register a document"><Form to={`projects/${id}/documents`} submit="Register document">
            <div className="row"><label>Document number<input name="number" required /></label><label>First revision<input name="rev" required /></label></div><label>Title<input name="title" required /></label>
            <div className="row"><label>Type<input name="docType" required placeholder="Drawing, report, datasheet" /></label><label>Discipline<select name="discipline" required defaultValue=""><option value="" disabled>Choose</option>{DISCIPLINES.map((x) => <option key={x}>{x}</option>)}</select></label></div>
            <div className="row"><label>EDMS reference<input name="edmsUrl" /></label><label>Effective date<input type="date" name="effectiveDate" /></label></div>
            <label>Security class<select name="securityClass" defaultValue="INTERNAL">{SECURITY_CLASSES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label></Form></Section></div>}
        </>
      )}

      {tab === 'templates' && internal && (
        <ExcelMapperPanel
          key={id}
          projectId={id}
          initialMappings={serializedMappings}
          revisions={templateRevisionOptions}
          disciplines={DISCIPLINES}
          canManage={manager}
          canImport={can(u.role, 'comment.import', d.m)}
          closed={closed}
        />
      )}

      {tab === 'crs' && (
        <>
          {maker && <Section title="Generate a sheet">
            {candidates.length ? <div style={{ maxWidth: 620 }}><Form to="crs" submit="Generate new version" busy="Generating"><label>Document revision<select name="revisionId">{candidates.map((c) => <option key={c.id} value={c.id}>{c.number} Rev {c.rev}: {c.n} approved comment{c.n === 1 ? '' : 's'}, {c.waiting} waiting for a sheet</option>)}</select></label></Form></div>
              : <Empty>No revision in this project has an approved comment yet.</Empty>}
          </Section>}
          <Section title="Sheets">
            {sheets.length ? <div className="scroll"><table><thead><tr><th>Document</th><th className="num">Version</th><th>Status</th><th className="num">Comments</th><th>Created</th><th>Published</th></tr></thead><tbody>{sheets.map((s) => (
              <tr key={s.id}><td><Link href={`/crs/${s.id}`}>{s.number} Rev {s.rev}</Link><div className="muted">{s.title}</div></td><td className="num">{s.version}</td><td><span className={`tag pill ${s.status === 'PUBLISHED' ? 'good' : s.status === 'REVIEW' ? 'warn' : s.status === 'WITHDRAWN' ? 'off' : 'info'}`}>{label(s.status)}</span></td><td className="num">{s.items}</td><td>{day(s.created_at)}</td><td>{day(s.published_at) || <span className="dim">–</span>}</td></tr>))}</tbody></table></div>
              : <Empty>{u.role === 'CUSTOMER' ? 'No published sheets for this project yet.' : 'No resolution sheets generated for this project yet.'}</Empty>}
          </Section>
        </>
      )}

      {tab === 'report' && report && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <span className="muted">Generated {time(report.generatedAt)} UTC</span>
            {can(u.role, 'export.full') && <a className="btn main" href={`/api/projects/${id}/report`}>Download Excel</a>}
          </div>
          <div className="figures">{report.figures.map((f) => <div key={f.label} className={f.label === 'Overdue' && f.value ? 'is-bad' : ''}><strong>{f.value ?? '–'}</strong>{f.label}</div>)}</div>
          <div className="halves">
            <Section title="By status">{report.byStatus.length ? <table><thead><tr><th>Status</th><th className="num">Comments</th></tr></thead><tbody>{report.byStatus.map((s) => <tr key={s.status}><td>{label(s.status)}</td><td className="num">{s.n}</td></tr>)}</tbody></table> : <Empty>No comments yet.</Empty>}</Section>
            <Section title="By discipline">{report.byDiscipline.length ? <table><thead><tr><th>Discipline</th><th className="num">Open</th><th className="num">Overdue</th><th className="num">Closed</th></tr></thead><tbody>{report.byDiscipline.map((x) => <tr key={x.discipline}><td>{x.discipline}</td><td className="num">{x.open}</td><td className="num">{x.overdue}</td><td className="num">{x.closed}</td></tr>)}</tbody></table> : <Empty>No comments yet.</Empty>}</Section>
            <Section title="Open work by person">{report.byPerson.length ? <table><thead><tr><th>Responsible</th><th className="num">Open</th><th className="num">Overdue</th></tr></thead><tbody>{report.byPerson.map((p) => <tr key={p.name ?? ''}><td>{p.name ?? 'Unassigned'}</td><td className="num">{p.open}</td><td className="num">{p.overdue}</td></tr>)}</tbody></table> : <Empty>Nothing is open.</Empty>}</Section>
            <Section title="AI suggestions">{report.ai.length ? <table><thead><tr><th>Function</th><th>Outcome</th><th className="num">Count</th></tr></thead><tbody>{report.ai.map((a) => <tr key={`${a.kind}${a.decision}${a.reject_code}`}><td>{label(a.kind)}</td><td>{outcome(a as never)}</td><td className="num">{a.n}</td></tr>)}</tbody></table> : <Empty>No suggestions requested yet.</Empty>}</Section>
          </div>
          <Section title="Documents"><div className="scroll"><table><thead><tr><th>Document</th><th>Current revision</th><th className="num">Open</th><th className="num">Closed</th><th>Latest resolution sheet</th></tr></thead><tbody>{report.documents.map((doc) => (
            <tr key={doc.number}><td>{doc.number}<div className="muted">{doc.title}</div></td><td>{doc.rev}</td><td className="num">{doc.open}</td><td className="num">{doc.closed}</td><td>{doc.crs ? `Version ${doc.crs.version}, revision ${doc.crs.rev}, ${label(doc.crs.status).toLowerCase()}` : 'None'}</td></tr>))}</tbody></table></div></Section>
          {(() => {
            const open = report.comments.filter((c) => !(ENDED as string[]).includes(c.status));
            return <Section title={`${open.length} open comment${open.length === 1 ? '' : 's'}`}>{open.length ? <div className="scroll"><table><thead><tr><th>Comment</th><th>Document</th><th>Status</th><th>Responsible</th><th>Due</th></tr></thead><tbody>{open.map((c) => (
              <tr key={c.id}><td className="wide"><Link href={`/comments/${c.id}`}>{refOf(c.id)}</Link><div className="clamp">{c.raw_text}</div></td><td>{c.number} Rev {c.rev}</td><td><StatusTag status={c.status} /></td><td>{c.responsible ?? <span className="dim">Unassigned</span>}</td><td className="nowrap">{day(c.due_date) || '–'} {c.overdue && <Overdue />}</td></tr>))}</tbody></table></div> : <Empty>Every comment in this project is finished.</Empty>}</Section>;
          })()}
        </>
      )}

      {tab === 'settings' && internal && (
        <div className="halves">
          {(manager || edms) && <Section title="Synchronize with the EDMS">
            {edms && <><p>{edms.last_ok_at ? <>Read from the EDMS {time(edms.last_ok_at)}: {edms.seen} document{edms.seen === 1 ? '' : 's'}.</> : 'Connected to the EDMS, not read yet.'}</p>
              {edms.attempts > 0 && <p className="note warn">The last {edms.attempts === 1 ? 'try' : `${edms.attempts} tries`} failed: {edms.last_error}. Work goes on with what was read before.</p>}
              {edms.refused.length > 0 && <details className="step"><summary>{edms.refused.length} document{edms.refused.length === 1 ? ' was' : 's were'} not taken over</summary><ul className="plain">{edms.refused.map((r, n) => <li key={n}><strong>{r.number || '(no number)'}</strong> {r.rev && `Rev ${r.rev}`}: {r.why}</li>)}</ul></details>}
              {manager && !closed && <Form to={`projects/${id}/edms`} submit="Read it now" tone="plain" />}
              {edms.next_at <= new Date() && <p className="fine">It is read again within a minute.</p>}</>}
            {manager && <><p className="muted">{edms ? 'Or upload' : 'Upload'} the document register. You see every change before it is applied. Open comments stay on their revision.</p><RegisterForm project={id} /></>}
          </Section>}
          {can(u.role, 'project.manage', d.m) && <Section title="Manage project">
            {!closed && <details className="step"><summary>Edit name and description</summary><Form to={`projects/${id}`} fixed={{ action: 'EDIT' }} submit="Save changes"><label>Name<input name="name" required defaultValue={d.project.name} /></label><label>Description<textarea name="description" rows={2} defaultValue={d.project.description} /></label></Form></details>}
            {closed ? <details className="step"><summary>Reopen this project</summary><Form to={`projects/${id}`} fixed={{ action: 'REOPEN' }} submit="Reopen project"><label>Reason<input name="reason" required minLength={5} /></label></Form></details>
              : <details className="step"><summary>Close this project</summary><p className="muted">Every comment must be finished first. Records stay readable, and the project can be reopened.</p><Form to={`projects/${id}`} fixed={{ action: 'CLOSE' }} submit="Close project" tone="danger"><label>Reason<input name="reason" required minLength={5} /></label></Form></details>}
          </Section>}
          <Section title="Closure conditions"><p className="muted">{d.project.closure_rules ? 'Set for this project.' : `Set for ${d.project.customer}.`} An administrator can change them.</p>
            <ul className="plain">{Object.entries(CLOSURE_RULES).map(([k, text]) => <li key={k}>{text}: <strong>{(d.project.closure_rules ?? d.project.customer_rules)[k] ? 'yes' : 'not required here'}</strong></li>)}</ul></Section>
          <Section title="Severity and priority"><p className="muted">How the assistant suggests them. {d.project.criteria ? 'Set for this project.' : 'The general rules.'} An engineer or reviewer always decides.</p>
            <ul className="plain"><li>Critical when it mentions: <strong>{d.criteria.critical.join(', ') || 'nothing'}</strong>. Then its priority is at least {label(d.criteria.atLeast.critical).toLowerCase()}</li><li>Major when it mentions: <strong>{d.criteria.major.join(', ') || 'nothing'}</strong>. Then its priority is at least {label(d.criteria.atLeast.major).toLowerCase()}</li>
              <li>Urgent within {d.criteria.days.urgent} days of the due date, high within {d.criteria.days.high}, medium within {d.criteria.days.medium}</li></ul>
            {can(u.role, 'project.manage', d.m) && !closed && <details className="step"><summary>Change these rules</summary><Form to={`projects/${id}/criteria`} submit="Save rules" tone="plain">
              <label className="check"><input type="checkbox" name="general" defaultChecked={!d.project.criteria} />Use the general rules</label>
              <div className="own">
                <label>Critical words, one per line. End with * for any ending<textarea name="critical" rows={5} defaultValue={d.criteria.critical.join('\n')} /></label>
                <label>Major words<textarea name="major" rows={5} defaultValue={d.criteria.major.join('\n')} /></label>
                <div className="row">{([['atLeastCritical', 'Priority of critical comments, at least', d.criteria.atLeast.critical], ['atLeastMajor', 'Priority of major comments, at least', d.criteria.atLeast.major]] as const).map(([name, text, value]) => <label key={name}>{text}<select name={name} defaultValue={value}>{PRIORITIES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></label>)}</div>
                <div className="row">{([['urgent', 'Urgent within days'], ['high', 'High within days'], ['medium', 'Medium within days']] as const).map(([name, text]) => <label key={name}>{text}<input type="number" name={name} min={0} max={365} defaultValue={d.criteria.days[name]} /></label>)}</div>
              </div>
              <label>Reason<input name="reason" required minLength={5} /></label></Form></details>}
          </Section>
          {d.members.length > 0 && <Section title="Members"><table><tbody>{d.members.map((m) => <tr key={m.name}><td>{m.name}</td><td>{label(m.role)}</td><td className="muted">{[m.can_approve && 'may approve', m.can_close && 'may close'].filter(Boolean).join(', ')}</td></tr>)}</tbody></table></Section>}
        </div>
      )}
    </>
  );
}
