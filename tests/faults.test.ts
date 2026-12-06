// The faults found in the implicit state machines on 4 December 2026, one check each. The number is the fault's number in that report.
// Others are checked where their subject already is: 4 lifecycle, 8 and 15 governance, 9, 10, 22 and 23 states, 11 and 21 operations, 16 edms, 23 scim, 24 sso.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { as, at, dbo, fails, one, q, start, stop } from './harness.ts';

const C = await import('../lib/comments.ts');
const { crsAct, generateCrs } = await import('../lib/crs.ts');
const A = await import('../lib/ai.ts');
const P = await import('../lib/projects.ts');
const { workQueue } = await import('../lib/work.ts');
const { projectReport } = await import('../lib/report.ts');
const { store } = await import('../lib/files.ts');
const { getFile } = await import('../lib/storage.ts');
const M = await import('../lib/monitor.ts');
const { compareRows } = await import('../lib/register.ts');
const { AppError } = await import('../lib/errors.ts');
const { platformAdmin } = await import('../db/setup.ts');
const { login } = await import('../lib/auth.ts');

before(start);
after(stop);

let n = 0;
const create = async (s: string, revisionId = at.revB) => (await C.createComment(as.reviewer, { revisionId, text: `${s}, fault case ${++n} ${Math.random().toString(36).slice(2)}`, discipline: 'Electrical', confirmDuplicate: true })).id;
const go = (who: string, id: number, a: string, i = {}) => C.act(as[who], id, a, i);
const classified = { category: 'Electrical', severity: 'MAJOR', priority: 'HIGH' };
const file = (name: string) => ({ name, key: `${name}-${Math.random()}`, size: 10, sha256: 'x' });
const why = { reason: 'Checked by the fault tests' };

async function drafted(s: string, revisionId = at.revB) {
  const id = await create(s, revisionId);
  await go('pm', id, 'ASSIGN', { responsibleId: as.engineer.user.id });
  await go('engineer', id, 'START_REVIEW');
  await go('engineer', id, 'CLASSIFY', classified);
  await go('engineer', id, 'SAVE_RESPONSE', { body: 'The rating will be corrected as per the study.' });
  return id;
}
async function approved(s: string) {
  const id = await drafted(s);
  await go('engineer', id, 'TO_EVIDENCE', { reason: 'Nothing to clarify or decide' });
  await C.addEvidence(as.engineer, id, { evidenceType: 'Calculation' }, file('calc.pdf'));
  await go('engineer', id, 'SUBMIT_APPROVAL');
  await go('reviewer', id, 'APPROVE');
  return id;
}
const closing = { reason: 'Resolved as agreed with the customer', governingRef: 'IEC 62271' };
const sheet = async () => (await generateCrs(as.reviewer, { revisionId: at.revB })).id;
/** Closed on a published sheet, as this project's closure rules want. */
async function closed(s: string) {
  const id = await approved(s), x = await sheet();
  for (const a of ['SUBMIT', 'APPROVE', 'PUBLISH']) await crsAct(as.reviewer, x, a);
  await go('reviewer', id, 'CLOSE', closing);
  return id;
}
const total = async (who: string, title: string) => (await workQueue(as[who].user)).find((g) => g.title === title)?.total ?? 0;
async function newDocument(number: string) {
  await P.createDocument(as.pm, at.sub, { number, title: number, docType: 'Drawing', discipline: 'Electrical', rev: 'A' });
  const d = (await one(dbo, `select d.id, r.id as rev from documents d join revisions r on r.document_id = d.id where d.number = $1`, [number]))!;
  return { doc: d.id as number, rev: d.rev as number };
}

test('1: a sheet is out of date once evidence of one of its comments is rejected', async () => {
  const id = await approved('Evidence rejected after the sheet');
  const s = await sheet();
  await crsAct(as.reviewer, s, 'SUBMIT');
  const e = (await one(dbo, 'select id from evidence where comment_id = $1', [id]))!.id;
  await go('reviewer', id, 'REJECT_EVIDENCE', { evidenceId: e, reason: 'This is the calculation of another panel' });
  await fails(409, crsAct(as.reviewer, s, 'APPROVE'), /Out of date/);
  await go('reviewer', id, 'MARK_WITHDRAWN', why); // out of the way of the next sheets
});

test('2: a disabled account leaves its projects, its open work shows as without an owner, and a project keeps its last manager', async () => {
  await P.saveUser(as.admin, { email: 'leaver@demo.test', name: 'Leaver', role: 'ENGINEER', password: 'a long enough password' });
  const u = (await one(dbo, `select id from users where email = 'leaver@demo.test'`))!.id;
  await P.saveMember(as.admin, { projectId: at.sub, userId: u });
  const id = await create('Owner leaves');
  await go('pm', id, 'ASSIGN', { responsibleId: u });
  const was = await total('pm', 'Work without an owner');
  await P.saveUser(as.admin, { id: u, active: false });
  assert.equal(await one(dbo, 'select 1 from project_members where user_id = $1', [u]), undefined);
  assert.equal(await total('pm', 'Work without an owner'), was + 1);
  await P.saveUser(as.admin, { id: u, active: true });
  assert.equal(await one(dbo, 'select 1 from project_members where user_id = $1', [u]), undefined, 'an administrator gives the projects back');
  await fails(409, P.saveMember(as.admin, { projectId: at.sub, userId: as.pm.user.id, remove: true }), /last project manager/);
});

test('3: platform administrators are made on the server only, the last one stays, and two administrators cannot disable each other', async () => {
  await fails(403, P.saveUser(as.admin, { email: 'pa2@demo.test', name: 'Second', role: 'PLATFORM_ADMIN', password: 'a long enough password' }), /npm run platform-admin/);
  await fails(403, P.saveUser(as.admin, { id: as.platform.user.id, password: 'a long enough password' }));
  await fails(409, P.saveUser(as.admin, { id: as.platform.user.id, active: false }), /last active platform administrator/);
  const owner = new URL(process.env.DATABASE_OWNER_URL!);
  owner.pathname = '/ecp_test';
  assert.equal(await platformAdmin(owner.href, as.platform.user.email, 'set on the server only'), 'Password set.');
  assert.ok(await login(as.platform.user.email, 'set on the server only'));

  await P.saveUser(as.admin, { email: 'admin2@demo.test', name: 'Second Admin', role: 'ADMIN', password: 'a long enough password' });
  const second = { user: (await one(dbo, `select id, email, name, role, customer_id from users where email = 'admin2@demo.test'`))! as never, ip: 'test' };
  const memberships = await q(dbo, 'select * from project_members where user_id = $1', [as.admin.user.id]);
  const both = await Promise.allSettled([P.saveUser(as.admin, { id: (second as { user: { id: number } }).user.id, active: false }), P.saveUser(second, { id: as.admin.user.id, active: false })]);
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.match(String((both.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.message), /last active administrator/);
  await dbo.query('update users set active = true where role = $1', ['ADMIN']);
  for (const m of memberships) await dbo.query('insert into project_members (project_id, user_id, can_approve, can_close) values ($1,$2,$3,$4) on conflict do nothing', [m.project_id, m.user_id, m.can_approve, m.can_close]);
});

test('5: an approved sheet that closed comments rely on is published, not withdrawn or replaced', async () => {
  const id = await approved('Closed on the approved sheet');
  const s = await sheet();
  for (const a of ['SUBMIT', 'APPROVE']) await crsAct(as.reviewer, s, a);
  await go('reviewer', id, 'CLOSE', closing);
  await fails(409, crsAct(as.reviewer, s, 'WITHDRAW'), /cannot be withdrawn\. Publish it instead/);
  await fails(409, generateCrs(as.reviewer, { revisionId: at.revB }), /Publish it before generating a new version/);
  await crsAct(as.reviewer, s, 'PUBLISH');
  await approved('After the published sheet');
  assert.ok(await sheet());
});

test('6: an upload whose database answer was lost keeps its file; a refusal removes it', async () => {
  const keys: string[] = [];
  const upload = (e: Error) => store(new File(['fine'], 'a.txt'), ['txt'], async (f) => { keys.push(f.key); throw e; });
  await assert.rejects(upload(new Error('Connection terminated unexpectedly')));
  await assert.rejects(upload(new AppError(409, 'Refused')));
  assert.equal(String(await getFile(keys[0])), 'fine', 'the record may have been saved');
  await assert.rejects(getFile(keys[1]));
});

test('7, 19: carried forward with its owner, category, evidence rule and open actions; two new revisions at once both count and tell the people on it', async () => {
  const d = await newDocument('FAULT-7');
  const id = await drafted('Carried forward', d.rev);
  await go('reviewer', id, 'SET_EVIDENCE_RULE', { required: false, reason: 'A drawing change needs no calculation' });
  await go('engineer', id, 'TO_ACTION', { reason: 'The drawing must change' });
  await go('engineer', id, 'ADD_ACTION', { description: 'Add the earthing conductors', assigneeId: as.engineer.user.id, mandatory: true });
  const both = await Promise.allSettled([P.createRevision(as.pm, d.doc, { rev: 'B' }), P.createRevision(as.reviewer, d.doc, { rev: 'C' })]);
  assert.deepEqual(both.map((x) => x.status), ['fulfilled', 'fulfilled']);
  assert.deepEqual((await q(dbo, `select status from revisions where document_id = $1 order by id`, [d.doc])).map((r) => r.status), ['SUPERSEDED', 'SUPERSEDED', 'CURRENT']);
  assert.ok(await one(dbo, `select 1 from notifications where user_id = $1 and message like '%just superseded%'`, [as.engineer.user.id]));
  const next = Number(((await go('reviewer', id, 'CARRY_FORWARD')) as { redirect: string }).redirect.split('/').pop());
  assert.deepEqual({ ...(await one(dbo, 'select responsible_id, category, evidence_required, carried_from from comments where id = $1', [next])) },
    { responsible_id: as.engineer.user.id, category: 'Electrical', evidence_required: false, carried_from: id });
  assert.deepEqual((await q(dbo, `select description, assignee_id, mandatory from actions where comment_id = $1 and state = 'OPEN'`, [next])).map((r) => ({ ...r })),
    [{ description: 'Add the earthing conductors', assignee_id: as.engineer.user.id, mandatory: true }]);
});

test('12: a duplicate points at a living original, never at a duplicate or a withdrawn one, and never forms a chain', async () => {
  const gone = await create('Original withdrawn');
  await go('reviewer', gone, 'MARK_WITHDRAWN', why);
  const [b, c, d] = [await create('Duplicate'), await create('Original'), await create('Duplicate of a duplicate')];
  await fails(400, go('reviewer', b, 'MARK_DUPLICATE', { duplicateOf: C.refOf(gone), ...why }), /withdrawn, so it cannot be the original/);
  await go('reviewer', b, 'MARK_DUPLICATE', { duplicateOf: C.refOf(c), ...why });
  await fails(400, go('reviewer', d, 'MARK_DUPLICATE', { duplicateOf: C.refOf(b), ...why }), /itself a duplicate of/);
  await fails(409, go('reviewer', c, 'MARK_DUPLICATE', { duplicateOf: C.refOf(d), ...why }), /cannot become a duplicate itself/);
});

test('13, 23: what was removed under the retention policy cannot be used; a summary can be decided after the comment ended', async () => {
  const id = await create('Removed later');
  const rec = (kind: string, comment: number, disposed: boolean) => one(dbo, `insert into ai_records (comment_id, kind, output, reason, model, prompt_version, requested_by, disposed_at)
    values ($1, $2, '{"summary": "Short"}', 'test', 'test', 'v1', $3, ${disposed ? 'now()' : 'null'}) returning id`, [comment, kind, as.engineer.user.id]).then((r) => r!.id);
  await fails(409, A.decideAi(as.engineer, await rec('SUMMARIZE', id, true), { decision: 'ACCEPT' }), /suggestion was removed/);
  await dbo.query('update comments set disposed_at = now() where id = $1', [id]);
  await fails(409, A.requestAi(as.engineer, id, { kind: 'CLASSIFY' }), /removed under the retention policy/);
  const ended = await create('Ended, then summarized');
  await go('reviewer', ended, 'MARK_WITHDRAWN', why);
  await A.decideAi(as.engineer, await rec('SUMMARIZE', ended, false), { decision: 'ACCEPT' });
});

test('14: the alerts for waiting uploads and failed references close when nobody needs them any more', async () => {
  const counts = async () => { const c = await M.workerCounts(); return [c.uploads_waiting, c.reference_files_failed]; };
  const was = await counts();
  const id = await approved('Evidence removed while it waited');
  const e = (await one(dbo, 'select id, storage_key from evidence where comment_id = $1', [id]))!;
  await dbo.query(`update evidence set upload_state = 'PENDING', disposed_at = now() where id = $1`, [e.id]);
  const p = (await one(dbo, `select id from projects where code <> 'NG-SUB-01' order by id limit 1`))!.id;
  const rev = (await one(dbo, 'select r.id from revisions r join documents d on d.id = r.document_id where d.project_id = $1 limit 1', [p]))!.id;
  await dbo.query(`insert into reference_files (project_id, revision_id, file_name, storage_key, size, sha256, status, uploaded_by) values ($1, $2, 'x.pdf', 'fault-14', 1, 'x', 'FAILED', $3)`, [p, rev, as.pm.user.id]);
  assert.deepEqual(await counts(), [was[0], was[1] + 1]);
  await dbo.query(`update projects set status = 'CLOSED' where id = $1`, [p]);
  assert.deepEqual(await counts(), was);
  await dbo.query(`update projects set status = 'ACTIVE' where id = $1`, [p]);
  await dbo.query(`delete from reference_files where storage_key = 'fault-14'`);
});

test('17: limiting a document expires the exports already made, and its text leaves AI suggestions that quoted it', async () => {
  const d = await newDocument('FAULT-17');
  const x = (await one(dbo, `insert into exports (user_id, kind, status, file_name, storage_key, projects, expires_at) values ($1, 'COMMENTS', 'READY', 'x.xlsx', 'fault-17', $2, now() + interval '1 day') returning id`, [as.engineer.user.id, [at.sub]]))!.id;
  const id = await create('Quotes a case of a document that becomes limited');
  const k = (await one(dbo, `insert into knowledge (comment_id, project_id, revision_id, discipline, problem, resolution, governing_ref, state, embedding)
    select $1, $2, $3, 'Electrical', 'A secret problem', 'A secret resolution', 'IEC 1', 'APPROVED', embedding from knowledge where embedding is not null limit 1 returning id`, [id, at.sub, d.rev]))!.id;
  await dbo.query(`insert into ai_records (comment_id, kind, output, sources, reason, model, prompt_version, requested_by) values ($1, 'SIMILAR', '{}', $2, 'test', 'test', 'v1', $3)`,
    [id, JSON.stringify([{ tag: `K${k}`, knowledge_id: k, problem: 'A secret problem', resolution: 'A secret resolution', governing_ref: 'IEC 1' }]), as.engineer.user.id]);
  const shown = async () => (await C.commentDetail(as.engineer.user, id)).ai.find((a) => a.kind === 'SIMILAR')!.sources[0].problem;
  assert.equal(await shown(), 'A secret problem');
  await P.setDocumentAccess(as.pm, d.doc, { securityClass: 'INTERNAL', limited: true });
  assert.ok((await one(dbo, 'select expires_at <= now() as gone from exports where id = $1', [x]))!.gone);
  assert.match(await shown(), /limited now/);
});

test('18: a register imported by someone else than a project manager cannot lower a security class', async () => {
  const cells: Record<string, string> = { 'Document Number': 'NG-SUB-01-EL-SLD-001', Title: 'Main Single Line Diagram', Type: 'Drawing', Discipline: 'Electrical', Revision: 'B', 'Security Classification': 'Public' };
  const row = { row: 2, get: (c: string) => cells[c] ?? '' };
  await dbo.query(`update documents set security_class = 'CONFIDENTIAL' where id = $1`, [at.sld]);
  const [lower] = await compareRows(dbo, at.sub, [row], false);
  assert.equal(lower.change, 'ERROR');
  assert.match(lower.message, /only a project manager may lower it/);
  assert.notEqual((await compareRows(dbo, at.sub, [row], true))[0].change, 'ERROR');
});

test('20, 21: a reopen request is answered once, the next one may follow; reopening clears the old due date and duplicate', async () => {
  const id = await closed('Reopen asked');
  await go('engineer', id, 'REQUEST_REOPEN', { reason: 'The customer asked again' });
  await fails(409, go('engineer', id, 'REQUEST_REOPEN', { reason: 'Asking once more' }), /already requested/);
  assert.ok(await total('reviewer', 'Reopening requests') >= 1);
  await go('reviewer', id, 'DECLINE_REOPEN', { reason: 'The closure stands' });
  await fails(409, go('reviewer', id, 'DECLINE_REOPEN', { reason: 'The closure stands' }), /Nobody is waiting/);
  await go('engineer', id, 'REQUEST_REOPEN', { reason: 'New test results came in' });
  await dbo.query(`update comments set due_date = '2026-01-01' where id = $1`, [id]);
  await go('reviewer', id, 'REOPEN', { reason: 'New test results came in' });
  assert.equal((await one(dbo, 'select due_date from comments where id = $1', [id]))!.due_date, null);
  const later = await create('Due date taken away');
  await go('pm', later, 'ASSIGN', { responsibleId: as.engineer.user.id, dueDate: '2027-01-31' });
  await go('pm', later, 'ASSIGN', { responsibleId: as.engineer.user.id, setDue: true });
  assert.equal((await one(dbo, 'select due_date from comments where id = $1', [later]))!.due_date, null);
});

test('22: a comment on the current revision is never superseded', async () => {
  await fails(409, go('reviewer', await create('Nothing supersedes it'), 'MARK_SUPERSEDED', why), /current revision/);
});

test('23: the report counts open questions only on comments that are still open', async () => {
  const count = async () => (await projectReport(as.pm.user, at.sub)).figures.find((f) => f.label === 'Unresolved clarifications')!.value;
  const id = await drafted('A question, then withdrawn');
  const was = await count();
  await go('engineer', id, 'ASK_CLARIFICATION', { question: 'Which feeder is meant here?' });
  assert.equal(await count(), was! + 1);
  await go('reviewer', id, 'MARK_WITHDRAWN', why);
  assert.equal(await count(), was);
});

test('24, 16.1: an unproven backup opens an alert; the language model figures come from every server', async () => {
  const c = await M.workerCounts();
  assert.ok(M.sharedAlerts({ ...c, backup_proof_hours: M.PROOF_LATE }).some((a) => a.kind === 'BACKUP_UNPROVEN'));
  assert.ok(!M.sharedAlerts({ ...c, backup_proof_hours: null }).some((a) => a.kind === 'BACKUP_UNPROVEN'), 'silent until a first one');
  await dbo.query(`insert into llm_calls (ms, ok, error) values (100, true, null), (300, true, null), (900, false, 'timeout')`);
  await fails(403, M.llmFigures(as.engineer.user));
  assert.deepEqual({ ...(await M.llmFigures(as.platform.user)) }, { calls: 3, failures: 1, averageMs: 433, p95Ms: 900, lastError: 'timeout' });
});
