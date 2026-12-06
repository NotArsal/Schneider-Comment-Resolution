// The issues found by the system inspection of 4 December 2026, one check each. The number is the item's number in that report.
// Checked elsewhere: 2 (the page) and 6 (the form) in the browser, 7 over HTTP (lib/session.ts loads only inside Next.js), 8 by a backup run.
import assert from 'node:assert/strict';
import { after, before, mock, test } from 'node:test';
import { as, at, dbo, fails, one, pool, start, stop } from './harness.ts';

const C = await import('../lib/comments.ts');
const J = await import('../lib/jobs.ts');
const E = await import('../lib/exports.ts');

before(start);
after(stop);

const create = async (s: string) => (await C.createComment(as.reviewer, { revisionId: at.revB, text: `${s} ${Math.random().toString(36).slice(2)}`, discipline: 'Electrical', confirmDuplicate: true })).id as number;
const until = async (what: string, ok: () => Promise<boolean>, ms = 60_000) => {
  for (const end = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) assert.fail(`waited in vain: ${what}`);
};

test('1: the app\'s connections have time limits; the owner\'s have none', async () => {
  assert.equal((await one(pool, 'show statement_timeout'))!.statement_timeout, '2min');
  assert.equal((await one(pool, 'show idle_in_transaction_session_timeout'))!.idle_in_transaction_session_timeout, '5min');
  assert.equal((await one(dbo, 'show statement_timeout'))!.statement_timeout, '0');
});

test('3 and 9: a long job says it is alive and is not started twice; told to stop, a server hands its jobs back', async () => {
  const id = await create('Interlock between QA1 and QE1 is not shown');
  await dbo.query('update comments set embedding = null, embedding_model = null where id = $1', [id]);
  const job = (await one(dbo, `insert into jobs (kind, target_id, created_by) values ('EMBED_COMMENT', $1, $2) returning id`, [id, as.reviewer.user.id]))!.id as number;
  const state = () => one(dbo, 'select status, attempts, sent_at, started_at > now() - interval \'1 minute\' as fresh from jobs where id = $1', [job]);
  // The job cannot save its result while the comment is locked here: it keeps running for as long as the test wants.
  const lock = await dbo.connect();
  await lock.query('begin');
  await lock.query('select 1 from comments where id = $1 for update', [id]);
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    const running = J.runNextJob(null, job);
    await until('the job waits for the lock', async () => (await one(dbo, `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`))!.n > 0);
    await dbo.query(`update jobs set started_at = now() - interval '11 minutes' where id = $1`, [job]); // as if it had run that long
    mock.timers.tick(60_000);
    await until('the heartbeat renews started_at', async () => (await state())!.fresh, 5000);
    assert.equal(await J.runNextJob(null, job), null, 'nobody takes over a job that is alive');
    await J.releaseJobs();
    assert.deepEqual(await state(), { status: 'QUEUED', attempts: 1, sent_at: null, fresh: true });
    await lock.query('rollback');
    await running; // its answer comes after the job went back: it changes nothing
    assert.equal((await state())!.status, 'QUEUED');
    assert.equal((await J.runNextJob(null, job))!.status, 'DONE');
    assert.deepEqual(await state(), { status: 'DONE', attempts: 2, sent_at: null, fresh: true });
  } finally {
    mock.timers.reset();
    await lock.query('rollback').catch(() => {});
    lock.release();
  }
});

test('4: someone who may not mark comments superseded is told so first', async () => {
  const id = await create('Not the engineer\'s to dispose of');
  await C.act(as.pm, id, 'ASSIGN', { responsibleId: as.engineer.user.id });
  await fails(403, C.act(as.engineer, id, 'MARK_SUPERSEDED', { reason: 'Checked by the inspection tests' }));
  await fails(409, C.act(as.reviewer, id, 'MARK_SUPERSEDED', { reason: 'Checked by the inspection tests' }), /current revision/);
});

test('5: an export made by two workers at once is recorded once', async () => {
  const x = (await one(dbo, `insert into exports (user_id, kind, ip, file_name) values ($1, 'COMMENTS', 'test', 'comments.csv') returning id`, [as.pm.user.id]))!.id as number;
  const both = await Promise.allSettled([E.makeExport(as.pm.user, x), E.makeExport(as.pm.user, x)]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected'], 'both workers got as far as saving');
  const projects = (await one(dbo, 'select projects from exports where id = $1', [x]))!.projects as number[];
  const entries = (await one(dbo, `select count(*)::int as n from audit_log where action = 'EXPORT' and new_value->>'job' = $1`, [String(x)]))!.n;
  assert.equal(entries, Math.max(1, projects.length), 'one entry for each project, from the worker whose file was kept');
});
