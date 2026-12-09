// What the list screens show: the date sorts, CSV exports that match the table, and the Library's state filter.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { as, at, dbo, one, start, stop } from './harness.ts';

const C = await import('../lib/comments.ts');
const E = await import('../lib/exports.ts');
const P = await import('../lib/projects.ts');

before(start);
after(stop);

const create = async (text: string) => (await C.createComment(as.reviewer, { revisionId: at.revB, text, discipline: 'Electrical' })).id;
const due = (id: number, days: number | null) => dbo.query(`update comments set due_date = current_date + $2::int where id = $1`, [id, days]);

test('the date sorts put overdue work first and comments without a due date last', async () => {
  const late = await create('Zebrafinch tray one is late.'), soon = await create('Zebrafinch tray two is due soon.'), undated = await create('Zebrafinch tray three has no date.');
  await due(late, -3);
  await due(soon, 10);
  await due(undated, null);
  const order = async (sort?: string) => (await C.listComments(as.reviewer.user, { q: 'zebrafinch', sort })).map((r) => r.id);
  assert.deepEqual(await order('overdue'), [late, soon, undated]);
  assert.deepEqual(await order('due'), [late, soon, undated]);
  assert.deepEqual(await order(), [undated, soon, late]); // newest first
});

test('a search by meaning with a date sort exports the rows the table shows, in its order', async () => {
  const exact = await create('Cable too small for feeder F9.'); // the words themselves: the most relevant
  const late = await create('Conductor cross section of the outgoing line F9 is insufficient.'); // the same meaning in other words
  await due(exact, null);
  await due(late, -2);
  const f = { q: 'cable too small', meaning: '1', sort: 'overdue' };
  const table = (await C.listComments(as.pm.user, f)).map((r) => C.refOf(r.id));
  assert.ok(table.indexOf(C.refOf(late)) >= 0 && table.indexOf(C.refOf(late)) < table.indexOf(C.refOf(exact)), 'the overdue one comes first');
  const { csv } = await E.exportCsv(as.pm, 'COMMENTS', f) as { csv: string };
  assert.deepEqual([...csv.matchAll(/^"(CMT-\d+)"/gm)].map((m) => m[1]), table);
});

test('the Library filters by state before its limit of 200, and counts every case', async () => {
  const counts = async () => Object.fromEntries((await P.knowledgeCounts(as.reviewer.user)).map((r) => [r.state, r.n]));
  const was = await counts();
  const id = await create('Zebrafinch source of many cases.');
  const cases = `insert into knowledge (comment_id, project_id, revision_id, discipline, problem, resolution, governing_ref, state)
    select $1, $2, $3, 'Electrical', 'Case ' || n, '-', '-', $4 from generate_series(1, $5::int) n returning id`;
  await dbo.query(cases, [id, at.sub, at.revB, 'DRAFT', 201]);
  const approved = (await one(dbo, cases, [id, at.sub, at.revB, 'APPROVED', 1]))!.id;
  const all = await P.listKnowledge(as.reviewer.user);
  assert.equal(all.length, 200);
  assert.ok(!all.some((k) => k.id === approved), 'drafts come first, so without the filter the approved case is past the limit');
  const shown = await P.listKnowledge(as.reviewer.user, 'APPROVED');
  assert.ok(shown.some((k) => k.id === approved) && shown.every((k) => k.state === 'APPROVED'));
  const now = await counts();
  assert.equal(now.DRAFT - (was.DRAFT ?? 0), 201);
  assert.equal(now.APPROVED - (was.APPROVED ?? 0), 1);
});
