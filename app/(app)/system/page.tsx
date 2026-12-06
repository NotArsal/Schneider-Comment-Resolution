import { Form } from '@/components/Form';
import { Empty, Section, time } from '@/components/ui';
import { deadJobs } from '@/lib/jobs.ts';
import { PROVIDER_NAMES } from '@/lib/llm.ts';
import { BACKUP_LATE, PROOF_LATE } from '@/lib/monitor.ts';
import { ADMIN_BUNDLES, can } from '@/lib/permissions.ts';
import { adminPermissions, systemStatus } from '@/lib/projects.ts';
import { scimEnabled } from '@/lib/scim.ts';
import { orNotFound, requireUser } from '@/lib/session.ts';
import { label } from '@/lib/workflow.ts';

const BUNDLES: [keyof typeof ADMIN_BUNDLES, string][] = [['read', 'Read and export records'], ['create', 'Create comments and register documents'], ['edit', 'Assign comments, and edit, close or reopen projects']];

const share = (n: number, of: number) => `${of ? +((n / of) * 100).toFixed(1) : 0}%`;

export default async function System() {
  const u = await requireUser();
  const s = await orNotFound(systemStatus(u));
  const [dead, admin] = await Promise.all([deadJobs(u), adminPermissions(u)]);
  const c = s.counts, e = s.evaluation;
  const p = s.llm.provider;
  const rows: [string, string, boolean?][] = [
    ['Database', `${String(c.db).split(' ').slice(0, 2).join(' ')}, answered in ${s.dbMs} ms`], ['People and sessions', `${c.users} active people, ${c.sessions} open sessions`],
    ['Records', `${c.comments} comments, ${c.audit_rows} audit events`], ['Server', `up ${s.uptimeHours} hours, ${s.memoryMb} MB of memory, ${s.cpu === null ? 'processor use not measured yet' : `${s.cpu}% of the processors`}`],
    ['Database connections', `${s.shared.connections} of ${s.shared.max_connections} in use; this server holds ${s.pool.open} of ${s.pool.max}, ${s.pool.idle} idle${s.pool.waiting ? `, ${s.pool.waiting} requests waiting` : ''}`, s.pool.waiting > 0 || s.shared.connections > 0.8 * s.shared.max_connections],
    ['Availability, last 30 days', s.availability ? `${s.availability.percent}% (target 99.9%), measured since ${time(s.availability.since)} UTC` : 'Not measured yet', (s.availability?.percent ?? 100) < 99.9],
    ['Files taken in, last 30 days', `${s.ingestion.percent === null ? 'None yet' : `${s.ingestion.percent}% of valid files (target 99%): ${s.ingestion.read} read, ${s.ingestion.failed} failed`}${s.ingestion.rejected ? `, and ${s.ingestion.rejected} refused as not valid` : ''}`, (s.ingestion.percent ?? 100) < 99],
    ['Last automatic backup', s.shared.backup_hours === null ? 'None yet' : s.shared.backup_hours === 0 ? 'Less than an hour ago' : `${s.shared.backup_hours} hours ago`, (s.shared.backup_hours ?? BACKUP_LATE) >= BACKUP_LATE],
    ['Last backup restored as a test', s.shared.backup_proof_hours == null ? 'None yet' : !s.shared.backup_proven ? `None yet, awaited for ${s.shared.backup_proof_hours} hours` : s.shared.backup_proof_hours === 0 ? 'Less than an hour ago' : `${s.shared.backup_proof_hours} hours ago (once a day)`, (s.shared.backup_proof_hours ?? PROOF_LATE) >= PROOF_LATE],
    ['Audit archive', s.shared.audit_archives_bad ? `${s.shared.audit_archives_bad} damaged` : s.shared.audit_unarchived_hours ? `Oldest entry not archived: ${s.shared.audit_unarchived_hours} hours` : 'Up to date', !!s.shared.audit_archives_bad || (s.shared.audit_unarchived_hours ?? 0) >= 48],
    ['EDMS', s.edms + (process.env.EDMS_URL && s.shared.edms_failing ? ` ${s.shared.edms_failing} projects are not synchronized` : ''), !!process.env.EDMS_URL && !!s.shared.edms_failing],
    ['Account provisioning', scimEnabled() ? 'On (SCIM)' : 'Off: accounts are made by administrators'],
    ['API', s.api.total ? `${s.api.total} calls since start, p95 ${s.api.p95} ms (target 2000), ${s.api.errors} server errors (${share(s.api.errors, s.api.total)}), ${s.api.refused} refused` : 'No calls since start', s.api.errors > 0],
    ['Background jobs', `${c.jobs_waiting} waiting${c.jobs_waiting ? `, oldest ${c.oldest_job_seconds} s` : ''}, ${c.jobs_dead} failed`, c.jobs_dead > 0],
    ['Evidence waiting for the file store', s.shared.uploads_waiting ? `${s.shared.uploads_waiting}` : 'None', s.shared.uploads_waiting > 0],
    ['Reference documents', c.reference_files_failed ? `${c.reference_files_failed} could not be read` : 'No failures', c.reference_files_failed > 0],
    ['Search by meaning', s.embeddings ? 'Local model loaded' : 'Model not available, using keywords', !s.embeddings],
    ['Classifier', s.classifier ? `Version ${s.classifier}` : 'Word counts (fallback)', !s.classifier],
    ['Language model', p ? `${PROVIDER_NAMES[p.name]}, ${p.model}` : 'None, offline assistant only'],
    ...(p || s.llm.calls ? [['Language model calls, last 30 days', `${s.llm.calls}, ${s.llm.failures} failed (${share(s.llm.failures, s.llm.calls)})${s.llm.averageMs === null ? '' : `, ${s.llm.averageMs} ms on average, p95 ${s.llm.p95Ms} ms`}${s.llm.paused ? '. Paused for a minute after repeated failures' : ''}${s.llm.lastError ? `. Last problem: ${s.llm.lastError}` : ''}`, s.llm.paused] as [string, string, boolean]] : []),
  ];
  return (
    <>
      <div className="title"><h1>System status</h1></div>
      <Section title="Alerts">
        {s.alerts.length === 0 ? <Empty>None in the last 7 days.</Empty> : <div className="scroll"><table><thead><tr><th>Alert</th><th>Where</th><th>Since (UTC)</th><th>Ended (UTC)</th></tr></thead><tbody>{s.alerts.map((a) => (
          <tr key={a.id}><td>{a.closed_at ? <span className="tag off">Over</span> : <span className="tag bad"><span aria-hidden="true">!</span> Open</span>} {a.message}</td><td>{a.source === 'shared' ? 'Platform' : a.source}</td><td className="nowrap">{time(a.opened_at)}</td><td className="nowrap">{a.closed_at && time(a.closed_at)}</td></tr>))}</tbody></table></div>}
      </Section>
      <Section title="Now"><dl className="facts">{rows.map(([k, v, bad]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v} {bad && <span className="tag bad"><span aria-hidden="true">!</span> Check</span>}</dd></div>)}</dl></Section>
      <Section title="Failed background jobs">
        {dead.length === 0 ? <Empty>None.</Empty> : <div className="scroll"><table><thead><tr><th>Job</th><th>Record</th><th>Tries</th><th>Problem</th><th>Since (UTC)</th><th /></tr></thead><tbody>{dead.map((j) => (
          <tr key={j.id}><td>{label(j.kind)}</td><td className="num">{j.target_id}</td><td className="num">{j.attempts}</td><td>{j.last_error}</td><td className="nowrap">{time(j.created_at)}</td><td><Form to="jobs/retry" fixed={{ id: j.id }} submit="Try again" tone="plain" /></td></tr>))}</tbody></table></div>}
      </Section>
      <Section title="What administrators may do with engineering records" aside={<span className="fine">Never approving, closing, reopening or deleting</span>}>
        {can(u.role, 'admin.permissions') ? <Form to="admin/permissions" submit="Save permissions" tone="plain">{BUNDLES.map(([k, text]) => <label className="check" key={k}><input type="checkbox" name={k} defaultChecked={admin[k]} />{text}</label>)}<p className="fine">Applies at once to every administrator, inside the projects they belong to.</p></Form>
          : <><ul className="plain">{BUNDLES.map(([k, text]) => <li key={k}>{text}: <strong>{admin[k] ? 'yes' : 'no'}</strong></li>)}</ul><p className="fine">Set by the platform administrator.</p></>}
      </Section>
      <Section title="AI quality, last measurement">
        {!e ? <Empty>Run npm run ai:evaluate to measure it.</Empty> : <>
          <p className="note warn">Measured on a {String(e.set).toLowerCase()} test set. It shows the pipeline works. Only an approved set from real projects can show that the targets are met.</p>
          <table><thead><tr><th>Measure</th><th>Result</th><th>Target (17.6)</th></tr></thead><tbody>
            <tr><td>Right case among the first five</td><td className="num">{e.retrieval.top5AllDisciplines}%</td><td className="num">85%</td></tr>
            <tr><td>Right case first</td><td className="num">{e.retrieval.top1AllDisciplines}%</td><td /></tr>
            <tr><td>Classification, all test comments</td><td className="num">{e.classification.accuracy}%</td><td className="num">90%</td></tr>
            {e.classification.agreed && <tr><td>Classification, where two annotators agree ({e.classification.agreed.items} of {e.classification.items})</td><td className="num">{e.classification.agreed.accuracy}%</td><td className="num">90%</td></tr>}
            <tr><td>Classification, suggestions shown as high confidence ({e.classification.highConfidence.count})</td><td className="num">{e.classification.highConfidence.accuracy}%</td><td className="num">90%</td></tr>
          </tbody></table><p className="fine">{time(e.at)} UTC, {e.embeddingModel}</p></>}
        {s.drafts && <><h3>Grounding of drafts</h3><table><tbody>
          <tr><td>Cited the right case</td><td className="num">{s.drafts.citedRightCase} of {s.drafts.positives}</td></tr>
          <tr><td>Cited a source it was not given</td><td className="num">{s.drafts.badCitation}</td></tr>
          <tr><td>Stated a value found in no source</td><td className="num">{s.drafts.inventedValue}</td></tr>
          <tr><td>Held back when no source fitted</td><td className="num">{s.drafts.refused} of {s.drafts.negatives}</td></tr>
          <tr><td>Pointed out a conflict with a project document</td><td className="num">{s.drafts.conflictsFound} of {s.drafts.conflicts}</td></tr>
        </tbody></table><p className="fine">{time(s.drafts.at)} UTC, {s.drafts.model}, {String(s.drafts.set).toLowerCase()} set</p></>}
      </Section>
    </>
  );
}
