// The implicit state machines: each gap that was found, closed, and checked here.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { as, at, dbo, fails, one, pool, q, start, stop, tx } from './harness.ts';

const C = await import('../lib/comments.ts');
const { crsAct, generateCrs } = await import('../lib/crs.ts');
const A = await import('../lib/ai.ts');
const { decideAi, runAi } = A;
const J = await import('../lib/jobs.ts');
const R = await import('../lib/references.ts');
const P = await import('../lib/projects.ts');
const { workQueue } = await import('../lib/work.ts');
const { projectReport } = await import('../lib/report.ts');
const { commitImport, previewImport, template } = await import('../lib/import.ts');
const { generate, llmHealth } = await import('../lib/llm.ts');
const { login } = await import('../lib/auth.ts');

before(start);
after(stop);

let n = 0;
const words = ['busbar', 'relay', 'cable', 'earthing', 'trench', 'panel', 'breaker', 'feeder'];
const create = async (s: string) => (await C.createComment(as.reviewer, { revisionId: at.revB, text: `${s}, case ${++n} ${words[n % 8]} ${Math.random().toString(36).slice(2)}`, discipline: 'Electrical', confirmDuplicate: true })).id;
const go = (who: string, id: number, a: string, i = {}) => C.act(as[who], id, a, i);
const classified = { category: 'Electrical', severity: 'MAJOR', priority: 'HIGH' };
const file = (name: string) => ({ name, key: `${name}-${Math.random()}`, size: 10, sha256: 'x' });
const status = async (id: number) => (await one(dbo, 'select status from comments where id = $1', [id]))!.status;
const sheetStatus = async (id: number) => (await one(dbo, 'select status from crs where id = $1', [id]))!.status;

async function drafted(s: string, owner = 'engineer') {
  const id = await create(s);
  await go('pm', id, 'ASSIGN', { responsibleId: as[owner].user.id });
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
const sheet = async () => (await generateCrs(as.reviewer, { revisionId: at.revB })).id;
async function moveSheet(id: number, upto: 'SUBMIT' | 'APPROVE' | 'PUBLISH') {
  for (const a of ['SUBMIT', 'APPROVE', 'PUBLISH']) { await crsAct(as.reviewer, id, a); if (a === upto) return; }
}
/** How many comments a queue holds in all (a queue shows only its first few). */
const total = async (who: string, title: string) => (await workQueue(as[who].user)).find((g) => g.title === title)?.total ?? 0;

test('a sheet is out of date once one of its comments is withdrawn', async () => {
  const id = await approved('Withdrawn after the sheet');
  const s = await sheet();
  await crsAct(as.reviewer, s, 'SUBMIT');
  await go('reviewer', id, 'MARK_WITHDRAWN', { reason: 'The customer withdrew it' });
  await fails(409, crsAct(as.reviewer, s, 'APPROVE'), new RegExp(`Out of date: .*${C.refOf(id)}`));
});

test('an approved sheet that went out of date can be withdrawn, and a withdrawn sheet is final', async () => {
  const id = await approved('Stale approved sheet');
  const s = await sheet();
  await moveSheet(s, 'APPROVE');
  await go('reviewer', id, 'RETURN', { reason: 'Found a mistake' });
  await fails(409, crsAct(as.reviewer, s, 'PUBLISH'), /Out of date/);
  await fails(403, crsAct(as.engineer, s, 'WITHDRAW'));
  await fails(403, crsAct(as.pm, s, 'WITHDRAW')); // may generate sheets, but not undo an approval
  await crsAct(as.reviewer, s, 'WITHDRAW');
  assert.equal(await sheetStatus(s), 'WITHDRAWN');
  await fails(409, crsAct(as.reviewer, s, 'WITHDRAW'));
  await assert.rejects(dbo.query(`update crs set status = 'DRAFT' where id = $1`, [s]), /cannot be changed/);
  assert.equal((await one(dbo, `select action from audit_log where entity = 'crs' and entity_id = $1 order by id desc limit 1`, [s]))!.action, 'WITHDRAW');
});

test('a new sheet version withdraws the older unpublished ones, so an older one is never published after it', async () => {
  await approved('Older sheet');
  const v1 = await sheet();
  await moveSheet(v1, 'APPROVE');
  const v2 = await sheet();
  assert.equal(await sheetStatus(v1), 'WITHDRAWN');
  await fails(409, crsAct(as.reviewer, v1, 'PUBLISH'));
  await moveSheet(v2, 'PUBLISH');
  const v3 = await sheet();
  assert.equal(await sheetStatus(v2), 'PUBLISHED', 'a published version stays published');
  await crsAct(as.pm, v3, 'WITHDRAW'); // a draft is theirs to take back
  assert.equal((await projectReport(as.pm.user, at.sub)).documents.find((d) => d.number === 'NG-SUB-01-EL-SLD-001')!.crs.status, 'PUBLISHED', 'the report shows the sheet that counts');
  assert.match(JSON.stringify((await one(dbo, `select new_value from audit_log where entity = 'crs' and entity_id = $1 and action = 'WITHDRAW'`, [v1]))!.new_value), /Replaced by version/);
});

test('a comment waiting in clarification, decision or action comes back to its owner when nothing is open', async () => {
  const owned = () => total('engineer2', 'Assigned to you');
  const a = await drafted('Waiting for a clarification', 'engineer2');
  const base = await owned();
  await go('engineer', a, 'ASK_CLARIFICATION', { question: 'Which rating applies here?' });
  assert.equal(await owned(), base - 1, 'the customer has it');
  const cl = (await one(dbo, 'select id from clarifications where comment_id = $1', [a]))!.id;
  await go('customer', a, 'ANSWER_CLARIFICATION', { clarificationId: cl, answer: '40 kA' });
  await go('engineer', a, 'RESOLVE_CLARIFICATION', { clarificationId: cl });
  assert.equal(await owned(), base);

  const b = await drafted('Waiting for a decision', 'engineer2');
  await go('engineer', b, 'TO_DECISION', { reason: 'No question needed' });
  assert.equal(await owned(), base + 1, 'nothing recorded yet');
  const approvals = await total('reviewer', 'Decisions to approve');
  await go('engineer', b, 'ADD_DECISION', { body: 'Use the 40 kA rating', rationale: 'The study says so' });
  assert.deepEqual([await owned(), await total('reviewer', 'Decisions to approve')], [base, approvals + 1]);
  const d = (await one(dbo, 'select id from decisions where comment_id = $1', [b]))!.id;
  await go('reviewer', b, 'REVIEW_DECISION', { decisionId: d, outcome: 'REJECTED' });
  assert.equal(await owned(), base + 1);

  const c = await drafted('Waiting for an action', 'engineer2');
  await go('engineer', c, 'TO_ACTION', { reason: 'No question needed' });
  assert.equal(await owned(), base + 2);
  await go('engineer', c, 'ADD_ACTION', { description: 'Update the drawing', assigneeId: as.engineer.user.id, mandatory: 'on' });
  assert.equal(await owned(), base + 1, 'the person doing the action has it');
  const x = (await one(dbo, 'select id from actions where comment_id = $1', [c]))!.id;
  await go('engineer', c, 'COMPLETE_ACTION', { actionId: x, note: 'Done now' });
  assert.equal(await owned(), base + 2);
});

test('a return or a reopen takes back the evidence approval, and a stage entered again needs new records', async () => {
  const id = await approved('Evidence approval is taken back');
  const ev = () => one(dbo, 'select approval_status from evidence where comment_id = $1', [id]).then((r) => r!.approval_status);
  assert.equal(await ev(), 'APPROVED');
  await go('reviewer', id, 'RETURN', { reason: 'State the new rating' });
  assert.equal(await ev(), 'PENDING');

  const again = await drafted('Decision from an earlier pass');
  await go('engineer', again, 'TO_DECISION', { reason: 'No question needed' });
  await go('engineer', again, 'ADD_DECISION', { body: 'Use the 40 kA rating', rationale: 'The study says so' });
  await go('reviewer', again, 'REVIEW_DECISION', { decisionId: (await one(dbo, 'select id from decisions where comment_id = $1', [again]))!.id, outcome: 'APPROVED' });
  await go('engineer', again, 'TO_ACTION');
  await go('engineer', again, 'ADD_ACTION', { description: 'Check the cable schedule', assigneeId: as.engineer2.user.id });
  await go('engineer', again, 'REVISE_RESPONSE', { reason: 'A different approach' });
  await go('engineer', again, 'TO_DECISION', { reason: 'No question needed' });
  await fails(409, go('engineer', again, 'TO_ACTION'), /Record a decision/);
  await go('engineer', again, 'REVISE_RESPONSE', { reason: 'Try actions only' });
  await go('engineer', again, 'TO_ACTION', { reason: 'The decision stands' });
  await fails(409, go('engineer', again, 'TO_EVIDENCE'), /at least one action/);
});

test('reopening: evidence and knowledge are taken back on the record, without rewriting a retired case', async () => {
  const id = await approved('Reopened after closing');
  const s = await sheet();
  await moveSheet(s, 'APPROVE');
  await go('reviewer', id, 'CLOSE', { reason: 'All points are resolved', governingRef: 'IEC 62271' });
  const k = (await one(dbo, 'select id from knowledge where comment_id = $1', [id]))!.id;
  await P.setKnowledgeState(as.reviewer, k, { state: 'REVIEWED' });
  await go('pm', id, 'REOPEN', { reason: 'The evidence was wrong' });
  assert.equal((await one(dbo, 'select approval_status from evidence where comment_id = $1', [id]))!.approval_status, 'PENDING');
  const kn = await q(dbo, `select action, new_value from audit_log where entity = 'knowledge' and entity_id = $1 order by id`, [k]);
  assert.deepEqual(kn.map((x) => x.action), ['SET_STATE', 'SET_STATE']);
  assert.match(kn[1].new_value.reason, /reopened: The evidence was wrong/);
  assert.ok(await one(dbo, `select 1 from audit_log where entity = 'response' and action = 'SUPERSEDED' and new_value->>'comment_id' = $1`, [String(id)]));
  // Ended and reopened again: the case retired the first time keeps who retired it.
  const before = (await one(dbo, 'select reviewed_by, reviewed_at from knowledge where id = $1', [k]))!;
  await go('reviewer', id, 'MARK_WITHDRAWN', { reason: 'Handled elsewhere' });
  await go('pm', id, 'REOPEN', { reason: 'Second look' });
  assert.equal((await one(dbo, `select count(*)::int as n from audit_log where entity = 'knowledge' and entity_id = $1`, [k]))!.n, 2, 'nothing to retire twice');
  assert.deepEqual(await one(dbo, 'select reviewed_by, reviewed_at from knowledge where id = $1', [k]), before);
});

test('however a comment ends, the customer, its creator and its owner are told, without the reason', async () => {
  const { listNotifications } = await import('../lib/notify.ts');
  const about = async (who: string, id: number) => (await listNotifications(as[who].user)).filter((x) => x.link === `/comments/${id}`).map((x) => x.message);
  const original = await drafted('The one others repeat');
  const made = async () => {
    const id = await create('It will end'); // raised by the reviewer
    await go('pm', id, 'ASSIGN', { responsibleId: as.engineer2.user.id });
    return id;
  };
  const secret = 'An internal reason nobody outside should read';
  for (const [act, i, says] of [['MARK_REJECTED', {}, 'was rejected'], ['MARK_WITHDRAWN', {}, 'was withdrawn'], ['MARK_SUPERSEDED', {}, 'was marked as superseded'], ['MARK_DUPLICATE', { duplicateOf: C.refOf(original) }, 'was marked as a duplicate']] as const) {
    const id = await made();
    const by = act === 'MARK_REJECTED' ? 'reviewer' : 'pm'; // only a reviewer may reject
    // (22) Only a comment on an older revision can be superseded: its revision is made older for a moment.
    const older = act === 'MARK_SUPERSEDED' ? (await one(dbo, `update revisions set status = 'SUPERSEDED' where id = (select revision_id from comments where id = $1) returning id`, [id]))!.id : null;
    await go(by, id, act, { reason: secret, ...i });
    if (older) await dbo.query(`update revisions set status = 'CURRENT' where id = $1`, [older]);
    for (const who of ['customer', 'engineer2', ...(by === 'pm' ? ['reviewer'] : [])]) {
      const [last, ...rest] = await about(who, id);
      assert.equal(last, `${C.refOf(id)}: the comment ${says}`, `${who}, ${act}`);
      assert.ok(![last, ...rest].some((x) => x.includes(secret)));
      assert.ok(!rest.some((x) => /the comment was/.test(x)), 'once');
    }
    assert.ok(!(await about(by, id)).some((x) => /the comment was/.test(x)), 'not the person who did it');
    assert.ok(!(await about('engineer', id)).length && !(await about('outsider', id)).length, 'nobody else');
  }
  const refused = await made();
  await fails(400, go('pm', refused, 'MARK_DUPLICATE', { reason: secret, duplicateOf: C.refOf(refused) }));
  assert.equal((await about('customer', refused)).length, 0, 'nothing ended, nobody is told');
  // Carried forward: they are told where it went.
  await dbo.query(`update revisions set status = 'SUPERSEDED' where id = $1`, [at.revB]);
  const revC = (await one(dbo, `insert into revisions (document_id, rev, created_by) select document_id, 'C9', created_by from revisions where id = $1 returning id`, [at.revB]))!.id;
  const id = await made();
  const to = Number(((await go('pm', id, 'CARRY_FORWARD')) as { redirect: string }).redirect.split('/').pop());
  assert.equal((await about('customer', id))[0], `${C.refOf(id)}: carried forward to revision C9 as ${C.refOf(to)}`);
  // Put revision B back as the current one for the other tests.
  await dbo.query(`update revisions set status = 'SUPERSEDED' where id = $1`, [revC]);
  await dbo.query(`update revisions set status = 'CURRENT' where id = $1`, [at.revB]);
});

test('a sheet after a reopening says which records are from before it, and the customer is told of the reopening', async () => {
  const { standing } = await import('../lib/crs.ts'), { listNotifications } = await import('../lib/notify.ts'), { crsWorkbook } = await import('../lib/export.ts');
  const answer = async (id: number, question: string) => {
    await go('engineer', id, 'ASK_CLARIFICATION', { question });
    const cl = (await one(dbo, 'select id from clarifications where comment_id = $1 order by id desc', [id]))!.id;
    await go('customer', id, 'ANSWER_CLARIFICATION', { clarificationId: cl, answer: 'As agreed.' });
    await go('engineer', id, 'RESOLVE_CLARIFICATION', { clarificationId: cl });
  };
  const decide = async (id: number, body: string) => {
    await go('engineer', id, 'TO_DECISION');
    await go('engineer', id, 'ADD_DECISION', { body, rationale: 'The study says so' });
    await go('reviewer', id, 'REVIEW_DECISION', { decisionId: (await one(dbo, 'select id from decisions where comment_id = $1 order by id desc', [id]))!.id, outcome: 'APPROVED' });
    await go('engineer', id, 'TO_ACTION');
  };
  const finish = async (id: number) => {
    await go('engineer', id, 'TO_EVIDENCE');
    if (!(await one(dbo, 'select 1 from evidence where comment_id = $1', [id]))) await C.addEvidence(as.engineer, id, { evidenceType: 'Calculation' }, file('calc.pdf'));
    await go('engineer', id, 'SUBMIT_APPROVAL');
    await go('reviewer', id, 'APPROVE');
  };
  const action = (id: number, description: string, mandatory: boolean) => go('engineer', id, 'ADD_ACTION', { description, assigneeId: as.engineer2.user.id, ...(mandatory ? { mandatory: 'on' } : {}) });
  const complete = async (id: number, description: string) => go('engineer2', id, 'COMPLETE_ACTION', { actionId: (await one(dbo, 'select id from actions where comment_id = $1 and description = $2', [id, description]))!.id, note: 'Done it' });
  const item = async (id: number, s: number) => (await one(dbo, 'select snapshot from crs where id = $1', [s]))!.snapshot.items.find((x: any) => x.id === id);

  const other = await approved('On the same sheet, never reopened');
  const id = await drafted('Reopened with a new decision');
  await answer(id, 'Which study applies?');
  await decide(id, 'Use 400 A');
  await action(id, 'Update the diagram', true);
  await action(id, 'Tell the site', false);
  await complete(id, 'Update the diagram');
  await finish(id);
  const first = await sheet();
  const before = await item(id, first);
  assert.equal(before.reopened_at, null);
  for (const x of [...before.clarifications, ...before.decisions, ...before.actions]) assert.ok(!x.earlier, 'nothing is marked on a comment that was never reopened');
  await moveSheet(first, 'PUBLISH');
  await go('reviewer', id, 'CLOSE', { reason: 'All points are resolved', governingRef: 'IEC 62271' });

  await go('reviewer', id, 'REOPEN', { reason: 'An internal finding nobody outside should read' });
  for (const who of ['customer', 'engineer']) assert.match((await listNotifications(as[who].user))[0].message, /: reopened$/, `${who} was told it was closed, so also that it is open again`);
  await go('engineer', id, 'START_REVIEW');
  await go('engineer', id, 'CLASSIFY', classified);
  await go('engineer', id, 'SAVE_RESPONSE', { body: 'The rating is corrected to 450 A as per revision 4.' });
  await answer(id, 'Is revision 4 final?');
  await decide(id, 'Use 450 A');
  await action(id, 'Update it again', true);
  await complete(id, 'Update it again');
  await complete(id, 'Tell the site'); // asked for before, done after
  await finish(id);
  const s2 = await sheet(), after = await item(id, s2);
  assert.ok(after.reopened_at);
  assert.equal((await item(other, s2)).reopened_at, null, 'only the comment that was reopened');
  assert.deepEqual(after.clarifications.map((x: any) => [x.question, !!x.earlier]), [['Which study applies?', true], ['Is revision 4 final?', false]]);
  assert.deepEqual(after.decisions.map((x: any) => x.decision + standing(x)), ['Use 400 A (Approved, before the reopening)', 'Use 450 A (Approved)']);
  assert.deepEqual(after.actions.map((x: any) => x.action + standing(x)), ['Update the diagram (Done, before the reopening)', 'Tell the site (Done)', 'Update it again (Done)']);
  assert.deepEqual((await item(id, first)).decisions, before.decisions, 'the published sheet is as it was');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await crsWorkbook((await one(dbo, 'select status, snapshot from crs where id = $1', [s2]))! as any) as any);
  const cells: string[] = [];
  wb.worksheets[0].eachRow((row) => row.eachCell((c) => { cells.push(String(c.value)); }));
  assert.ok(cells.some((x) => x.includes('Use 400 A (Approved, before the reopening)')) && cells.includes('Reopened'), 'the Excel sheet says it too');
});

test('duplicates never point at another duplicate, and a reopened duplicate is no longer linked', async () => {
  const a = await create('Duplicate A'), b = await create('Duplicate B');
  await go('reviewer', a, 'MARK_DUPLICATE', { duplicateOf: C.refOf(b), reason: 'Same point' });
  await fails(400, go('reviewer', b, 'MARK_DUPLICATE', { duplicateOf: C.refOf(a), reason: 'Same point' }), new RegExp(`itself a duplicate of ${C.refOf(b)}`));
  await go('reviewer', a, 'REOPEN', { reason: 'Not the same after all' });
  assert.deepEqual(await one(dbo, 'select status, duplicate_of from comments where id = $1', [a]), { status: 'REOPENED', duplicate_of: null });
});

test('an ended comment takes only a reopen, a reopen request or customer feedback', async () => {
  const before = (await P.dashboard(as.pm.user)).openClarifications;
  const id = await drafted('Withdrawn with a question open');
  await go('engineer', id, 'ASK_CLARIFICATION', { question: 'Which rating applies here?' });
  assert.equal((await P.dashboard(as.pm.user)).openClarifications, before + 1);
  await go('reviewer', id, 'MARK_WITHDRAWN', { reason: 'No longer needed' });
  assert.equal((await P.dashboard(as.pm.user)).openClarifications, before, 'an ended comment has nothing open');
  const cl = (await one(dbo, 'select id from clarifications where comment_id = $1', [id]))!.id;
  await fails(409, go('customer', id, 'ANSWER_CLARIFICATION', { clarificationId: cl, answer: '40 kA' }), /has ended/);
  await fails(409, go('reviewer', id, 'SET_EVIDENCE_RULE', { required: 'false', reason: 'changed later' }), /has ended/);
  await fails(409, go('pm', id, 'ASSIGN', { responsibleId: as.engineer2.user.id }), /has ended/);
  await go('engineer', id, 'REQUEST_REOPEN', { reason: 'It is needed after all' });
});

test('the database itself refuses a status move the rules do not allow, and items on a sheet past draft', async () => {
  const id = await create('Raw status change');
  await assert.rejects(tx(as.reviewer.user, (db) => db.query(`update comments set status = 'CLOSED' where id = $1`, [id])), /cannot move from NEW to CLOSED/);
  await assert.rejects(dbo.query(`update comments set status = 'APPROVAL_PENDING' where id = $1`, [id]), /cannot move/, 'not even the owner');
  assert.equal(await status(id), 'NEW');
  await approved('Added to a published sheet');
  const s = await sheet();
  await moveSheet(s, 'PUBLISH');
  const extra = await approved('Not in the sheet');
  const resp = (await one(dbo, `select id from responses where comment_id = $1 and state = 'APPROVED'`, [extra]))!.id;
  await assert.rejects(tx(as.reviewer.user, (db) => db.query('insert into crs_items (crs_id, comment_id, response_id) values ($1,$2,$3)', [s, extra, resp])), /only to a draft/);
});

test('a decision waiting for review can be withdrawn by the person who recorded it, and only by them', async () => {
  const id = await drafted('The only reviewer recorded the decision');
  await go('reviewer', id, 'TO_DECISION', { reason: 'No question needed' });
  await go('reviewer', id, 'ADD_DECISION', { body: 'Use the 40 kA rating', rationale: 'The study says so' });
  const d = (await one(dbo, 'select id from decisions where comment_id = $1', [id]))!.id;
  await fails(409, go('reviewer', id, 'REVIEW_DECISION', { decisionId: d, outcome: 'APPROVED' }), /someone else/);
  await fails(403, go('engineer', id, 'WITHDRAW_DECISION', { decisionId: d }), /Only the person/);
  await go('reviewer', id, 'WITHDRAW_DECISION', { decisionId: d });
  assert.equal((await one(dbo, 'select state from decisions where id = $1', [d]))!.state, 'WITHDRAWN');
  await fails(409, go('reviewer', id, 'WITHDRAW_DECISION', { decisionId: d }), /still waiting/);
  await go('engineer', id, 'REVISE_RESPONSE', { reason: 'Go on without a decision' });
  await go('engineer', id, 'TO_EVIDENCE', { reason: 'No decision is needed after all' });
  assert.equal(await status(id), 'EVIDENCE_PENDING');
});

test('an older AI suggestion cannot be decided once a newer one exists, and is shown as outdated', async () => {
  const id = await create('Two classification suggestions');
  await go('engineer', id, 'START_REVIEW');
  const r1 = await runAi(as.engineer, id, { kind: 'CLASSIFY' }), r2 = await runAi(as.engineer, id, { kind: 'CLASSIFY' });
  await fails(409, decideAi(as.engineer, r1.id, { decision: 'ACCEPT', ...classified }), /newer suggestion/);
  await decideAi(as.engineer, r2.id, { decision: 'ACCEPT', ...classified });
  const outdated = async () => (await P.dashboard(as.pm.user)).ai.find((x) => x.decision === 'OUTDATED')?.n ?? 0;
  const n = await outdated();
  assert.ok(n >= 1);
  const r3 = await runAi(as.engineer, id, { kind: 'SUMMARIZE' });
  assert.equal(await outdated(), n, 'a fresh one is only waiting');
  await runAi(as.engineer, id, { kind: 'CLASSIFY' });
  assert.equal(await outdated(), n);
  await go('reviewer', id, 'SAVE_RESPONSE', { body: 'The drawing will be corrected in the next revision.' });
  assert.equal(await outdated(), n + 1, '(23) a classification can no longer be accepted once a response is written');
  await go('reviewer', id, 'MARK_WITHDRAWN', { reason: 'No longer needed' });
  assert.equal(await outdated(), n + 1, '(23) a summary changes nothing, so it can still be decided after the end');
  await decideAi(as.engineer, r3.id, { decision: 'ACCEPT' });
});

test('jobs: no silent success without access, abandoned jobs stop at the limit', async () => {
  const drain = async () => { for (let i = 0; i < 100 && (await J.runNextJob()); i++); };
  // The person who added a reference file lost access before it was read: the file fails, the job is dead.
  const key = `lost-${Math.random()}`;
  writeFileSync(path.join(process.env.STORAGE_DIR!, key), 'The 33 kV switchgear busbar shall have a short time withstand rating of at least 40 kA for one second.');
  await R.addReference(as.pm, at.revB, { name: 'spec.txt', key, size: 10, sha256: 'x' });
  const m = (await one(dbo, 'delete from project_members where user_id = $1 and project_id = $2 returning *', [as.pm.user.id, at.sub]))!;
  await drain();
  await dbo.query('insert into project_members (project_id, user_id, can_approve, can_close) values ($1, $2, $3, $4)', [m.project_id, m.user_id, m.can_approve, m.can_close]);
  const f = (await one(dbo, 'select id, status from reference_files where storage_key = $1', [key]))!;
  assert.equal(f.status, 'FAILED');
  // (10) The refusal is the job's answer: not tried again, and no alert that stays open for good.
  const done = (await one(dbo, `select status, attempts, last_error from jobs where kind = 'INGEST_REFERENCE' and target_id = $1`, [f.id]))!;
  assert.deepEqual([done.status, done.attempts], ['DONE', 1]);
  assert.ok(done.last_error);
  // (10) A server that stopped between giving a job up and saying so: the request is told, not left waiting.
  const ask = await A.requestAi(as.engineer, await create('Left waiting'), { kind: 'SUMMARIZE' });
  await dbo.query(`update jobs set status = 'DEAD' where kind = 'AI_REQUEST' and target_id = $1`, [ask]);
  assert.equal((await one(pool, 'select settle_dead_jobs() as n'))!.n, 1);
  assert.equal((await one(dbo, 'select status from ai_requests where id = $1', [ask]))!.status, 'FAILED');
  await fails(503, A.waitForAi(as.engineer.user, ask, 0), /Try again/);
  // (9) Trying the job again asks again: the request waits, and is answered.
  const dead = (await one(dbo, `select id from jobs where kind = 'AI_REQUEST' and target_id = $1`, [ask]))!.id;
  await J.retryJob(as.admin, { id: dead });
  assert.equal((await one(dbo, 'select status from ai_requests where id = $1', [ask]))!.status, 'QUEUED');
  await drain();
  assert.equal((await one(dbo, 'select status from ai_requests where id = $1', [ask]))!.status, 'DONE');
  // A server stopped on the last try: the job is not claimed again.
  const id = await create('Abandoned job');
  const k = (await one(dbo, `insert into jobs (kind, target_id, created_by, status, started_at, attempts) values ('EMBED_COMMENT', $1, $2, 'RUNNING', now() - interval '11 minutes', $3) returning id`,
    [id, as.reviewer.user.id, J.MAX_ATTEMPTS]))!.id;
  await J.runNextJob();
  assert.deepEqual(await one(dbo, 'select status, attempts from jobs where id = $1', [k]), { status: 'DEAD', attempts: J.MAX_ATTEMPTS });
});

test('jobs: a worker that was replaced cannot overwrite the result of the one that took over', async () => {
  for (const outcome of ['succeeds', 'fails'] as const) {
    const id = await create(`Taken over, ${outcome}`);
    await dbo.query('update comments set embedding = null, embedding_model = null where id = $1', [id]);
    await dbo.query(`update jobs set status = 'DONE' where status = 'QUEUED'`);
    const job = (await one(dbo, `insert into jobs (kind, target_id, created_by) values ('EMBED_COMMENT', $1, $2) returning id`, [id, as.reviewer.user.id]))!.id;
    const c = await dbo.connect();
    try {
      await c.query('begin');
      await c.query('select 1 from comments where id = $1 for update', [id]); // the first worker waits here with its result
      const first = J.runNextJob();
      let pid: number | undefined;
      for (let i = 0; i < 100 && !pid; i++) {
        await new Promise((done) => setTimeout(done, 50));
        pid = (await one(dbo, `select pid from pg_stat_activity where datname = 'ecp_test' and wait_event_type = 'Lock' and query like 'select save_embedding%'`))?.pid;
      }
      assert.ok(pid, 'the first worker is waiting');
      await dbo.query('update jobs set attempts = attempts + 1, started_at = now() where id = $1', [job]); // another server takes it over
      if (outcome === 'fails') await dbo.query('select pg_cancel_backend($1)', [pid]);
      await c.query('rollback');
      await first;
    } finally { c.release(); }
    assert.deepEqual(await one(dbo, 'select status, attempts from jobs where id = $1', [job]), { status: 'RUNNING', attempts: 2 }, outcome);
    await dbo.query(`update jobs set status = 'DONE' where id = $1`, [job]);
  }
});

test('importing the same file twice, or at once, adds its comments once', async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await template()) as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('Comments')!;
  ws.spliceRows(2, 1);
  ws.addRow(['TWICE-1', 'NG-SUB-01-EL-SLD-001', 'B', 'Electrical', 'Neutral earthing resistor rating is missing on this sheet.']);
  const x = { kind: 'xlsx' as const, name: 'c.xlsx', bytes: Buffer.from(await wb.xlsx.writeBuffer()), input: {} };
  assert.equal((await previewImport(as.pm, at.sub, x)).rows[0].state, 'READY');
  const both = await Promise.allSettled([commitImport(as.pm, at.sub, x, [2]), commitImport(as.pm, at.sub, x, [2])]);
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
  await fails(409, commitImport(as.pm, at.sub, x, [2]), /Row 2 changed since the check/);
  assert.equal((await commitImport(as.pm, at.sub, { ...x, input: { confirmed: '2' } }, [2])).imported, 1, 'unless the person saw it and ticked it');
  assert.equal((await one(dbo, `select count(*)::int as n from comments where external_id = 'TWICE-1'`))!.n, 2);
});

test('two people saving the same comment at once: the second is told it is a duplicate', async () => {
  const text = 'Spare contacts of the earth switch QE2 are not listed in the schedule.';
  const r = await Promise.allSettled([0, 1].map(() => C.createComment(as.reviewer, { revisionId: at.revB, text, discipline: 'Electrical' })));
  assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
});

test('administrators can set a new password and untie single sign-on, never for themselves', async () => {
  const pw = 'a brand new password';
  await login('engineer2@demo.test', process.env.DEMO_PASSWORD!);
  await fails(403, P.saveUser(as.pm, { id: as.engineer2.user.id, password: pw }));
  await fails(400, P.saveUser(as.admin, { id: as.engineer2.user.id, password: 'short' }));
  await fails(409, P.saveUser(as.admin, { id: as.admin.user.id, password: pw }));
  await P.saveUser(as.admin, { id: as.engineer2.user.id, password: pw });
  assert.equal((await one(dbo, 'select count(*)::int as n from sessions where user_id = $1', [as.engineer2.user.id]))!.n, 0);
  await login('engineer2@demo.test', pw);
  await dbo.query(`update users set sso_subject = 'subject-9' where id = $1`, [as.engineer2.user.id]);
  await tx(as.pm.user, (db) => db.query('select unlink_sso($1)', [as.engineer2.user.id]));
  assert.equal((await one(dbo, 'select sso_subject from users where id = $1', [as.engineer2.user.id]))!.sso_subject, 'subject-9', 'only an administrator');
  await P.saveUser(as.admin, { id: as.engineer2.user.id, unlinkSso: true });
  assert.equal((await one(dbo, 'select sso_subject from users where id = $1', [as.engineer2.user.id]))!.sso_subject, null);
  await fails(409, P.saveUser(as.admin, { id: as.engineer2.user.id, unlinkSso: true }), /not linked/);
  const log = await q(dbo, `select action from audit_log where entity = 'user' and entity_id = $1 and action in ('RESET_PASSWORD','UNLINK_SSO') order by id`, [as.engineer2.user.id]);
  assert.deepEqual(log.map((x) => x.action), ['RESET_PASSWORD', 'UNLINK_SSO']);
});

test('a caller that chose a short wait does not pause the model for everyone', async () => {
  const real = globalThis.fetch, stats = (globalThis as Record<string, any>).ecpLlm;
  Object.assign(stats, { inARow: 0, openUntil: 0 });
  process.env.AI_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'test';
  globalThis.fetch = (async () => { throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); }) as typeof fetch;
  try {
    for (let i = 0; i < 5; i++) { const r = await generate('s', {}, {}, { timeout: 1000 }); assert.equal('error' in r && r.error, 'it timed out'); }
    assert.equal(llmHealth().paused, false);
    for (let i = 0; i < 3; i++) await generate('s', {}, {});
    assert.equal(llmHealth().paused, true, 'a timeout at the normal wait still counts');
  } finally {
    globalThis.fetch = real;
    process.env.GROQ_API_KEY = '';
    delete process.env.AI_PROVIDER;
    Object.assign(stats, { inARow: 0, openUntil: 0 });
  }
});

test('a project with a sheet not yet published cannot be closed', async () => {
  // Last: it ends every comment of the project.
  await approved('Closing the project');
  const s = await sheet();
  await dbo.query(`update comments set status = 'WITHDRAWN' where project_id = $1 and status <> all(array['CLOSED','REJECTED','DUPLICATE','WITHDRAWN','SUPERSEDED'])`, [at.sub]);
  await fails(409, P.changeProject(as.pm, at.sub, { action: 'CLOSE', reason: 'All work delivered' }), /not published yet. Publish or withdraw/);
  // A project closed before this rule existed: its sheets are no longer offered as work, because nobody can act on them.
  await crsAct(as.reviewer, s, 'SUBMIT');
  const sheets = await total('reviewer', 'Resolution sheets to review');
  assert.ok(sheets > 0);
  await dbo.query(`update projects set status = 'CLOSED' where id = $1`, [at.sub]);
  assert.equal(await total('reviewer', 'Resolution sheets to review'), 0);
  await dbo.query(`update projects set status = 'ACTIVE' where id = $1`, [at.sub]);
  for (const x of await q(dbo, `select id from crs where project_id = $1 and status in ('DRAFT','REVIEW','APPROVED')`, [at.sub])) await crsAct(as.reviewer, x.id, 'WITHDRAW');
  assert.equal(await sheetStatus(s), 'WITHDRAWN');
  await P.changeProject(as.pm, at.sub, { action: 'CLOSE', reason: 'All work delivered' });
});
