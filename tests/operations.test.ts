// Configurable rules, limits on single documents, scanned files, waiting uploads, reminders, alerts and workers.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { as, at, dbo, fails, one, pool, q, reads, start, stop, tx } from './harness.ts';

const C = await import('../lib/comments.ts');
const A = await import('../lib/ai.ts');
const J = await import('../lib/jobs.ts');
const M = await import('../lib/monitor.ts');
const P = await import('../lib/projects.ts');
const R = await import('../lib/references.ts');
const N = await import('../lib/notify.ts');
const { can, setAdminPermissions } = await import('../lib/permissions.ts');
const { loadComment } = await import('../lib/access.ts');
const { generateCrs, getCrs, listCrs } = await import('../lib/crs.ts');
const { commitImport, previewImport } = await import('../lib/import.ts');
const { previewRegister, commitRegister } = await import('../lib/register.ts');
const { evidenceFile, store } = await import('../lib/files.ts');
const evidenceBytes = async (...a: Parameters<typeof evidenceFile>) => Buffer.from(await new Response((await evidenceFile(...a)).stream as BodyInit).arrayBuffer());
const { refuseViruses, scanBytes } = await import('../lib/scan.ts');
const { readPages } = await import('../lib/pdf.ts');
const { apiFigures, recordCall } = await import('../lib/metrics.ts');
const { login, userForToken } = await import('../lib/auth.ts');
const { workQueue } = await import('../lib/work.ts');
const { projectReport } = await import('../lib/report.ts');
const { ENDED, closureChecks } = await import('../lib/workflow.ts');
const { reindex, setup } = await import('../db/setup.ts');

before(start);
after(stop);

let n = 0;
const words = ['busbar', 'relay', 'cable', 'earthing', 'trench', 'panel', 'breaker', 'feeder'];
const create = async (s: string, i = {}) => (await C.createComment(as.reviewer, { revisionId: at.revB, text: `${s}, case ${++n} ${words[n % 8]} ${Math.random().toString(36).slice(2)}`, discipline: 'Electrical', confirmDuplicate: true, ...i })).id as number;
const go = (who: string, id: number, a: string, i = {}) => C.act(as[who], id, a, i);
const load = async (who: string, id: number) => (await loadComment(reads(as[who].user), as[who].user, id)).c;
const status = async (id: number) => (await one(dbo, 'select status from comments where id = $1', [id]))!.status;
const drain = async () => { for (let i = 0; i < 50; i++) if (!(await J.runNextJob())) return; };
const file = (name: string) => ({ name, key: `${name}-${Math.random()}`, size: 10, sha256: 'x' });
const run = (who: string, sql: string, params: unknown[] = []) => tx(as[who].user, (db) => q(db, sql, params));

async function drafted(s: string) {
  const id = await create(s);
  await go('pm', id, 'ASSIGN', { responsibleId: as.engineer.user.id });
  await go('engineer', id, 'START_REVIEW');
  await go('engineer', id, 'CLASSIFY', { category: 'Electrical', severity: 'MAJOR', priority: 'HIGH' });
  await go('engineer', id, 'SAVE_RESPONSE', { body: 'The rating will be corrected as per the study.' });
  await go('engineer', id, 'TO_EVIDENCE', { reason: 'Nothing to clarify or decide' });
  return id;
}
/** A new document with one current, approved revision. */
async function newDocument(number: string) {
  const id = (await one(dbo, `insert into documents (project_id, number, title, doc_type, discipline, created_by) values (${at.sub}, $1, $1, 'Report', 'Electrical', ${as.pm.user.id}) returning id`, [number]))!.id as number;
  const rev = (await one(dbo, `insert into revisions (document_id, rev, approval_status, created_by) values (${id}, 'A', 'APPROVED', ${as.pm.user.id}) returning id`))!.id as number;
  return { id, rev };
}
async function addReference(name: string, body: Buffer | string, rev: number) {
  const key = `${name}-${Math.random()}`;
  writeFileSync(path.join(process.env.STORAGE_DIR!, key), body);
  await R.addReference(as.pm, rev, { name, key, size: body.length, sha256: 'x' });
  await drain();
  return (await one(dbo, 'select * from reference_files where storage_key = $1', [key]))!;
}
/** Replaces the network for one test and returns what would have left the server. */
async function withModel(reply: (body: any) => unknown, fn: (sent: any[]) => Promise<void>) {
  const real = globalThis.fetch, sent: any[] = [];
  process.env.AI_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'test';
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push(body);
    return Response.json({ model: body.model, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply(body)) } }] });
  }) as typeof fetch;
  try { await fn(sent); } finally { globalThis.fetch = real; process.env.GROQ_API_KEY = ''; }
}

// ---------- 9.4 Closure conditions

test('closure conditions: a project can do without evidence, reference and CRS, but never without the rest', async () => {
  const off = { projectId: at.sub, evidence: false, reference: false, crs: false, reason: 'Agreed with the customer' };
  for (const who of ['pm', 'reviewer', 'engineer', 'platform']) await fails(403, P.setClosureRules(as[who], off));
  await fails(400, P.setClosureRules(as.admin, { ...off, reason: '' }));
  await fails(404, P.setClosureRules(as.admin, { ...off, projectId: 999999 }));
  // The database checks the role too.
  await assert.rejects(run('pm', `select set_closure_rules(null, ${at.sub}, '{"evidence": false, "reference": false, "crs": false}')`), /only an administrator/);
  await assert.rejects(run('admin', `select set_closure_rules(null, ${at.sub}, '{"evidence": false}')`), /check constraint/);

  const id = await drafted('Closed under lighter rules');
  await fails(409, go('engineer', id, 'SUBMIT_APPROVAL'), /evidence/i);
  await P.setClosureRules(as.admin, off);
  await go('engineer', id, 'SUBMIT_APPROVAL');
  await go('reviewer', id, 'APPROVE');
  // What can never be switched off.
  const bare = closureChecks({ approvedResponseId: null, evidenceRequired: false, referenceRequired: false, crsRequired: false, approvedEvidence: 0, openMandatoryActions: 1, openClarifications: 1, crsCovers: false } as never, { authorized: false, reason: '', governingRef: '' });
  assert.equal(bare.filter((x) => !x.ok).length, 5);
  await fails(409, go('reviewer', id, 'CLOSE', { reason: 'short' }), /closure reason/);
  await fails(403, go('engineer', id, 'CLOSE', { reason: 'Accepted without a sheet' }));
  await go('reviewer', id, 'CLOSE', { reason: 'Accepted without a sheet' });
  assert.equal(await status(id), 'CLOSED');
  assert.equal((await one(dbo, 'select governing_ref from closures where comment_id = $1', [id]))!.governing_ref, 'Not required');
  const log = (await one(dbo, `select old_value, new_value from audit_log where action = 'SET_CLOSURE_RULES' order by id desc limit 1`))!;
  assert.deepEqual(log.new_value, { rules: { evidence: false, reference: false, crs: false }, reason: 'Agreed with the customer' });

  // Back to the customer's rules; then the customer's own are changed.
  const open = await drafted('Closed under the normal rules');
  await P.setClosureRules(as.admin, { projectId: at.sub, inherit: true, reason: 'Back to normal' });
  await fails(409, go('engineer', open, 'SUBMIT_APPROVAL'), /evidence/i);
  const customer = (await one(dbo, 'select customer_id from projects where id = $1', [at.sub]))!.customer_id;
  await P.setClosureRules(as.admin, { customerId: customer, evidence: false, reference: true, crs: true, reason: 'All its projects' });
  await go('engineer', open, 'SUBMIT_APPROVAL');
  await go('reviewer', open, 'APPROVE');
  await fails(409, go('reviewer', open, 'CLOSE', { reason: 'Accepted by everyone' }), /governing document.*CRS/s);
  await P.setClosureRules(as.admin, { customerId: customer, evidence: true, reference: true, crs: true, reason: 'Back to normal' });
});

test('customers are added by administrators only, once', async () => {
  await fails(403, P.addCustomer(as.pm, { name: 'New customer' }));
  await assert.rejects(run('pm', `select create_customer('x')`), /only an administrator/);
  await P.addCustomer(as.admin, { name: 'New customer' });
  for (const name of ['New customer', 'NEW customer']) await fails(409, P.addCustomer(as.admin, { name }), /customer with this name already exists/);
});

test('a project, document number or revision cannot be registered twice with other capitals, by hand or by a register', async () => {
  const pid = Number(((await P.createProject(as.pm, { code: 'T-CASE', name: 'Capitals', customerId: 1 })) as { redirect: string }).redirect.split('/').pop());
  await P.saveMember(as.admin, { projectId: pid, userId: as.reviewer.user.id });
  for (const code of ['T-CASE', 't-case']) await fails(409, P.createProject(as.pm, { code, name: 'Capitals', customerId: 1 }), /project with this code already exists/);
  const doc = (number: string) => P.createDocument(as.pm, pid, { number, rev: 'A', title: 'Pit', docType: 'Drawing', discipline: 'Electrical' });
  await doc('Case-1');
  const d = (await one(dbo, `select id from documents where project_id = ${pid}`))!.id as number;
  for (const again of ['Case-1', 'CASE-1', ' case-1 ']) await fails(409, doc(again), /document with this number already exists/);
  for (const again of ['A', 'a']) await fails(409, P.createRevision(as.pm, d, { rev: again }), /revision already exists/);
  assert.deepEqual(await q(dbo, `select rev, status from revisions where document_id = ${d}`), [{ rev: 'A', status: 'CURRENT' }], 'nothing is superseded by the refused one');
  await P.createRevision(as.pm, d, { rev: 'B' });
  await fails(409, P.createRevision(as.pm, d, { rev: 'b' }), /revision already exists/);
  // The register cannot see a limited document, so only the database can refuse the second one.
  await P.setDocumentAccess(as.pm, d, { securityClass: 'INTERNAL', limited: true });
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('x');
  ws.addRows([['Document Number', 'Title', 'Type', 'Discipline', 'Revision'], ['CASE-1', 'Pit', 'Drawing', 'Electrical', 'A']]);
  const book = Buffer.from(await wb.xlsx.writeBuffer());
  await fails(409, commitRegister(as.reviewer, pid, 'r.xlsx', book, [2]), /registered already.*limited/);
  assert.equal((await one(dbo, `select count(*)::int as n from documents where project_id = ${pid}`))!.n, 1);
});

// ---------- 4.3 Administrator permissions

test('administrator permissions: set by the platform administrator, applied at once, never approval or closing', async () => {
  await fails(403, P.saveAdminPermissions(as.admin, { read: true, create: true, edit: true }));
  await assert.rejects(async () => {
    const r = await tx(as.admin.user, (db) => db.query(`update settings set value = '{"read": true, "create": true, "edit": true}', updated_by = ${as.admin.user.id} where key = 'admin_permissions'`));
    if (r.rowCount === 0) throw new Error('nothing changed');
  }, /nothing changed/, 'an administrator cannot widen their own rights in the database either');
  await fails(400, P.saveAdminPermissions(as.platform, { read: false, create: true, edit: false }));

  const id = await create('Seen by the administrator');
  assert.equal((await load('admin', id)).id, id);
  await fails(403, C.createComment(as.admin, { revisionId: at.revB, text: 'Written by an administrator', discipline: 'Electrical' }));
  await P.saveAdminPermissions(as.platform, { read: true, create: true, edit: true });
  await C.createComment(as.admin, { revisionId: at.revB, text: 'Written by an administrator', discipline: 'Electrical', confirmDuplicate: true });
  await go('admin', id, 'ASSIGN', { responsibleId: as.engineer.user.id });
  for (const p of ['comment.approve', 'comment.close', 'comment.reopen', 'decision.approve', 'crs.approve', 'knowledge.review'] as const) assert.equal(can('ADMIN', p, { can_approve: true, can_close: true }), false, p);

  // Reading off: nothing is visible, in the app or with raw SQL. Their own administration still works.
  await P.saveAdminPermissions(as.platform, { read: false, create: false, edit: false });
  await fails(404, load('admin', id));
  assert.equal((await run('admin', 'select 1 from comments')).length, 0);
  assert.equal((await run('admin', 'select 1 from documents')).length, 0);
  assert.equal((await P.adminData(as.admin.user)).users.length > 5, true);
  // Each request reads the setting, so another server process follows too.
  setAdminPermissions({ read: true, create: true, edit: true });
  const token = await login('admin@demo.test', process.env.DEMO_PASSWORD!);
  await userForToken(token);
  assert.equal(can('ADMIN', 'project.read'), false);
  await P.saveAdminPermissions(as.platform, { read: true, create: false, edit: false });
  assert.equal(can('ADMIN', 'project.read'), true);
});

// ---------- 8.2, 10.4, 12.3 Limits on single documents

test('a limited document is invisible everywhere to people who are not on its list', async () => {
  const d = await newDocument('NG-SEC-01');
  const id = await create('Protection settings of the bay controller are not stated', { revisionId: d.rev });
  await go('pm', id, 'ASSIGN', { responsibleId: as.engineer2.user.id });
  await go('engineer2', id, 'START_REVIEW');
  await go('engineer2', id, 'CLASSIFY', { category: 'Electrical', severity: 'MAJOR', priority: 'HIGH' });
  await go('engineer2', id, 'SAVE_RESPONSE', { body: 'The protection settings are stated in the study.' });
  await go('engineer2', id, 'TO_EVIDENCE', { reason: 'Nothing to clarify or decide' });
  await C.addEvidence(as.engineer2, id, { evidenceType: 'Calculation' }, file('secret.pdf'));
  await go('engineer2', id, 'SUBMIT_APPROVAL');
  await go('reviewer', id, 'APPROVE');
  const ref = await addReference('secret.txt', 'The bay controller protection settings are 120 A pick-up and 0.3 s delay for the feeder bays of this substation.', d.rev);
  assert.equal(ref.status, 'READY');
  const sheet = (await generateCrs(as.reviewer, { revisionId: d.rev })).id;
  await dbo.query(`insert into knowledge (comment_id, project_id, revision_id, discipline, problem, resolution, governing_ref) values (${id}, ${at.sub}, ${d.rev}, 'Electrical', 'Settings missing', 'Stated in the study', '-')`);
  const twin = await create('Protection settings of the bay controller are missing in the diagram');
  assert.ok((await R.retrievePassages(as.engineer.user, await load('engineer', twin), 4, 0.3)).some((x) => /120 A/.test(x.body)), 'a source for other comments while it is open to all');

  const only = { securityClass: 'CONFIDENTIAL', limited: true, [`user-${as.engineer2.user.id}`]: true, [`user-${as.reviewer.user.id}`]: true };
  for (const who of ['engineer', 'reviewer', 'admin']) await fails(403, P.setDocumentAccess(as[who], d.id, only));
  await fails(404, P.setDocumentAccess(as.outsider, d.id, only));
  await fails(409, P.setDocumentAccess(as.pm, d.id, { ...only, [`user-${as.engineer2.user.id}`]: false }), /Second Engineer has open work/);
  await assert.rejects(run('engineer', `update documents set limited = true where id = ${d.id}`), /only a project manager/);
  await P.setDocumentAccess(as.pm, d.id, only);

  // Listed people, the project's managers and its auditors see it.
  for (const who of ['engineer2', 'reviewer', 'pm', 'auditor']) assert.equal((await load(who, id)).id, id, who);
  // Everyone else in the project sees no trace of it, with raw SQL either.
  for (const who of ['engineer', 'customer', 'admin']) {
    await fails(404, load(who, id));
    for (const [table, column, value] of [['documents', 'id', d.id], ['revisions', 'document_id', d.id], ['comments', 'document_id', d.id], ['responses', 'comment_id', id], ['evidence', 'comment_id', id], ['status_history', 'comment_id', id], ['crs', 'revision_id', d.rev], ['knowledge', 'revision_id', d.rev], ['reference_files', 'revision_id', d.rev], ['document_access', 'document_id', d.id]] as const) {
      assert.equal((await run(who, `select 1 from ${table} where ${column} = ${value}`)).length, 0, `${table} as ${who}`);
    }
    assert.equal((await run(who, `select 1 from reference_chunks where file_id = ${ref.id}`)).length, 0);
  }
  assert.ok((await C.listComments(as.engineer.user, {}, 5000)).every((r) => r.id !== id));
  assert.ok((await P.commentableRevisions(as.engineer.user)).every((r) => r.id !== d.rev));
  assert.ok((await listCrs(as.engineer.user)).every((r) => r.id !== sheet));
  await fails(404, getCrs(as.engineer.user, sheet));
  assert.ok((await workQueue(as.engineer.user)).every((g) => g.items.every((i) => i.href !== `/comments/${id}`)));
  await fails(404, go('engineer', id, 'SAVE_RESPONSE', { body: 'Guessing the number of a comment' }));
  await fails(404, C.createComment(as.engineer, { revisionId: d.rev, text: 'A comment on a hidden document', discipline: 'Electrical' }));
  await dbo.query(`insert into notifications (user_id, project_id, comment_id, link, message, created_by) values (${as.engineer.user.id}, ${at.sub}, ${id}, '/x', 'hidden', ${as.pm.user.id})`);
  assert.ok((await N.listNotifications(as.engineer.user)).every((x) => x.message !== 'hidden'));
  // The audit trail: the administrator does not read about it, the auditor does.
  const about = `select 1 from audit_log where (entity = 'comment' and entity_id = ${id}) or (entity = 'document' and entity_id = ${d.id}) or (entity = 'crs' and entity_id = ${sheet}) or (entity = 'reference' and entity_id = ${ref.id}) or new_value->>'comment_id' = '${id}'`;
  assert.equal((await run('admin', about)).length, 0);
  assert.ok((await run('auditor', about)).length > 3);

  // Its work goes only to people who can open it.
  await fails(409, go('pm', id, 'ASSIGN', { responsibleId: as.engineer.user.id }), /not on its list/);
  const open = await create('A second comment on the limited document', { revisionId: d.rev });
  await go('pm', open, 'ASSIGN', { responsibleId: as.engineer2.user.id });
  await go('engineer2', open, 'START_REVIEW');
  await go('engineer2', open, 'CLASSIFY', { category: 'Electrical', severity: 'MAJOR', priority: 'HIGH' });
  await go('engineer2', open, 'SAVE_RESPONSE', { body: 'The settings will be checked on site.' });
  await go('engineer2', open, 'TO_ACTION', { reason: 'Work is needed' });
  const action = { description: 'Check the settings on site', dueDate: '2027-01-10' };
  await fails(409, go('engineer2', open, 'ADD_ACTION', { ...action, assigneeId: as.engineer.user.id }), /not on its list/);
  await go('engineer2', open, 'ADD_ACTION', { ...action, assigneeId: as.engineer2.user.id });
  assert.ok((await C.commentDetail(as.pm.user, id)).members.every((m) => m.id !== as.engineer.user.id));

  // The AI: never a source for another document's comments, even for someone who may open it. Its own comments may use it.
  const own = (who: string, c: number) => load(who, c).then((x) => R.retrievePassages(as[who].user, x, 4, 0.3));
  assert.ok((await own('engineer', twin)).every((x) => !/120 A/.test(x.body)));
  assert.ok((await own('engineer2', twin)).every((x) => !/120 A/.test(x.body)));
  assert.ok((await own('engineer2', id)).some((x) => /120 A/.test(x.body)));
  assert.ok((await A.relatedComments(as.engineer.user, await load('engineer', twin))).every((x) => x.id !== id));

  // The register may not be used to reach it.
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('x');
  ws.addRow(['Document Number', 'Title', 'Type', 'Discipline', 'Revision', 'Security Classification']);
  ws.addRow(['NG-SEC-02', 'New', 'Report', 'Electrical', 'A', 'restricted']);
  ws.addRow(['NG-SEC-03', 'New', 'Report', 'Electrical', 'A', 'top secret']);
  const book = Buffer.from(await wb.xlsx.writeBuffer());
  const p = await previewRegister(as.pm, at.sub, book);
  assert.deepEqual(p.rows.map((r) => r.change), ['NEW_DOCUMENT', 'ERROR']);
  await commitRegister(as.pm, at.sub, 'r.xlsx', book, [2]);
  assert.equal((await one(dbo, `select security_class from documents where number = 'NG-SEC-02'`))!.security_class, 'RESTRICTED');

  // Leaving the project ends the access, and coming back does not restore it.
  await P.setDocumentAccess(as.pm, d.id, { ...only, [`user-${as.engineer.user.id}`]: true });
  assert.equal((await load('engineer', id)).id, id);
  // (2) Not while they still own work there: it would be nobody's.
  await fails(409, P.saveMember(as.admin, { projectId: at.sub, userId: as.engineer.user.id, remove: true }), /open work on \d+ comments? in this project\. Reassign it first/);
  const owned = await q(dbo, `update comments set responsible_id = null where project_id = $1 and responsible_id = $2 and status <> all ($3) returning id`, [at.sub, as.engineer.user.id, ENDED]);
  const acts = await q(dbo, `update actions a set assignee_id = $3 from comments c where c.id = a.comment_id and c.project_id = $1 and a.assignee_id = $2 and a.state = 'OPEN' returning a.id`, [at.sub, as.engineer.user.id, as.pm.user.id]);
  await P.saveMember(as.admin, { projectId: at.sub, userId: as.engineer.user.id, remove: true });
  await P.saveMember(as.admin, { projectId: at.sub, userId: as.engineer.user.id });
  await fails(404, load('engineer', id));
  await dbo.query('update comments set responsible_id = $2 where id = any ($1)', [owned.map((o) => o.id), as.engineer.user.id]);
  await dbo.query('update actions set assignee_id = $2 where id = any ($1)', [acts.map((o) => o.id), as.engineer.user.id]);
  // Opening it again.
  await P.setDocumentAccess(as.pm, d.id, { securityClass: 'INTERNAL', limited: false });
  assert.equal((await load('engineer', id)).id, id);
  assert.equal((await one(dbo, `select count(*)::int as n from audit_log where entity = 'document' and entity_id = ${d.id} and action = 'SET_ACCESS'`))!.n, 3);
});

test('a restricted document never reaches a language model, and is no source for others', async () => {
  const d = await newDocument('NG-RES-01');
  await addReference('res.txt', 'The auxiliary transformer of the restricted bay is rated 400 kVA with an impedance of 4 percent at the 11 kV side.', d.rev);
  const id = await create('Rating of the auxiliary transformer of the bay is not stated', { revisionId: d.rev });
  const other = await create('Rating of the auxiliary transformer is missing');
  await go('pm', id, 'ASSIGN', { responsibleId: as.engineer.user.id });
  const reply = () => ({ same_issue: [], draft: 'The rating is 400 kVA [D1].', conflicts: [], summary: 'A summary.', category: 'Electrical', severity: 'MAJOR', priority: 'HIGH' });
  await withModel(reply, async (sent) => {
    await A.runAi(as.engineer, id, { kind: 'SUMMARIZE' });
    assert.ok(sent.length > 0, 'an ordinary document may be sent');
  });
  await P.setDocumentAccess(as.pm, d.id, { securityClass: 'RESTRICTED', limited: false });
  await withModel(reply, async (sent) => {
    for (const kind of ['CLASSIFY', 'SIMILAR', 'DRAFT', 'SUMMARIZE', 'RELATED']) {
      const r = await A.runAi(as.engineer, id, { kind });
      if (kind === 'DRAFT' || kind === 'SUMMARIZE') assert.match(JSON.stringify((await one(dbo, 'select output from ai_records where id = $1', [r.id]))!.output), /restricted, so nothing was sent/);
    }
    assert.equal(sent.length, 0, 'nothing left the server');
  });
  assert.ok((await R.retrievePassages(as.engineer.user, await load('engineer', other), 4, 0.25)).every((x) => !/400 kVA/.test(x.body)));
});

// ---------- Table 5

test('comment type, package and security class are in lists and exports', async () => {
  const id = await create('Type is shown', { commentType: 'Technical', packageSystem: 'Switchgear' });
  const row = (await C.listComments(as.engineer.user, {}, 5000)).find((r) => r.id === id)!;
  assert.deepEqual([row.comment_type, row.package_system, row.security_class], ['Technical', 'Switchgear', 'INTERNAL']);
});

// ---------- Figure 6: reminders

test('reminders: once before the due date, once when it has passed, again for a new date', async () => {
  await dbo.query(`update comments set due_date = null; update actions set due_date = null where state = 'OPEN'; delete from notifications; delete from reminders`);
  const mine = async () => (await N.listNotifications(as.engineer.user)).map((x) => `${x.sender}: ${x.message}`);
  const id = await create('Due soon');
  await go('pm', id, 'ASSIGN', { responsibleId: as.engineer.user.id });
  const nobody = await create('Due soon, nobody responsible');
  const done = await create('Ended');
  await go('reviewer', done, 'MARK_WITHDRAWN', { reason: 'The customer withdrew it' });
  await dbo.query(`delete from notifications`);
  await dbo.query(`update comments set due_date = current_date + 2 where id = any($1)`, [[id, nobody, done]]);
  const both = await Promise.all([N.sendReminders(), N.sendReminders()]); // two workers at once
  assert.equal(both[0] + both[1], 2, 'the engineer, and the project manager for the one without');
  assert.equal(await N.sendReminders(), 0, 'never twice');
  assert.equal((await mine()).length, 1);
  assert.match((await mine())[0], /^System: CMT-\d+: is due \d{4}-\d\d-\d\d$/);
  assert.ok((await N.listNotifications(as.pm.user)).some((x) => x.link === `/comments/${nobody}`));
  await dbo.query(`update comments set due_date = current_date - 1 where id = $1`, [id]);
  assert.equal(await N.sendReminders(), 1);
  assert.match((await mine())[0], /was due .* and is overdue/);
  await dbo.query(`update comments set due_date = current_date where id = $1`, [id]);
  assert.equal(await N.sendReminders(), 1);
  assert.match((await mine())[0], /is due today/);
  await dbo.query(`update comments set due_date = current_date + 10 where id = $1`, [id]);
  assert.equal(await N.sendReminders(), 0, 'too early');
  process.env.REMIND_DAYS = '14';
  assert.equal(await N.sendReminders(), 1);
  process.env.REMIND_DAYS = '';
  // Nothing about a closed project, or to someone who left it.
  await dbo.query(`update comments set due_date = current_date + 1 where id = $1`, [id]);
  await dbo.query(`update projects set status = 'CLOSED' where id = ${at.sub}`);
  assert.equal(await N.sendReminders(), 0);
  await dbo.query(`update projects set status = 'ACTIVE' where id = ${at.sub}`);
  assert.equal(await N.sendReminders(), 1);
  await assert.rejects(run('engineer', 'select * from reminders'), /permission denied/);
});

// ---------- 16.1 Figures and alerts

test('alerts open once, stay while the problem lasts, and close by themselves', async () => {
  const quiet = { total: 0, errors: 0, refused: 0, p50: 10, p95: 100, recent: 50, recentErrors: 0 };
  assert.deepEqual(M.processAlerts(quiet, 20, false, 0), []);
  assert.deepEqual(M.processAlerts({ ...quiet, p95: 2500, recentErrors: 3 }, 90, true, 5).map((x) => x.kind), ['API_SLOW', 'API_ERRORS', 'CPU_HIGH', 'POOL_FULL', 'LLM_PAUSED']);
  assert.deepEqual(M.processAlerts({ ...quiet, p95: 9000, recent: 5 }, null, false, 0), [], 'a few slow calls are not a trend');
  const none = { jobs_dead: 0, oldest_job_seconds: 0, reference_files_failed: 0, uploads_waiting: 0, connections: 10, max_connections: 100, backup_hours: null };
  assert.deepEqual(M.sharedAlerts(none), []);
  assert.deepEqual(M.sharedAlerts({ jobs_dead: 1, oldest_job_seconds: 400, reference_files_failed: 1, uploads_waiting: 1, connections: 90, max_connections: 100, backup_hours: 50, audit_unarchived_hours: 48, audit_archives_bad: 1 }).map((x) => x.kind),
    ['JOBS_FAILED', 'JOBS_LATE', 'REFERENCES_FAILED', 'UPLOADS_WAITING', 'CONNECTIONS_HIGH', 'BACKUP_LATE', 'AUDIT_ARCHIVE_LATE', 'AUDIT_ARCHIVE_BAD']);

  const cpu = { kind: 'CPU_HIGH', message: 'a' };
  assert.deepEqual((await M.syncAlerts('t1', [cpu])).map((x) => x.kind), ['CPU_HIGH']);
  assert.deepEqual(await M.syncAlerts('t1', [{ ...cpu, message: 'b' }]), [], 'the same alert is not announced again');
  assert.equal((await M.syncAlerts('t2', [cpu])).length, 1, 'another server has its own');
  assert.equal(await M.openAlerts(as.admin.user), 2);
  assert.ok((await M.listAlerts(as.platform.user)).some((a) => a.message === 'b' && !a.closed_at));
  await fails(403, M.listAlerts(as.engineer.user));
  assert.equal((await run('engineer', 'select 1 from alerts')).length, 0);
  assert.equal((await run('admin', `update alerts set closed_at = now() returning 1`)).length, 0, 'nobody closes one by hand');
  await M.syncAlerts('t1', []);
  assert.equal(await M.openAlerts(as.admin.user), 1);
  assert.equal((await M.syncAlerts('t1', [cpu])).length, 1, 'back again: a new alert');
  // A server that is gone does not leave its alerts open.
  await dbo.query(`update alerts set last_at = now() - interval '11 minutes' where source = 't2'`);
  await M.syncAlerts('t1', []);
  assert.equal(await M.openAlerts(as.admin.user), 0);
});

test('alerts are announced to the webhook, with figures and no records; without a database once', async () => {
  const real = globalThis.fetch, sent: string[] = [], err = console.error;
  process.env.ALERT_WEBHOOK_URL = 'http://127.0.0.1:9/alerts';
  globalThis.fetch = (async (_u: string, i: RequestInit) => { sent.push(JSON.parse(String(i.body)).text); return new Response('ok'); }) as typeof fetch;
  console.error = () => {};
  try {
    const id = (await one(dbo, `insert into jobs (kind, target_id, created_by, status, attempts) values ('EMBED_COMMENT', 1, ${as.pm.user.id}, 'DEAD', 8) returning id`))!.id;
    await M.check(true);
    await M.check(true);
    assert.deepEqual(sent, ['1 background job has failed for good. Try again from the status page.']);
    await dbo.query('delete from jobs where id = $1', [id]);
    await M.check(true);
    assert.equal(await M.openAlerts(as.admin.user), 0);
    const query = pool.query;
    (pool as any).query = async () => { throw new Error('connection refused'); };
    try { await M.check(true); await M.check(true); } finally { pool.query = query; }
    assert.equal(sent.length, 2);
    assert.match(sent[1], /cannot use the database: connection refused/);
  } finally { globalThis.fetch = real; console.error = err; delete process.env.ALERT_WEBHOOK_URL; }
});

test('the status page has processor, connection and backup figures', async () => {
  recordCall(50, 200);
  recordCall(60, 500);
  assert.ok(apiFigures().recentErrors >= 1);
  assert.equal(apiFigures(0).recent, 0, 'only the window that was asked for');
  const s = await P.systemStatus(as.platform.user);
  assert.ok(s.shared.connections > 0 && s.shared.max_connections >= s.shared.connections);
  assert.ok('open' in s.pool && s.cpu !== undefined);
  assert.equal(s.shared.backup_hours, null);
  await dbo.query(`insert into settings (key, value, updated_at) values ('last_backup', '"x"', now() - interval '50 hours')`);
  assert.equal((await M.workerCounts()).backup_hours, 50);
  await dbo.query(`delete from settings where key = 'last_backup'`);
  await fails(403, P.systemStatus(as.engineer.user));
});

// ---------- 16.2 Grounding beside the acceptance rate

test('the dashboard counts drafts that stated unsupported values or found no source', async () => {
  await dbo.query('delete from ai_records');
  const id = await create('Counted on the dashboard');
  const add = (output: unknown, decision: string | null, code: string | null = null) => dbo.query(`insert into ai_records (comment_id, kind, output, model, reason, prompt_version, requested_by, decision, reject_code) values ($1, 'DRAFT', $2, 'm', 'r', 'v', $3, $4, $5)`, [id, JSON.stringify(output), as.engineer.user.id, decision, code]);
  await add({ text: 'a', warnings: [] }, 'ACCEPTED');
  await add({ text: 'b', warnings: ['Values not found in the comment or the sources: 9 kA. Check them.'] }, 'REJECTED', 'FACTUAL_ERROR');
  await add({ text: 'c', warnings: ['A draft was discarded because it did not cite a source.'] }, 'MODIFIED');
  await add({ text: '', insufficient: true, warnings: [] }, null);
  const d = (await P.dashboard(as.engineer.user)).drafts!;
  assert.deepEqual({ ...d }, { drafts: 4, insufficient: 1, written: 3, unsupported: 1, discarded: 1, accepted: 2, decided: 3, factual: 1 });
  assert.equal((await P.dashboard(as.customer.user)).drafts, undefined);
  assert.equal((await P.dashboard(as.outsider.user)).drafts!.drafts, 0);
});

// ---------- Table 16: search data

test('retired knowledge and removed reference documents lose their vectors, and reindexing does not bring them back', async () => {
  const k = (await one(dbo, `select id from knowledge where state <> 'RETIRED' and embedding is not null limit 1`))!.id;
  await P.setKnowledgeState(as.reviewer, k, { state: 'RETIRED', reason: 'No longer correct' });
  const left = () => one(dbo, 'select embedding, embedding_model, problem from knowledge where id = $1', [k]);
  assert.deepEqual([(await left())!.embedding, (await left())!.embedding_model], [null, null]);
  assert.ok((await left())!.problem, 'the record itself stays');
  const d = await newDocument('NG-GONE-01');
  const f = await addReference('gone.txt', 'A specification that will be removed from the sources of the assistant later on in this test.', d.rev);
  const vectors = async () => (await one(dbo, 'select count(embedding)::int as n, count(*)::int as chunks from reference_chunks where file_id = $1', [f.id]))!;
  assert.ok((await vectors()).n > 0);
  await R.removeReference(as.pm, f.id);
  assert.equal((await vectors()).n, 0);
  assert.ok((await vectors()).chunks > 0);
  const c = new pg.Client({ connectionString: Object.assign(new URL(process.env.DATABASE_OWNER_URL!), { pathname: '/ecp_test' }).href });
  await c.connect();
  await reindex(c);
  await c.end();
  assert.equal((await left())!.embedding, null);
  assert.equal((await vectors()).n, 0);
});

// ---------- Table 10: a file that cannot be stored yet

test('evidence waits when the file store is down, does not count, and is stored later', async () => {
  const id = await drafted('Evidence while the store is down');
  const good = process.env.STORAGE_DIR, err = console.error;
  const blocked = path.join(mkdtempSync(path.join(tmpdir(), 'ecp-down-')), 'file');
  writeFileSync(blocked, 'not a folder');
  const pdf = new File([`%PDF-1.4\n${Math.random()}`], 'calc.pdf');
  process.env.STORAGE_DIR = blocked;
  console.error = () => {};
  try {
    await fails(503, store(pdf, ['pdf'], async () => assert.fail('nothing may be saved')), /could not be stored/);
    await store(pdf, ['pdf'], (f) => C.addEvidence(as.engineer, id, { evidenceType: 'Calculation' }, f), { canWait: true });
    const e = (await one(dbo, 'select * from evidence where comment_id = $1', [id]))!;
    assert.equal(e.upload_state, 'PENDING');
    await fails(409, go('engineer', id, 'SUBMIT_APPROVAL'), /evidence/i);
    assert.equal((await M.workerCounts()).uploads_waiting, 1);
    // Already readable, by those who may.
    const bytes = await evidenceBytes(as.engineer.user, await C.getEvidence(as.engineer.user, e.id));
    assert.match(bytes.toString(), /^%PDF-1.4/);
    assert.equal((await run('outsider', 'select 1 from pending_uploads')).length, 0);
    assert.equal((await run('customer', 'select 1 from pending_uploads')).length, 0);
    const failed = (await J.runNextJob(['STORE_FILE']))!;
    assert.equal(failed.status, 'QUEUED', 'tried again later');
    process.env.STORAGE_DIR = good;
    await dbo.query(`update jobs set run_at = now() where kind = 'STORE_FILE'`);
    assert.equal((await J.runNextJob(['STORE_FILE']))!.status, 'DONE');
    assert.equal((await one(dbo, 'select upload_state from evidence where id = $1', [e.id]))!.upload_state, 'STORED');
    assert.equal((await one(dbo, 'select count(*)::int as n from pending_uploads'))!.n, 0);
    assert.deepEqual(await evidenceBytes(as.engineer.user, await C.getEvidence(as.engineer.user, e.id)), bytes);
    await go('engineer', id, 'SUBMIT_APPROVAL');
    await go('reviewer', id, 'APPROVE');
    assert.equal(await status(id), 'CRS_PENDING');
  } finally { process.env.STORAGE_DIR = good; console.error = err; }
});

test('evidence still waiting is not approved with the response', async () => {
  const id = await drafted('One stored, one waiting');
  await C.addEvidence(as.engineer, id, { evidenceType: 'Calculation' }, file('stored.pdf'));
  await C.addEvidence(as.engineer, id, { evidenceType: 'Drawing' }, { ...file('waiting.pdf'), waiting: Buffer.from('%PDF-1.4') });
  await go('engineer', id, 'SUBMIT_APPROVAL');
  // (11) Approved now, it would stay unapproved for good and still be listed on the sheet.
  await fails(409, go('reviewer', id, 'APPROVE'), /Evidence E2 is still waiting for the file store/);
  await J.runNextJob(['STORE_FILE']);
  await go('reviewer', id, 'APPROVE');
  const rows = await q(dbo, `select upload_state, approval_status = 'APPROVED' as approved from evidence where comment_id = $1 order by id`, [id]);
  assert.deepEqual(rows.map((r) => [r.upload_state, r.approved]), [['STORED', true], ['STORED', true]]);
});

test('one evidence item can be rejected on its own: it no longer counts, stays on record, and is replaced by a new version', async () => {
  const id = await drafted('Two items, one wrong');
  await C.addEvidence(as.engineer, id, { evidenceType: 'Calculation' }, file('good.pdf'));
  await C.addEvidence(as.engineer, id, { evidenceType: 'Drawing' }, file('wrong.pdf'));
  const [good, wrong] = await q(dbo, 'select id from evidence where comment_id = $1 order by id', [id]);
  await fails(403, go('engineer', id, 'REJECT_EVIDENCE', { evidenceId: good.id, reason: 'It is not the right one' }));
  await go('engineer', id, 'SUBMIT_APPROVAL');
  await fails(400, go('reviewer', id, 'REJECT_EVIDENCE', { evidenceId: wrong.id, reason: '' }), /reason/i);
  await go('reviewer', id, 'REJECT_EVIDENCE', { evidenceId: wrong.id, reason: 'This is another drawing' });
  await fails(409, go('reviewer', id, 'REJECT_EVIDENCE', { evidenceId: wrong.id, reason: 'This is another drawing' }), /already/);
  const told = await one(dbo, `select message from notifications where user_id = ${as.engineer.user.id} and comment_id = $1 order by id desc limit 1`, [id]);
  assert.match(told!.message, /evidence E2 was rejected: This is another drawing/);
  await go('reviewer', id, 'APPROVE');
  const state = () => q(dbo, 'select approval_status, review_remark, superseded from evidence where comment_id = $1 order by id', [id]);
  assert.deepEqual((await state()).map((r) => r.approval_status), ['APPROVED', 'REJECTED']);
  // Rejecting the last approved item stops the closure, and the sheet does not list rejected items.
  await go('reviewer', id, 'REJECT_EVIDENCE', { evidenceId: good.id, reason: 'The wrong revision after all' });
  const f = await C.loadFacts(dbo, await load('reviewer', id));
  assert.deepEqual([f.currentEvidence, f.approvedEvidence], [0, 0]);
  const sheet = await getCrs(as.reviewer.user, (await generateCrs(as.reviewer, { revisionId: at.revB })).id);
  assert.equal(sheet.crs.snapshot.items.find((x: { id: number }) => x.id === id).evidence, null);
  await go('reviewer', id, 'RETURN', { reason: 'New evidence is needed' });
  assert.deepEqual((await state()).map((r) => r.approval_status), ['REJECTED', 'REJECTED']); // a return does not undo a rejection
  await go('engineer', id, 'SAVE_RESPONSE', { body: 'The rating will be corrected as per the study, again.' });
  await go('engineer', id, 'TO_EVIDENCE', { reason: 'Nothing to clarify or decide' });
  await fails(409, go('engineer', id, 'SUBMIT_APPROVAL'), /evidence/);
  await C.addEvidence(as.engineer, id, { evidenceType: 'Drawing', series: '2' }, file('right.pdf'));
  await go('engineer', id, 'SUBMIT_APPROVAL');
  assert.deepEqual((await state()).map((r) => [r.approval_status, r.superseded]), [['REJECTED', false], ['REJECTED', true], ['PENDING', false]]);
  await assert.rejects(dbo.query(`update evidence set approval_status = 'REJECTED' where id = (select max(id) from evidence)`), /check constraint/); // never without who and why
});

// ---------- 10.4 Virus scanning

/** Speaks clamd's INSTREAM protocol; `answer` gets the whole file. */
const scanner = async (answer: (file: Buffer) => string | null) => {
  const server = net.createServer((s) => {
    let buf: Buffer = Buffer.alloc(0);
    s.on('error', () => {});
    s.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      const head = Buffer.from('zINSTREAM\0');
      if (buf.length < head.length) return;
      assert.ok(buf.subarray(0, head.length).equals(head));
      const parts: Buffer[] = [];
      for (let i = head.length; i + 4 <= buf.length;) {
        const size = buf.readUInt32BE(i);
        if (size === 0) { const out = answer(Buffer.concat(parts)); if (out !== null) s.end(out); return; }
        if (i + 4 + size > buf.length) return;
        parts.push(buf.subarray(i + 4, i + 4 + size));
        i += 4 + size;
      }
    });
  });
  await new Promise<void>((y) => server.listen(0, '127.0.0.1', y));
  return { port: (server.address() as net.AddressInfo).port, close: () => new Promise((y) => server.close(y)) };
};

test('files are scanned for viruses, and refused while the scanner cannot be asked', async () => {
  const big = Buffer.alloc(300_000, 7);
  let got: Buffer | null = null;
  const s = await scanner((f) => { got = f; return f.includes('BAD') ? 'stream: Test-Signature FOUND\0' : 'stream: OK\0'; });
  assert.equal(await scanBytes(big, '127.0.0.1', s.port), null);
  assert.ok(got!.equals(big), 'the whole file was sent');
  assert.equal(await scanBytes(Buffer.from('a BAD file'), '127.0.0.1', s.port), 'Test-Signature');
  const odd = await scanner(() => 'INSTREAM size limit exceeded. ERROR\0');
  await assert.rejects(scanBytes(Buffer.from('x'), '127.0.0.1', odd.port), /size limit/);
  const silent = await scanner(() => null);
  await assert.rejects(scanBytes(Buffer.from('x'), '127.0.0.1', silent.port, 200), /did not answer/);
  const err = console.error;
  console.error = () => {};
  try {
    process.env.CLAMAV_HOST = '127.0.0.1';
    process.env.CLAMAV_PORT = String(s.port);
    await fails(400, refuseViruses(Buffer.from('a BAD file')), /virus/i);
    await fails(400, store(new File(['a BAD file'], 'a.txt'), ['txt'], async () => assert.fail('nothing may be saved')), /virus/i);
    assert.equal(await store(new File(['fine'], 'a.txt'), ['txt'], async (f) => f.name), 'a.txt');
    process.env.CLAMAV_PORT = String(odd.port);
    await fails(503, refuseViruses(Buffer.from('x')), /cannot be checked/);
    await s.close();
    process.env.CLAMAV_PORT = String(s.port);
    await fails(503, store(new File(['fine'], 'a.txt'), ['txt'], async () => assert.fail('nothing may be saved'), { canWait: true }), /cannot be checked/);
  } finally { console.error = err; process.env.CLAMAV_HOST = ''; delete process.env.CLAMAV_PORT; }
  await refuseViruses(Buffer.from('a BAD file')); // off without a host
  await Promise.all([odd.close(), silent.close()]);
});

// ---------- 15.3, ADR-003 Workers

test('a worker can be limited to some kinds of job, and refuses kinds it does not know', async () => {
  await drain();
  const id = await create('Two kinds of job');
  for (const kind of ['EMBED_COMMENT', 'INGEST_REFERENCE']) await dbo.query(`insert into jobs (kind, target_id, created_by) values ($1, $2, ${as.pm.user.id})`, [kind, kind === 'EMBED_COMMENT' ? id : 999999]);
  assert.equal(await J.runNextJob(['STORE_FILE']), null);
  assert.equal((await J.runNextJob(['EMBED_COMMENT', 'STORE_FILE']))!.kind, 'EMBED_COMMENT');
  assert.equal(await J.runNextJob(['EMBED_COMMENT']), null);
  assert.equal((await J.runNextJob())!.kind, 'INGEST_REFERENCE');
  process.env.JOB_KINDS = 'EMBED_COMMENT, EMBED_EVERYTHING';
  try { assert.throws(() => J.startWorker(), /unknown kinds: EMBED_EVERYTHING/); } finally { process.env.JOB_KINDS = ''; }
});

// ---------- 11.1, 19.1 Scanned documents

test('scanned PDFs are read on this server, marked as such, and never ticked by themselves', async () => {
  const scan = readFileSync(new URL('./scan.pdf', import.meta.url));
  const r = await readPages(scan);
  assert.equal(r.pages.length, 1);
  assert.deepEqual([r.scanned, r.unread], [[1], []]);
  const p = await previewImport(as.pm, at.sub, { kind: 'pdf', name: 'scan.pdf', bytes: scan, input: { revisionId: at.revB, discipline: 'Electrical' } });
  assert.match(p.notes.join(' '), /text recognition \(confidence \d+%\)/);
  assert.equal(p.rows.length, 3);
  assert.match(p.rows[0].text!, /breaking capacity of circuit breaker Q12 against the fault level of 31\.5 kA/);
  assert.ok(p.rows.every((x) => x.state === 'CHECK'));
  const done = await commitImport(as.pm, at.sub, { kind: 'pdf', name: 'scan.pdf', bytes: scan, input: { revisionId: at.revB, discipline: 'Electrical' } }, [p.rows[2].row]);
  assert.equal(done.imported, 1);
  assert.match((await one(dbo, 'select raw_text from comments order by id desc limit 1'))!.raw_text, /earthing conductor must be 120 mm/);

  const d = await newDocument('NG-SCAN-01');
  const f = await addReference('scan.pdf', scan, d.rev);
  assert.equal(f.status, 'READY');
  assert.match(f.message, /text recognition|scan/i);
  const id = await create('Which size must the earthing conductor have');
  assert.ok((await R.retrievePassages(as.engineer.user, await load('engineer', id), 4, 0.25)).some((x) => /earthing conductor must be 120/.test(x.body)));
});

// ---------- Table 2: escalation

test('overdue work goes to the project managers, once for each date and only while it is open', async () => {
  await dbo.query(`update comments set due_date = null; update actions set due_date = null where state = 'OPEN'; delete from notifications; delete from escalations`);
  const told = async (who: string) => (await N.listNotifications(as[who].user)).filter((x) => /escalated to you/.test(x.message));
  const late = async (id: number, days: number) => dbo.query('update comments set due_date = current_date - $2::int where id = $1', [id, days]);
  const id = await create('Overdue');
  await go('pm', id, 'ASSIGN', { responsibleId: as.engineer.user.id });
  const nobody = await create('Overdue, without an owner'), ended = await create('Overdue, but ended');
  await go('pm', ended, 'ASSIGN', { responsibleId: as.engineer.user.id });
  await go('reviewer', ended, 'MARK_WITHDRAWN', { reason: 'The customer withdrew it' });
  for (const x of [id, nobody, ended]) await late(x, 2);
  assert.equal(await N.escalateOverdue(), 0, 'not yet: three days are the rule');
  for (const x of [id, nobody, ended]) await late(x, 3);
  const both = await Promise.all([N.escalateOverdue(), N.escalateOverdue()]); // two workers at once
  assert.equal(both[0] + both[1], 1, 'only the one with an owner that is still open');
  assert.equal(await N.escalateOverdue(), 0, 'never twice');
  assert.deepEqual((await told('pm')).map((x) => [x.sender, x.link]), [['System', `/comments/${id}`]]);
  assert.equal((await told('engineer')).length + (await told('reviewer')).length, 0);
  const trail = (await one(dbo, `select user_id, project_id, new_value from audit_log where entity = 'escalation' order by id desc limit 1`))!;
  assert.deepEqual([trail.user_id, trail.project_id, trail.new_value.comment_id], [null, at.sub, id]);
  const queue = async () => (await workQueue(as.pm.user)).find((g) => g.title === 'Escalated to you')?.items.map((x) => x.href) ?? [];
  assert.deepEqual(await queue(), [`/comments/${id}`]);

  // Handled by the project manager only, once, and with what was decided.
  const e = (await C.commentDetail(as.engineer.user, id)).escalations[0];
  for (const who of ['engineer', 'reviewer', 'auditor']) await fails(403, go(who, id, 'HANDLE_ESCALATION', { escalationId: e.id, note: 'Nothing to see here' }));
  await fails(400, go('pm', id, 'HANDLE_ESCALATION', { escalationId: e.id, note: 'ok' }), /at least 5/);
  await fails(404, go('pm', nobody, 'HANDLE_ESCALATION', { escalationId: e.id, note: 'Not on this comment' }));
  await go('pm', id, 'HANDLE_ESCALATION', { escalationId: e.id, note: 'New date agreed with the customer' });
  await fails(409, go('pm', id, 'HANDLE_ESCALATION', { escalationId: e.id, note: 'A second time' }), /already handled/);
  assert.deepEqual(await queue(), []);
  assert.ok((await N.listNotifications(as.engineer.user)).some((x) => /escalation was handled\. New date agreed/.test(x.message)), 'the owner is told');
  assert.equal(await N.escalateOverdue(), 0, 'handled, and the date is the same');
  await late(id, 4); // another date that has passed
  assert.equal(await N.escalateOverdue(), 1);

  // Actions, the delay, closed projects, and a project without anyone to tell.
  const a = (await one(dbo, `insert into actions (comment_id, description, assignee_id, due_date, created_by) values (${nobody}, 'Update the study', ${as.reviewer.user.id}, current_date - 1, ${as.pm.user.id}) returning id`))!.id;
  assert.equal(await N.escalateOverdue(), 0);
  process.env.ESCALATE_DAYS = '0';
  await late(id, 5);
  await dbo.query(`update projects set status = 'CLOSED' where id = ${at.sub}`);
  assert.equal(await N.escalateOverdue(), 0, 'nothing from a closed project');
  await dbo.query(`update projects set status = 'ACTIVE' where id = ${at.sub}`);
  await late(id, 4);
  await dbo.query(`update users set active = false where role = 'PROJECT_MANAGER'`);
  assert.equal(await N.escalateOverdue(), 0, 'nobody to tell');
  await dbo.query(`update users set active = true where role = 'PROJECT_MANAGER'`);
  assert.equal(await N.escalateOverdue(), 1, 'and it is not lost');
  assert.deepEqual((await queue()).sort(), [`/comments/${id}`, `/comments/${nobody}`].sort());
  await dbo.query(`update actions set due_date = current_date where id = ${a}; update comments set due_date = current_date where id = ${id}`);
  assert.equal(await N.escalateOverdue(), 0, 'due today is not overdue, whatever the delay');
  process.env.ESCALATE_DAYS = '';
  assert.deepEqual(await queue(), [], '(21) a new due date ends the escalation of the old one');
  await dbo.query(`update actions set due_date = current_date - 1 where id = ${a}`);
  assert.deepEqual(await queue(), [`/comments/${nobody}`], 'the old date brings it back');
  await dbo.query(`update actions set state = 'DONE' where id = ${a}`);
  assert.deepEqual(await queue(), [], 'a finished action no longer waits for the project manager');
});

test('engineers and reviewers escalate by hand, one at a time, and customers never see it', async () => {
  const id = await create('Needs a decision from above');
  await fails(400, go('engineer', id, 'ESCALATE', { reason: 'x' }));
  for (const who of ['pm', 'customer', 'auditor']) await fails(403, go(who, id, 'ESCALATE', { reason: 'The customer does not answer' }));
  await go('engineer', id, 'ESCALATE', { reason: 'The customer does not answer' });
  await fails(409, go('reviewer', id, 'ESCALATE', { reason: 'Me too, please' }), /already escalated/);
  assert.ok((await N.listNotifications(as.pm.user)).some((x) => x.link === `/comments/${id}` && /escalated to you\. The customer does not answer/.test(x.message)));
  const e = (await C.commentDetail(as.pm.user, id)).escalations[0];
  assert.deepEqual([e.raiser, e.open], [as.engineer.user.name, true]);
  assert.equal((await C.commentDetail(as.customer.user, id)).escalations.length, 0);
  assert.equal((await run('customer', 'select * from escalations')).length, 0);
  assert.equal((await run('outsider', 'select * from escalations where comment_id = $1', [id])).length, 0);
  // The database does not depend on the app for this.
  const add = (who: string, by: number) => run(who, `insert into escalations (comment_id, reason, raised_by) values ($1, 'x', $2)`, [id, by]);
  await assert.rejects(add('engineer', as.reviewer.user.id), /row-level security/);
  for (const who of ['pm', 'customer', 'outsider']) await assert.rejects(add(who, as[who].user.id), /row-level security/);
  await assert.rejects(add('engineer', as.engineer.user.id), /one_open_by_hand/);
  const handle = (who: string, by: number) => run(who, `update escalations set handled_by = $2, handled_at = now(), note = 'x' where id = $1 returning id`, [e.id, by]);
  assert.equal((await handle('engineer', as.engineer.user.id)).length, 0);
  await assert.rejects(handle('pm', as.engineer.user.id), /row-level security/);
  for (const sql of [`update escalations set reason = 'x'`, 'delete from escalations']) await assert.rejects(run('pm', sql), /permission denied/);
  const before = (await projectReport(as.pm.user, at.sub)).figures.find((f) => f.label === 'Open escalations')!.value!;
  await go('pm', id, 'HANDLE_ESCALATION', { escalationId: e.id, note: 'Called the customer' });
  assert.equal((await projectReport(as.pm.user, at.sub)).figures.find((f) => f.label === 'Open escalations')!.value, before - 1);
  assert.equal((await handle('pm', as.pm.user.id)).length, 0, 'handled once');
  await go('reviewer', id, 'ESCALATE', { reason: 'Still no answer' }); // and again later
  await dbo.query(`update users set active = false where role = 'PROJECT_MANAGER'`);
  await fails(409, go('engineer', await create('Nobody to escalate to'), 'ESCALATE', { reason: 'The customer does not answer' }), /no project manager/);
  await dbo.query(`update users set active = true where role = 'PROJECT_MANAGER'`);
});

// ---------- Table 7: a project's own severity and priority rules

test('a project has its own severity and priority rules, set by its manager with a reason', async () => {
  const rules = { critical: 'harmonic*\n  SF6   leak \nsf6 leak', major: 'tag number', urgent: '1', high: '3', medium: '10', atLeastCritical: 'HIGH', atLeastMajor: 'MEDIUM', reason: 'Agreed in the kick-off meeting' };
  const set = (who: string, i = {}) => P.setCriteria(as[who], at.sub, { ...rules, ...i });
  const suggest = async (text: string, dueDate: string | null = null) => {
    const id = await create(text, dueDate ? { dueDate } : {});
    await go('engineer', id, 'START_REVIEW');
    const { id: rec } = await A.runAi(as.engineer, id, { kind: 'CLASSIFY' });
    const r = (await one(dbo, 'select output, reason from ai_records where id = $1', [rec]))!;
    return [r.output.severity, r.output.priority, /this project's own rules/.test(r.reason)];
  };
  assert.deepEqual(await suggest('Harmonics of the drive are high'), ['MINOR', 'LOW', false]);
  for (const who of ['engineer', 'reviewer', 'auditor', 'admin']) await fails(403, set(who));
  await fails(404, set('outsider'));
  for (const [i, why] of [[{ reason: 'x' }, /Reason/], [{ critical: 'a*b' }, /asterisk only at its end/], [{ critical: 'ab*' }, /3 letters/], [{ critical: '--' }, /no letters/], [{ critical: 'x'.repeat(61) }, /2 to 60/],
    [{ critical: Array.from({ length: 101 }, (_, x) => `word${x}`).join('\n') }, /limited to 100/], [{ critical: '', major: '' }, /at least one word/], [{ urgent: '4' }, /must grow/], [{ medium: '2' }, /must grow/],
    [{ high: '-1' }, /whole number/], [{ high: '1.5' }, /whole number/], [{ high: '' }, /required/], [{ atLeastMajor: 'NOW' }, /must be one of/]] as [object, RegExp][]) await fails(400, set('pm', i), why);
  await set('pm');
  assert.deepEqual((await P.projectDetail(as.pm.user, at.sub)).criteria.critical, ['harmonic*', 'sf6 leak'], 'tidied, and each once');
  assert.deepEqual(await suggest('Harmonics of the drive are high'), ['CRITICAL', 'HIGH', true]);
  assert.deepEqual(await suggest('The SF6\n leak rate is open'), ['CRITICAL', 'HIGH', true]);
  assert.deepEqual(await suggest('The arc flash label has another tag number'), ['MAJOR', 'MEDIUM', true], 'the general words no longer count');
  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(await suggest('Harmonics of the drive', inDays(0)), ['CRITICAL', 'URGENT', true], 'the date can only raise it');
  assert.deepEqual(await suggest('Spelling of the title', inDays(15)), ['MINOR', 'LOW', true]);
  const log = (await one(dbo, `select old_value, new_value from audit_log where action = 'SET_CRITERIA' order by id desc limit 1`))!;
  assert.deepEqual([log.old_value, log.new_value.reason, log.new_value.rules.days], [null, rules.reason, { urgent: 1, high: 3, medium: 10 }]);
  for (const bad of ['{}', '{"critical":["a"],"major":[1],"days":{"urgent":1,"high":2,"medium":3},"atLeast":{"critical":"HIGH","major":"LOW"}}', '{"critical":["a"],"major":[],"days":{"urgent":5,"high":2,"medium":3},"atLeast":{"critical":"HIGH","major":"LOW"}}',
    '{"critical":["a"],"major":[],"days":{"urgent":1,"high":2,"medium":3},"atLeast":{"critical":"NOW","major":"LOW"}}']) await assert.rejects(run('pm', 'update projects set criteria = $2 where id = $1', [at.sub, bad]), /check constraint/);
  await dbo.query(`update projects set status = 'CLOSED' where id = ${at.sub}`);
  await fails(409, set('pm', { general: 'on' }), /closed/);
  await dbo.query(`update projects set status = 'ACTIVE' where id = ${at.sub}`);
  await set('pm', { general: 'on' });
  assert.deepEqual(await suggest('Harmonics of the drive are high'), ['MINOR', 'LOW', false]);
});

// ---------- 11.2: relevant project or package

test('another project\'s case for a different package is not used; the own project and an unstated package are', async () => {
  const customer = (await one(dbo, `select customer_id from projects where id = ${at.sub}`))!.customer_id;
  const other = (await one(dbo, `insert into projects (customer_id, code, name, created_by) values (${customer}, 'NG-PACK', 'Packages', ${as.pm.user.id}) returning id`))!.id;
  await dbo.query(`insert into project_members (project_id, user_id) values (${other}, ${as.engineer.user.id})`);
  const doc = (await one(dbo, `insert into documents (project_id, number, title, doc_type, discipline, created_by) values (${other}, 'P-1', 'P', 'Report', 'Electrical', ${as.pm.user.id}) returning id`))!.id;
  const rev = (await one(dbo, `insert into revisions (document_id, rev, created_by) values (${doc}, 'A', ${as.pm.user.id}) returning id`))!.id;
  const text = 'The neutral grounding resistor of the generator is not rated for ten seconds';
  const { vec } = await import('../lib/db.ts'), { EMBEDDING_MODEL, embedOne } = await import('../lib/embeddings.ts');
  const v = vec((await embedOne(text))!);
  const asCase = async (project: number, document: number, revision: number) => {
    const c = (await one(dbo, `insert into comments (customer_id, project_id, document_id, revision_id, source, discipline, raw_text, normalized_text, status, created_by)
      values (${customer}, ${project}, ${document}, ${revision}, 'MANUAL', 'Electrical', $1, $1, 'CLOSED', ${as.pm.user.id}) returning id`, [text]))!.id;
    await dbo.query(`insert into knowledge (comment_id, project_id, revision_id, discipline, problem, resolution, governing_ref, state, embedding, embedding_model) values ($1, $2, $3, 'Electrical', $4, 'A resistor for ten seconds', '-', 'APPROVED', $5::vector, $6)`,
      [c, project, revision, text, v, EMBEDDING_MODEL]);
    return c as number;
  };
  const theirs = await asCase(other, doc, rev), ours = await asCase(at.sub, at.sld, at.revB);
  const id = await create('The neutral grounding resistor of the generator is not rated for ten seconds');
  const found = async (mine: string | null, their: string | null, our: string | null) => {
    for (const [c, p] of [[id, mine], [theirs, their], [ours, our]]) await dbo.query('update comments set package_system = $2 where id = $1', [c, p]);
    const refs = (await A.retrieve(as.engineer.user, await load('engineer', id))).map((x) => x.ref);
    return [refs.includes(C.refOf(theirs)), refs.includes(C.refOf(ours))];
  };
  assert.deepEqual(await found('Generator', 'Generator', 'Generator'), [true, true]);
  assert.deepEqual(await found('Generator', 'UPS', 'UPS'), [false, true], 'the own project always counts');
  assert.deepEqual(await found('MV Switchgear', 'mv-switchgear', null), [true, true], 'the same package, written differently');
  assert.deepEqual(await found(null, 'UPS', 'UPS'), [true, true]);
  assert.deepEqual(await found('Generator', null, null), [true, true]);
  assert.deepEqual(await found('Generator', ' - ', null), [true, true], 'a dash states nothing');
});

// ---------- 17.6: ingestion success and availability

test('ingestion success counts valid files only, and availability counts the minutes recorded', async () => {
  await dbo.query('delete from ingestions');
  assert.deepEqual(await M.ingestionFigures(as.platform.user), { read: 0, rejected: 0, failed: 0, percent: null });
  const { AppError } = await import('../lib/errors.ts');
  const no = (s: number) => async () => { throw new AppError(s, 'no'); };
  assert.equal(await M.ingested('EXCEL', false, async () => 'checked'), 'checked');
  for (let x = 0; x < 3; x++) await M.ingested('EXCEL', true, async () => 'taken in');
  await assert.rejects(M.ingested('PDF', false, no(400)));   // not a valid file
  await assert.rejects(M.ingested('PDF', false, no(403)));   // not allowed: says nothing about the file
  await assert.rejects(M.ingested('EXCEL', true, no(409)));  // rows changed since the check: the person checks again
  await assert.rejects(M.ingested('EXCEL', true, no(400)));  // no row was ticked
  await assert.rejects(M.ingested('EXCEL', false, no(503))); // the scanner is down
  assert.deepEqual(await M.ingestionFigures(as.platform.user), { read: 3, rejected: 1, failed: 1, percent: 75 });
  await assert.rejects(M.ingested('REGISTER', true, async () => { throw new Error('the database is gone'); }), /database is gone/);
  assert.equal((await M.ingestionFigures(as.admin.user)).percent, 60);
  await dbo.query(`update ingestions set at = now() - interval '31 days'`);
  assert.equal((await M.ingestionFigures(as.admin.user)).percent, null, 'older than 30 days');
  // Reference documents are counted by the background job.
  const d = await newDocument('NG-ING-01');
  assert.equal((await addReference('good.txt', 'The battery charger of the substation is rated 125 V DC and 40 A for the protection panels.', d.rev)).status, 'READY');
  assert.equal((await addReference('empty.txt', 'too short', (await newDocument('NG-ING-02')).rev)).status, 'FAILED');
  assert.deepEqual(await q(dbo, `select kind, outcome from ingestions where at > now() - interval '1 day' order by id`), [{ kind: 'REFERENCE', outcome: 'READ' }, { kind: 'REFERENCE', outcome: 'REJECTED' }]);
  await M.beat();
  for (const who of ['engineer', 'pm']) {
    await fails(403, M.ingestionFigures(as[who].user));
    await fails(403, M.availability(as[who].user));
    for (const t of ['ingestions', 'uptime']) assert.equal((await run(who, `select * from ${t}`)).length, 0);
    await assert.rejects(run(who, `insert into uptime (day) values ('2020-01-01')`), /row-level security/);
  }

  await dbo.query('delete from uptime');
  assert.equal(await M.availability(as.platform.user), null);
  await Promise.all([M.beat(), M.beat(), M.beat()]); // three servers in one minute
  const one_ = (await one(dbo, 'select minutes from uptime'))!.minutes;
  assert.ok(one_ === 1 || one_ === 2, 'one minute, or two when the clock turned in between');
  assert.equal((await M.availability(as.platform.user))!.percent, 100);
  await dbo.query(`delete from uptime; insert into uptime (day, minutes, first_at, last_at) values ((now() at time zone 'utc')::date - 1, 1380, now() - interval '24 hours', now() - interval '1 hour')`);
  const a = (await M.availability(as.admin.user))!;
  assert.ok(a.percent > 95.7 && a.percent < 95.95, `an hour without a beat in a day: ${a.percent}`);
  await dbo.query(`update uptime set day = day - 30`);
  assert.equal(await M.availability(as.admin.user), null, 'older than 30 days');
  await dbo.query(`delete from uptime`);
  await M.check(false, false);
  assert.equal((await one(dbo, 'select count(*)::int as n from uptime'))!.n, 0, 'a background worker is not the web server');
  await M.check(false, true);
  assert.equal((await one(dbo, 'select count(*)::int as n from uptime'))!.n, 1);
});

// ---------- A real installation

test('an installation without demo data starts with one administrator', async () => {
  const owner = Object.assign(new URL(process.env.DATABASE_OWNER_URL!), { pathname: '/ecp_first' }), root = Object.assign(new URL(owner), { pathname: '/postgres' });
  const sql = async (s: string, url: URL = root) => { const c = new pg.Client({ connectionString: url.href }); await c.connect(); try { return (await c.query(s)).rows; } finally { await c.end(); } };
  await sql('drop database if exists ecp_first with (force)');
  await sql('create database ecp_first');
  const demo = process.env.DEMO_PASSWORD!;
  try {
    process.env.DEMO_PASSWORD = '';
    await assert.rejects(setup(owner.href, process.env.DATABASE_URL!, 'new'), /Set DEMO_PASSWORD/);
    assert.deepEqual(await sql(`select to_regclass('public.users') as users`, owner), [{ users: null }], 'nothing is left of a refused setup');
    Object.assign(process.env, { FIRST_ADMIN_EMAIL: 'First@Example.com', FIRST_ADMIN_PASSWORD: 'short' });
    await assert.rejects(setup(owner.href, process.env.DATABASE_URL!, 'new'), /12 characters/);
    process.env.FIRST_ADMIN_PASSWORD = 'long-enough-for-this';
    await setup(owner.href, process.env.DATABASE_URL!, 'new');
    assert.deepEqual(await sql('select email, role from users', owner), [{ email: 'first@example.com', role: 'ADMIN' }]);
    assert.deepEqual(await sql('select (select count(*)::int from projects) as p, (select count(*)::int from customers) as c', owner), [{ p: 0, c: 0 }]);
  } finally {
    Object.assign(process.env, { FIRST_ADMIN_EMAIL: '', FIRST_ADMIN_PASSWORD: '', DEMO_PASSWORD: demo });
    await sql('drop database if exists ecp_first with (force)');
  }
});
