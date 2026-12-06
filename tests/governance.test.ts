// Retention, legal hold, approved removal (21.2, 21.3) and the audit archive (14.5).
import assert from 'node:assert/strict';
import { chmod, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { as, at, dbo, fails, one, pool, q, start, stop, tx } from './harness.ts';

const G = await import('../lib/governance.ts');
const C = await import('../lib/comments.ts');
const P = await import('../lib/projects.ts');
const { putFile, getFile } = await import('../lib/storage.ts');
const { saveUser } = P;

before(start);
after(stop);

/** Past the triggers that protect history, as time would. */
const age = (sql: string) => dbo.query(`set session_replication_role = replica; ${sql}; set session_replication_role = origin`);
const platform = () => Object.values(as).find((c) => c.user.role === 'PLATFORM_ADMIN')!;
const text = async (id: number) => (await one(dbo, 'select raw_text from comments where id = $1', [id]))!.raw_text as string;
const proposal = async (c: string) => one(dbo, `select id, records from dispositions where data_class = $1 and status = 'PROPOSED'`, [c]);
const why = { reason: 'As approved by records management' };

async function ended(words: string) {
  const id = (await C.createComment(as.reviewer, { revisionId: at.revB, text: `${words} ${Math.random().toString(36).slice(2)}`, discipline: 'Electrical', confirmDuplicate: true })).id as number;
  await C.act(as.reviewer, id, 'MARK_WITHDRAWN', { reason: 'Raised by mistake' });
  return id;
}

test('audit archive: chained files, and every kind of change is found', async () => {
  assert.equal(await G.archiveAudit(), 0, 'the newest minutes wait');
  await age(`update audit_log set at = at - interval '1 hour'`);
  assert.equal(await G.archiveAudit(), 1);
  assert.equal(await G.archiveAudit(), 0, 'nothing twice');
  await dbo.query(`insert into audit_log (entity, action) values ('comment', 'ONE'), ('comment', 'TWO')`);
  await age(`update audit_log set at = now() - interval '1 hour' where action in ('ONE', 'TWO')`);
  assert.equal(await G.archiveAudit(), 1);
  const [a, b] = await q(dbo, 'select * from audit_archives order by id');
  assert.equal(b.previous_sha256, a.sha256);
  assert.deepEqual([b.entries, b.from_id], [2, a.to_id + 1]);
  assert.deepEqual(await G.verifyArchives(0), []);

  const file = path.join(process.env.STORAGE_DIR!, 'audit', b.storage_key), good = await readFile(file, 'utf8');
  assert.equal((await stat(file)).mode & 0o222, 0, 'read-only');
  await assert.rejects(writeFile(file, 'x'));
  await chmod(file, 0o666);
  await writeFile(file, good.replace('"TWO"', '"2WO"'));
  assert.match((await G.verifyArchives(0)).join(), /changed/);
  assert.equal((await one(pool, 'select audit_archives_bad as n from governance_counts()'))!.n, 1);
  await writeFile(file, good);
  assert.deepEqual(await G.verifyArchives(0), [], 'put right');
  await age(`update audit_log set action = 'THREE' where action = 'TWO'`);
  assert.match((await G.verifyArchives(0)).join(), /differs/);
  await age(`delete from audit_log where action = 'THREE'`);
  assert.match((await G.verifyArchives(0)).join(), /fewer/);
  await age(`update audit_archives set previous_sha256 = 'x' where id = ${b.id}; delete from audit_archives where false`);
  assert.match((await G.verifyArchives(0)).join(), /follow/);
  // A person gets nothing from the worker's function, and cannot write the list.
  assert.equal((await tx(as.admin.user, (db) => q(db, 'select * from audit_entries(0, null, 10)'))).length, 0);
  await assert.rejects(tx(as.admin.user, (db) => db.query(`insert into audit_archives (from_id, to_id, entries, sha256, storage_key) values (1, 1, 1, 'x', 'x')`)), /row-level security/);
  assert.ok((await readdir(path.join(process.env.STORAGE_DIR!, 'audit'))).length === 2);
  await dbo.query('delete from audit_archives');
});

test('an archive that is already there is recorded only if it is this very file (fault 15)', async () => {
  assert.equal(await G.archiveAudit(), 1);
  const last = (await one(dbo, 'select * from audit_archives order by id desc limit 1'))!;
  const file = path.join(process.env.STORAGE_DIR!, 'audit', last.storage_key), good = await readFile(file, 'utf8');
  await dbo.query('delete from audit_archives where id = $1', [last.id]); // as if the worker stopped after writing the file
  assert.equal(await G.archiveAudit(), 1, 'the same file: recorded');
  await dbo.query('delete from audit_archives where id > $1', [last.id - 1]);
  await chmod(file, 0o666);
  await writeFile(file, good.replace('"ONE"', '"0NE"'));
  await assert.rejects(G.archiveAudit(), /is there already and is not this archive/);
  assert.equal((await one(dbo, 'select count(*)::int as n from audit_archives where storage_key = $1', [last.storage_key]))!.n, 0, 'never recorded as verified');
  await writeFile(file, good);
  assert.equal(await G.archiveAudit(), 1);
  await dbo.query('delete from audit_archives');
});

test('nothing is removed without a rule, a second person, and an ended comment in a closed project', async () => {
  const id = await ended('Busbar rating is missing');
  const dup = await ended('Busbar rating is not stated');
  await age(`update comments set duplicate_of = ${id}, status = 'DUPLICATE' where id = ${dup}`);
  await putFile('gone-file', Buffer.from('evidence'));
  await dbo.query(`insert into evidence (comment_id, series, version, revision_id, evidence_type, file_name, storage_key, size, sha256, uploaded_by) values ($1, 1, 1, $2, 'Calculation', 'a.pdf', 'gone-file', 8, 'x', $3)`, [id, at.revB, as.engineer.user.id]);
  await dbo.query(`insert into responses (comment_id, version, body, created_by) values ($1, 1, 'The secret answer', $2)`, [id, as.engineer.user.id]);
  await dbo.query(`insert into ai_records (comment_id, kind, output, sources, reason, model, prompt_version, requested_by) values ($1, 'DRAFT', '{"text":"secret"}', '[{"knowledge_id":7,"problem":"secret"},{"body":"secret"}]', 'secret', 'm', 'p', $2)`, [id, as.engineer.user.id]);
  await age(`update status_history set at = at - interval '3 years' where comment_id in (${id}, ${dup})`);
  assert.equal(await G.proposeDispositions(), 0, 'no rule, no proposal');

  await fails(403, G.setRetention(as.pm, { dataClass: 'ENDED_COMMENTS', months: 24, ...why }));
  await fails(403, G.setRetention(platform(), { dataClass: 'ENDED_COMMENTS', months: 24, ...why }));
  for (const months of [0, -1, 1.5, 'x', 99999]) await fails(400, G.setRetention(as.admin, { dataClass: 'ENDED_COMMENTS', months, ...why }));
  await fails(400, G.setRetention(as.admin, { dataClass: 'AUDIT', months: 1, ...why })); // the audit trail has no rule at all
  await G.setRetention(as.admin, { dataClass: 'ENDED_COMMENTS', months: 24, ...why });
  assert.equal(await G.proposeDispositions(), 0, 'the project is still open');
  await age(`update projects set status = 'CLOSED' where id = ${at.sub}`);
  assert.equal(await G.proposeDispositions(), 1);
  const p = (await proposal('ENDED_COMMENTS'))!;
  assert.equal(p.records, 1 + Number((await one(dbo, `select count(*) as n from comments c where c.project_id = $1 and c.id <> $2 and c.status in ('CLOSED','REJECTED','WITHDRAWN','SUPERSEDED')
     and (select max(at) from status_history h where h.comment_id = c.id) < date_trunc('day', now()) - interval '24 months' and not exists (select 1 from knowledge k where k.comment_id = c.id and k.state <> 'RETIRED')`, [at.sub, id]))!.n), 'the duplicate goes first, the original stays until it has');

  await fails(403, G.decideDisposition(as.pm, p.id, { action: 'APPROVE', ...why }));
  await fails(403, G.decideDisposition(as.admin, p.id, { action: 'APPROVE', ...why }), /someone else/);
  await fails(400, G.decideDisposition(platform(), p.id, { action: 'APPROVE', reason: '' }));
  // A hold placed in between wins.
  await fails(403, G.placeHold(as.pm, { scope: 'EVERYTHING', reason: 'Dispute' }));
  await G.placeHold(as.admin, { scope: 'PROJECT', projectId: at.sub, reason: 'Dispute with the customer' });
  assert.equal(await G.onHold(as.engineer.user, at.sub), true);
  await fails(409, G.decideDisposition(platform(), p.id, { action: 'APPROVE', ...why }), /changed/);
  assert.ok(!(await text(dup)).startsWith('['));
  assert.equal(await G.proposeDispositions(), 0);
  const hold = (await one(dbo, 'select id from legal_holds'))!.id;
  await fails(403, G.releaseHold(platform(), hold, why));
  await G.releaseHold(as.admin, hold, why);
  await fails(409, G.releaseHold(as.admin, hold, why));
  assert.equal(await G.onHold(as.engineer.user, at.sub), false);

  await G.proposeDispositions();
  await G.decideDisposition(platform(), (await proposal('ENDED_COMMENTS'))!.id, { action: 'APPROVE', ...why });
  assert.match(await text(dup), /^\[Removed/);
  assert.ok(!(await text(id)).startsWith('['), 'the original only now has nothing depending on it');
  await G.proposeDispositions();
  await G.decideDisposition(platform(), (await proposal('ENDED_COMMENTS'))!.id, { action: 'APPROVE', ...why });
  assert.match(await text(id), /^\[Removed/);
  const kept = (await one(dbo, 'select c.status, c.embedding, e.file_name, e.disposed_at is not null as gone, r.body, a.output, a.sources, a.reason, (select count(*)::int from status_history h where h.comment_id = c.id) as steps from comments c join evidence e on e.comment_id = c.id join responses r on r.comment_id = c.id join ai_records a on a.comment_id = c.id where c.id = $1', [id]))!;
  assert.deepEqual([kept.status, kept.embedding, kept.file_name, kept.gone], ['WITHDRAWN', null, 'a.pdf', true], 'that it existed, and how it ended, stays');
  assert.ok(kept.steps >= 2);
  assert.ok(!JSON.stringify(kept).includes('secret'));
  assert.deepEqual(kept.sources, [{ knowledge_id: 7 }, {}]);
  await fails(410, C.getEvidence(as.auditor.user, (await one(dbo, 'select id from evidence where comment_id = $1', [id]))!.id));
  assert.ok(await getFile('gone-file'));
  assert.equal(await G.sweepFiles(), 1);
  await assert.rejects(getFile('gone-file'));
  assert.equal(await G.sweepFiles(), 0);
  assert.equal((await q(dbo, `select 1 from audit_log where entity = 'comment' and entity_id = $1 and action = 'DISPOSE'`, [id])).length, 1);
  await assert.rejects(dbo.query(`update comments set raw_text = 'back' where id = $1`, [id]), /retention policy/);
  await fails(409, G.decideDisposition(platform(), p.id, { action: 'APPROVE', ...why }));
  await age(`update projects set status = 'ACTIVE' where id = ${at.sub}`);
  await fails(409, C.act(as.reviewer, id, 'REOPEN', { reason: 'Needed again' }), /retention policy/);
});

test('a refused removal is not proposed again for 30 days, and a changed rule takes its proposal back', async () => {
  await dbo.query(`insert into alerts (source, kind, message, closed_at) values ('x', 'OLD', 'old', now() - interval '1 year')`);
  await G.setRetention(as.admin, { dataClass: 'OPERATIONS', months: 6, ...why });
  await G.proposeDispositions();
  const p = (await proposal('OPERATIONS'))!;
  await G.setRetention(as.admin, { dataClass: 'OPERATIONS', months: 3, ...why });
  assert.equal(await proposal('OPERATIONS'), undefined);
  await fails(409, G.decideDisposition(platform(), p.id, { action: 'APPROVE', ...why }));
  await G.proposeDispositions();
  await G.decideDisposition(platform(), (await proposal('OPERATIONS'))!.id, { action: 'REJECT', ...why });
  await G.proposeDispositions();
  assert.equal(await proposal('OPERATIONS'), undefined);
  await age(`update dispositions set decided_at = now() - interval '31 days' where status = 'REJECTED'`);
  await G.proposeDispositions();
  await G.decideDisposition(platform(), (await proposal('OPERATIONS'))!.id, { action: 'APPROVE', ...why });
  assert.equal((await q(dbo, `select 1 from alerts where kind = 'OLD'`)).length, 0);
});

test('a disabled account becomes a former user; any hold keeps it', async () => {
  const id = (await one(dbo, `insert into users (email, name, role, password_hash) values ('leaver@demo.test', 'Real Name', 'ENGINEER', 'x') returning id`))!.id;
  await saveUser(as.admin, { id, active: false, role: 'ENGINEER', name: 'Real Name' });
  await age(`update users set disabled_at = now() - interval '2 years' where id = ${id}`);
  await G.setRetention(as.admin, { dataClass: 'USERS', months: 12, ...why });
  await G.placeHold(as.admin, { scope: 'CUSTOMER', customerId: 1, reason: 'Claim of the customer' });
  await G.proposeDispositions();
  assert.equal(await proposal('USERS'), undefined);
  await G.releaseHold(as.admin, (await one(dbo, 'select id from legal_holds where released_at is null'))!.id, why);
  await G.proposeDispositions();
  await G.decideDisposition(platform(), (await proposal('USERS'))!.id, { action: 'APPROVE', ...why });
  assert.deepEqual((await one(dbo, 'select name, email, active from users where id = $1', [id])), { name: `Former user ${id}`, email: `former-${id}@removed.invalid`, active: false });
  await fails(409, saveUser(as.admin, { id, active: true, role: 'ENGINEER', name: 'Real Name' }));
  await assert.rejects(dbo.query('update users set active = true where id = $1', [id]), /check/);
});

test('a removal takes the very records proposed, and never the owner of open work (fault 8)', async () => {
  const gone = async (email: string) => (await one(dbo, `insert into users (email, name, role, password_hash) values ($1, 'Gone', 'ENGINEER', 'x') returning id`, [email]))!.id as number;
  const [a, b, busy] = [await gone('gone-a@demo.test'), await gone('gone-b@demo.test'), await gone('gone-busy@demo.test')];
  const work = (await C.createComment(as.reviewer, { revisionId: at.revB, text: `Still open work ${Math.random()}`, discipline: 'Electrical', confirmDuplicate: true })).id;
  await dbo.query('update comments set responsible_id = $2 where id = $1', [work, busy]);
  await age(`update users set active = false, disabled_at = now() - interval '2 years' where id in (${a}, ${b}, ${busy})`);
  await G.proposeDispositions();
  const p = (await one(dbo, `select id, ids from dispositions where data_class = 'USERS' and status = 'PROPOSED'`))!;
  assert.ok(p.ids.includes(a) && p.ids.includes(b) && !p.ids.includes(busy));
  const c = await gone('gone-c@demo.test'); // the same number of records, but another one in place of a
  await age(`update users set active = false, disabled_at = now() - interval '2 years' where id = ${c}; update users set disabled_at = now() where id = ${a}`);
  await fails(409, G.decideDisposition(platform(), p.id, { action: 'APPROVE', ...why }), /records due for removal have changed/);
  await G.decideDisposition(platform(), p.id, { action: 'APPROVE', ...why });
  assert.deepEqual((await q(dbo, 'select id from users where id = any($1) and disposed_at is not null order by id', [[a, b, c, busy]])).map((r) => r.id), [b, c]);
});

test('only what an administrator may see is listed, and the platform alone proposes', async () => {
  const g = await G.governance(as.admin.user);
  assert.equal(g.rules.length, 5);
  assert.ok(g.dispositions.some((d) => d.status === 'DONE'));
  await fails(403, G.governance(as.pm.user));
  assert.equal((await tx(as.engineer.user, (db) => q(db, 'select 1 from legal_holds'))).length, 0);
  await assert.rejects(tx(as.admin.user, (db) => db.query('select propose_dispositions()')), /platform itself/);
  await assert.rejects(tx(as.admin.user, (db) => db.query(`select * from due_records('USERS', now())`)), /permission denied/);
  await assert.rejects(tx(as.admin.user, (db) => db.query('update retention_rules set months = 1')), /permission denied/);
  await assert.rejects(tx(as.engineer.user, (db) => db.query(`select set_retention('USERS', 1, 'x')`)), /administrator/);
  await assert.rejects(pool.query(`select decide_disposition(1, true, 'x', 'x')`), /administrator/);
});
