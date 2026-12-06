// The scheduled EDMS connector (8.2, 8.3) against a pretend EDMS on this computer.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { as, at, dbo, fails, one, q, start, stop } from './harness.ts';

const E = await import('../lib/edms.ts');
const { projectDetail } = await import('../lib/projects.ts');
const { workerCounts, sharedAlerts } = await import('../lib/monitor.ts');
const { listNotifications } = await import('../lib/notify.ts');

type Item = Record<string, unknown>;
const edms = { items: [] as Item[], mode: 'ok' as 'ok' | 'down' | 'html' | 'shape' | 'loop' | 'redirect' | 'huge', calls: [] as { url: URL; auth?: string }[], perPage: 2 };
const server = createServer((req, res) => {
  const url = new URL(req.url!, 'http://x');
  edms.calls.push({ url, auth: req.headers.authorization });
  if (edms.mode === 'down') return void res.writeHead(503).end();
  if (edms.mode === 'html') return void res.end('<html>');
  if (edms.mode === 'redirect') return void res.writeHead(302, { Location: '/elsewhere' }).end();
  if (edms.mode === 'huge') return void res.end(`{"items":["${'x'.repeat(11 * 1024 * 1024)}"]}`);
  if (edms.mode === 'shape') return void res.end('{"items":{}}');
  if (edms.mode === 'loop') return void res.end('{"items":[],"next":"1"}');
  const from = Number(url.searchParams.get('cursor') ?? 0), mine = url.searchParams.get('project') === 'NG-SUB-01' ? edms.items : [];
  res.end(JSON.stringify({ items: mine.slice(from, from + edms.perPage), next: from + edms.perPage < mine.length ? String(from + edms.perPage) : null }));
});
before(async () => {
  await start();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  Object.assign(process.env, { EDMS_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`, EDMS_TOKEN: 'pretend', EDMS_USER: as.pm.user.email });
});
after(async () => { process.env.EDMS_URL = process.env.EDMS_USER = ''; server.close(); server.closeAllConnections(); await stop(); });

const doc = (n: Item): Item => ({ documentId: 'D1', revisionId: 'R1', number: 'NG-SUB-01-EL-SLD-001', title: 'Main Single Line Diagram', type: 'Drawing', discipline: 'Electrical', revision: 'B', approvalStatus: 'For review', url: 'edms://NG-SUB-01-EL-SLD-001', ...n });
const due = () => dbo.query('update edms_sync set next_at = now()');
const state = () => one(dbo, 'select * from edms_sync where project_id = $1', [at.sub]);
const audits = async () => (await q(dbo, `select new_value, user_id from audit_log where entity = 'register' and action = 'SYNC' and project_id = $1 order by id`, [at.sub]));
const run = async () => { await due(); return E.runEdms(); };

test('reads every page with the token, matches by number first, and remembers the identifiers of the EDMS', async () => {
  edms.items = [doc({}), doc({ documentId: 'D2', revisionId: 'R2', number: 'NG-SUB-01-ME-DWG-077', title: 'Cooling layout', discipline: 'Mechanical', revision: 'A', approvalStatus: 'Approved', security: 'Confidential' }), doc({ documentId: 'D3', revisionId: 'R3', number: 'X', discipline: 'Plumbing' })];
  const projects = await run();
  assert.ok(projects >= 1);
  assert.equal(edms.calls[0].auth, 'Bearer pretend');
  assert.ok(edms.calls.some((c) => c.url.searchParams.get('cursor') === '2'), 'the second page too');
  assert.deepEqual([(await one(dbo, 'select edms_id from documents where id = $1', [at.sld]))!.edms_id, (await one(dbo, 'select edms_id from revisions where id = $1', [at.revB]))!.edms_id], ['D1', 'R1']);
  const made = (await one(dbo, `select d.security_class, d.created_by, r.rev, r.approval_status, r.change_summary, r.synced_at from documents d join revisions r on r.document_id = d.id where d.number = 'NG-SUB-01-ME-DWG-077'`))!;
  assert.deepEqual([made.security_class, made.created_by, made.rev, made.approval_status, made.change_summary], ['CONFIDENTIAL', as.pm.user.id, 'A', 'APPROVED', 'From the EDMS']);
  const s = (await state())!;
  assert.deepEqual([s.attempts, s.seen, s.refused.length, s.refused[0].why], [0, 3, 1, 'unknown discipline "Plumbing"']);
  assert.ok(s.next_at > new Date());
  const a = (await audits()).at(-1)!;
  assert.deepEqual([a.new_value.source, a.new_value.documents, a.new_value.updated, a.new_value.refused, a.user_id], ['EDMS', 1, 1, 1, as.pm.user.id]);
});

test('the same list again changes nothing and fills no audit trail', async () => {
  const before = (await audits()).length;
  await run();
  assert.equal((await audits()).length, before);
  assert.equal(await E.runEdms(), 0, 'nothing is due');
});

test('a renumbered document stays the same document, with its comments', async () => {
  edms.items[0] = doc({ number: 'NG-SUB-01-EL-SLD-900', revision: 'B1' });
  const n = (await one(dbo, 'select count(*)::int as n from documents where project_id = $1', [at.sub]))!.n;
  await run();
  assert.deepEqual([(await one(dbo, 'select number from documents where id = $1', [at.sld]))!.number, (await one(dbo, 'select rev from revisions where id = $1', [at.revB]))!.rev], ['NG-SUB-01-EL-SLD-900', 'B1']);
  assert.equal((await one(dbo, 'select count(*)::int as n from documents where project_id = $1', [at.sub]))!.n, n);
  assert.match((await audits()).at(-1)!.new_value.rows[0].what, /number \(was NG-SUB-01-EL-SLD-001\), revision \(was B\)/);
  edms.items[0] = doc({ number: 'ng-sub-01-el-sld-001', revision: 'B' }); // back, and upper and lower case are the same
  await run();
  edms.items[0] = doc({});
  await dbo.query(`update documents set number = 'NG-SUB-01-EL-SLD-001' where id = $1`, [at.sld]);
});

test('a new revision replaces the old one, comments stay, and people are told', async () => {
  const open = (await one(dbo, `select count(*)::int as n from comments where revision_id = ${at.revB} and status not in ('CLOSED','REJECTED','DUPLICATE','WITHDRAWN','SUPERSEDED')`))!.n;
  edms.items[0] = doc({ revisionId: 'R9', revision: 'C' });
  await run();
  assert.equal((await one(dbo, 'select status from revisions where id = $1', [at.revB]))!.status, 'SUPERSEDED');
  assert.equal((await one(dbo, `select count(*)::int as n from comments where revision_id = ${at.revB} and status not in ('CLOSED','REJECTED','DUPLICATE','WITHDRAWN','SUPERSEDED')`))!.n, open);
  assert.match((await listNotifications(as.reviewer.user))[0].message, /just superseded/);
  edms.items[0] = doc({}); // the EDMS goes back to B
  await run();
  assert.match((await state())!.refused.find((r: Item) => r.rev === 'B').why, /cannot go back/);
  edms.items[0] = doc({ revisionId: 'R9', revision: 'C' });
  await run();
});

test('what does not fit is left out with its reason, and the rest goes on', async () => {
  edms.items = [edms.items[0], doc({ documentId: 'D50', revisionId: 'R50', number: 'NG-SUB-01-EL-SLD-001' }), doc({ documentId: 'D51', number: 'N-1', revisionId: '' }), doc({ documentId: 'D52', revisionId: 'R52', number: 'N-2' }), doc({ documentId: 'D52', revisionId: 'R53', number: 'N-3' }), 'nonsense' as unknown as Item,
    doc({ documentId: 'D2', revisionId: 'R2', number: 'NG-SUB-01-IC-PHI-002' })];
  await run();
  const why = Object.fromEntries((await state())!.refused.map((r: Item) => [r.number, r.why]));
  assert.match(why['NG-SUB-01-EL-SLD-001'], /already in an earlier row/);
  assert.match(why['N-1'], /revisionId is missing/);
  assert.match(why['N-3'], /already in an earlier row/);
  assert.match(why[''], /documentId or revisionId/);
  assert.match(why['NG-SUB-01-IC-PHI-002'], /belongs to another document here/);
  assert.ok(await one(dbo, `select 1 from documents where number = 'N-2'`));
  assert.ok(!(await one(dbo, `select 1 from documents where number = 'N-3'`)));
});

test('a limited document that the account may not see is left out, and stays limited', async () => {
  await dbo.query(`update users set role = 'REVIEWER' where id = $1`, [as.pm.user.id]); // project managers see every document
  const id = (await one(dbo, `insert into documents (project_id, number, title, doc_type, discipline, created_by, limited) values ($1, 'LIMITED-1', 'Hidden', 'Drawing', 'Electrical', $2, true) returning id`, [at.sub, as.reviewer.user.id]))!.id;
  edms.items = [edms.items[0], doc({ documentId: 'D60', revisionId: 'R60', number: 'LIMITED-1', title: 'Opened?' }), doc({ documentId: 'D61', revisionId: 'R61', number: 'AFTER-IT' })];
  await run();
  await dbo.query(`update users set role = 'PROJECT_MANAGER' where id = $1`, [as.pm.user.id]);
  assert.deepEqual([(await one(dbo, 'select title, limited from documents where id = $1', [id]))], [{ title: 'Hidden', limited: true }]);
  assert.match((await state())!.refused.find((r: Item) => r.number === 'LIMITED-1').why, /limited/);
  assert.ok(await one(dbo, `select 1 from documents where number = 'AFTER-IT'`));
});

test('an EDMS that is down or answers nonsense: retried with growing delays, an alert, and the platform works on', async () => {
  for (const [mode, why] of [['down', /answered 503/], ['html', /JSON/], ['shape', /without a list/], ['loop', /same page/], ['redirect', /./], ['huge', /10 MB/]] as const) {
    edms.mode = mode;
    await run();
    assert.match((await state())!.last_error, why, mode);
  }
  const s = (await state())!;
  assert.equal(s.attempts, 6);
  assert.ok(s.next_at.getTime() - Date.now() > 25 * 60_000, 'not every minute any more');
  const c = await workerCounts();
  assert.ok((c.edms_failing ?? 0) >= 1);
  assert.ok(sharedAlerts(c).some((a) => a.kind === 'EDMS_FAILING'));
  assert.ok((await projectDetail(as.engineer.user, at.sub)).documents.length > 0);
  edms.mode = 'ok';
  await run();
  assert.deepEqual([(await state())!.attempts, (await state())!.last_error, (await workerCounts()).edms_failing], [0, null, 0]);
});

test('"Read it now" while it is being read reads again at once; a project the connector does not belong to says so (fault 16)', async () => {
  await dbo.query(`update edms_sync set asked_at = now() + interval '1 minute' where project_id = $1`, [at.sub]); // as if pressed during the reading
  edms.calls = [];
  await run();
  assert.equal(edms.calls.filter((c) => c.url.searchParams.get('project') === 'NG-SUB-01' && !c.url.searchParams.has('cursor')).length, 2, 'read again at once');
  const s = (await state())!;
  assert.ok(s.next_at > new Date() && s.asked_at === null, 'then back to its usual turn');
  const m = (await one(dbo, 'delete from project_members where project_id = $1 and user_id = $2 returning *', [at.sub, as.pm.user.id]))!;
  await fails(409, E.syncSoon(as.reviewer, at.sub), /not a member of this project/);
  await dbo.query('insert into project_members (project_id, user_id, can_approve, can_close) values ($1,$2,$3,$4)', [m.project_id, m.user_id, m.can_approve, m.can_close]);
});

test('who may see and start it', async () => {
  assert.ok(await E.edmsState(as.engineer.user, at.sub));
  assert.equal(await E.edmsState(as.customer.user, at.sub), undefined);
  assert.equal(await E.edmsState(as.outsider.user, at.sub), undefined);
  await fails(403, E.syncSoon(as.engineer, at.sub));
  await fails(404, E.syncSoon(as.outsider, at.sub));
  await E.syncSoon(as.reviewer, at.sub);
  assert.ok((await state())!.next_at <= new Date());
  for (const email of ['nobody@example.com', as.engineer.user.email, '']) { process.env.EDMS_USER = email; await assert.rejects(E.runEdms(), /EDMS_USER/); }
  process.env.EDMS_USER = as.pm.user.email;
  process.env.EDMS_URL = 'http://edms.example.com';
  await run();
  assert.match((await state())!.last_error, /https/, 'a token is never sent in the clear');
  process.env.EDMS_URL = '';
  assert.equal(await E.runEdms(), 0);
  await fails(409, E.syncSoon(as.reviewer, at.sub), /not connected/);
});
