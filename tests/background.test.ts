// AI requests and large exports as background jobs (15.3).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { as, at, dbo, fails, one, q, start, stop, tx } from './harness.ts';

const A = await import('../lib/ai.ts');
const C = await import('../lib/comments.ts');
const E = await import('../lib/exports.ts');
const J = await import('../lib/jobs.ts');
const { listNotifications } = await import('../lib/notify.ts');

before(start);
after(stop);

const drain = async () => { for (let i = 0; i < 50; i++) if (!(await J.runNextJob())) return; };
const create = async (text: string) => (await C.createComment(as.reviewer, { revisionId: at.revB, text: `${text} ${Math.random().toString(36).slice(2)}`, discipline: 'Electrical', confirmDuplicate: true })).id as number;
const asked = (id: number) => one(dbo, 'select * from ai_requests where id = $1', [id]);
const lines = (csv: string) => csv.split('\r\n');

test('a suggestion is asked for at once and made by the worker; pressing twice asks once', async () => {
  const id = await create('The relay setting does not match the study');
  await fails(403, A.requestAi(as.customer, id, { kind: 'SIMILAR' }));
  await fails(404, A.requestAi(as.outsider, id, { kind: 'SIMILAR' }));
  await fails(400, A.requestAi(as.engineer, id, { kind: 'DELETE' }));
  const r = await A.requestAi(as.engineer, id, { kind: 'SIMILAR' });
  assert.equal(await A.requestAi(as.engineer, id, { kind: 'SIMILAR' }), r);
  assert.deepEqual(await A.waitForAi(as.engineer.user, r, 0), { queued: true });
  assert.deepEqual((await A.openAiRequests(as.engineer.user, id)).map((x) => x.status), ['QUEUED']);
  assert.equal((await q(dbo, 'select 1 from ai_records where comment_id = $1', [id])).length, 0);
  await drain();
  const out = await A.waitForAi(as.engineer.user, r, 0) as { id: number };
  assert.deepEqual((await one(dbo, 'select kind, requested_by from ai_records where id = $1', [out.id])), { kind: 'SIMILAR', requested_by: as.engineer.user.id });
  await fails(404, A.waitForAi(as.engineer2.user, r, 0)); // only their own
  assert.deepEqual(await A.openAiRequests(as.engineer.user, id), []);
});

test('a refusal is the answer, an outage is tried again and then told, and nobody works with rights they lost', async () => {
  const id = await create('The cable size is not stated');
  const late = await A.requestAi(as.engineer, id, { kind: 'SIMILAR' });
  await C.act(as.reviewer, id, 'MARK_WITHDRAWN', { reason: 'Raised by mistake' });
  await drain();
  await fails(409, A.waitForAi(as.engineer.user, late, 0), /ended/);
  assert.equal((await one(dbo, `select status from jobs where kind = 'AI_REQUEST' and target_id = $1`, [late]))!.status, 'DONE', 'no failed job for that');

  const other = await create('The busbar support spacing is too wide');
  const r = await A.requestAi(as.engineer, other, { kind: 'SIMILAR' });
  await dbo.query('alter table ai_records rename to ai_records_away');
  try {
    for (let i = 0; i < 3; i++) { await dbo.query(`update jobs set run_at = now() where kind = 'AI_REQUEST' and status = 'QUEUED'`); await drain(); }
  } finally { await dbo.query('alter table ai_records_away rename to ai_records'); }
  await fails(503, A.waitForAi(as.engineer.user, r, 0), /could not answer/);
  assert.equal((await asked(r))!.status, 'FAILED');

  const gone = await A.requestAi(as.engineer, other, { kind: 'SIMILAR' });
  await dbo.query('update users set active = false where id = $1', [as.engineer.user.id]);
  await drain();
  await dbo.query('update users set active = true where id = $1', [as.engineer.user.id]);
  assert.equal((await asked(gone))!.status, 'FAILED');
});

test('a small export comes at once; a large one has every row, is recorded, and opens only for its owner', async () => {
  const small = await E.exportCsv(as.pm, 'COMMENTS', {}) as { csv: string };
  assert.equal(lines(small.csv).length - 1, (await C.listComments(as.pm.user, {}, 5000)).length);

  const c = (await one(dbo, 'select * from comments where project_id = $1 limit 1', [at.sub]))!;
  await dbo.query(`insert into comments (customer_id, project_id, document_id, revision_id, source, discipline, raw_text, normalized_text, created_by)
    select $1, $2, $3, $4, 'EXCEL', 'Electrical', 'Bulk comment ' || g, 'bulk comment ' || g, $5 from generate_series(1, 4500) g`, [c.customer_id, c.project_id, c.document_id, c.revision_id, as.pm.user.id]);
  const total = (await one(dbo, 'select count(*)::int as n from comments where project_id in (select project_id from project_members where user_id = $1)', [as.pm.user.id]))!.n as number;
  const x = await E.exportCsv(as.pm, 'COMMENTS', { discipline: '' }) as { id: number };
  await fails(410, E.openExport(as.pm, x.id));
  const before = (await one(dbo, `select count(*)::int as n from audit_log where entity = 'comments' and action = 'EXPORT'`))!.n;
  await drain();
  assert.ok((await one(dbo, `select count(*)::int as n from audit_log where entity = 'comments' and action = 'EXPORT'`))!.n > before, 'recorded before it can be opened');
  const row = (await E.listExports(as.pm.user))[0];
  assert.deepEqual([row.status, row.rows], ['READY', total]);
  const { bytes } = await E.openExport(as.pm, x.id);
  const got = lines(bytes.toString('utf8'));
  assert.equal(got.length, total + 1);
  assert.equal(new Set(got).size, got.length, 'no row twice');
  assert.equal(got.filter((l) => l.includes('"ref"')).length, 1, 'one heading');
  assert.equal((await q(dbo, `select 1 from audit_log where entity = 'export' and action = 'DOWNLOAD' and entity_id = $1`, [x.id])).length > 0, true);
  assert.match((await listNotifications(as.pm.user))[0].message, /is ready/);
  await fails(404, E.openExport(as.reviewer, x.id));

  // Who leaves a project can no longer open a file with its records.
  const m = (await one(dbo, 'delete from project_members where project_id = $1 and user_id = $2 returning *', [at.sub, as.pm.user.id]))!;
  await fails(403, E.openExport(as.pm, x.id));
  await dbo.query('insert into project_members (project_id, user_id, can_approve, can_close) values ($1, $2, $3, $4)', [m.project_id, m.user_id, m.can_approve, m.can_close]);
  await E.openExport(as.pm, x.id);

  await dbo.query(`update exports set expires_at = now() - interval '1 minute' where id = $1`, [x.id]);
  await E.expireExports();
  await fails(410, E.openExport(as.pm, x.id));
  assert.equal((await E.listExports(as.pm.user))[0].status, 'EXPIRED');
});

test('a large audit export follows the same rules, a customer gets none, and three at a time is the limit', async () => {
  await dbo.query(`insert into audit_log (project_id, entity, action) select $1, 'comment', 'BULK' from generate_series(1, 2500)`, [at.sub]);
  const x = await E.exportCsv(as.auditor, 'AUDIT', {}) as { id: number };
  await drain();
  const { bytes } = await E.openExport(as.auditor, x.id);
  assert.ok(lines(bytes.toString('utf8')).length > 2500);
  assert.ok(!bytes.includes('HD-DC-07'), 'nothing of other projects');
  await fails(403, E.exportCsv(as.customer, 'COMMENTS', {}));
  await fails(403, E.exportCsv(as.customer, 'AUDIT', {}));
  for (let i = 0; i < 3; i++) await E.exportCsv(as.auditor, 'AUDIT', {});
  await fails(429, E.exportCsv(as.auditor, 'AUDIT', {}));
  // Not for another person, and not a message to somebody else.
  await assert.rejects(tx(as.engineer.user, (db) => db.query(`insert into exports (user_id, kind, file_name) values ($1, 'AUDIT', 'x')`, [as.pm.user.id])), /row-level security/);
  await assert.rejects(tx(as.engineer.user, (db) => db.query(`insert into notifications (user_id, link, message) values ($1, '/exports', 'x')`, [as.pm.user.id])), /row-level security/);
  await assert.rejects(tx(as.engineer.user, (db) => db.query(`insert into notifications (user_id, link, message) values ($1, 'https://elsewhere', 'x')`, [as.engineer.user.id])), /row-level security/);
});
