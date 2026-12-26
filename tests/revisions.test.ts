// Document revision comparison (Rev A vs Rev B): categories, lineage, status transitions, edge cases, and RLS.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { as, at, fails, one, start, stop } from './harness.ts';

const C = await import('../lib/comments.ts');
const A = await import('../lib/ai.ts');
const P = await import('../lib/projects.ts');
const { generateCrs, crsAct } = await import('../lib/crs.ts');
const { compareRevisions } = await import('../lib/revisions.ts');
const { dbo } = await import('./harness.ts');

before(start);
after(stop);

const create = async (revisionId: number, text: string, who = 'reviewer', extra = {}) =>
  (await C.createComment(as[who], { revisionId, text, discipline: 'Electrical', confirmDuplicate: true, ...extra })).id;
const go = (who: string, id: number, action: string, input = {}) => C.act(as[who], id, action, input);

async function closeComment(id: number, revisionId: number) {
  await go('engineer', id, 'START_REVIEW');
  await go('engineer', id, 'CLASSIFY', { category: 'Electrical', severity: 'MAJOR', priority: 'HIGH' });
  await go('engineer', id, 'SAVE_RESPONSE', { body: 'Corrected on the drawing and verified.', disposition: 'ACCEPTED' });
  await go('engineer', id, 'TO_EVIDENCE', { reason: 'No decision or action required' });
  await C.addEvidence(as.engineer, id, { evidenceType: 'Drawing' }, { name: `ev-${id}.pdf`, key: `rev-cmp-${id}-${Math.random()}`, size: 100, sha256: `sha-${id}` });
  await go('engineer', id, 'SUBMIT_APPROVAL');
  await go('reviewer', id, 'APPROVE', { remarks: 'Approved for closure' });
  const sheet = await generateCrs(as.reviewer, { revisionId });
  await crsAct(as.reviewer, sheet.id, 'SUBMIT');
  await crsAct(as.reviewer, sheet.id, 'APPROVE');
  await crsAct(as.reviewer, sheet.id, 'PUBLISH');
  await go('reviewer', id, 'CLOSE', { reason: 'Verified against updated drawing and CRS.', governingRef: 'SPEC-EL-001' });
}

test('compareRevisions categorizes new, repeated, unresolved, closed, and superseded with lineage and status deltas', async () => {
  await P.createDocument(as.pm, at.sub, {
    number: 'NG-SUB-01-CMP-001',
    rev: 'A',
    title: 'Revision Compare Test Drawing',
    docType: 'Drawing',
    discipline: 'Electrical',
    effectiveDate: '2026-01-10',
  });
  const docId = (await one(dbo, `select id from documents where number = 'NG-SUB-01-CMP-001'`))!.id as number;
  const revA = (await one(dbo, `select id from revisions where document_id = $1 and rev = 'A'`, [docId]))!.id as number;

  // Comments on Rev A
  const cOpenNotCarried = await create(revA, 'Cable tray earthing jumper missing along north wall bay 2.');
  const cCarriedStillOpen = await create(revA, 'Busbar label for feeder F3 does not match single line schedule.');
  const cCarriedThenClosed = await create(revA, 'Breaker trip unit rating on bay 4 requires update to 800A.');
  const cClosedA = await create(revA, 'Title block project code spelling mistake on sheet one.');
  const cManualSuperseded = await create(revA, 'Temporary construction note needs deletion before final issue.');
  const cExtOrig = await create(revA, 'Metering CT polarity symbol is reversed on panel M1.', 'reviewer', { externalId: 'EXT-CMP-77' });
  const cTextOrig = await create(revA, 'Door interlock wiring reference is missing from schematic sheet three.');
  const cDupOrig = await create(revA, 'Neutral link sizing calculation is absent for auxiliary board.');

  await closeComment(cClosedA, revA);

  // Register Rev B (supersedes Rev A)
  await P.createRevision(as.pm, docId, { rev: 'B', effectiveDate: '2026-02-15', changeSummary: 'Issued for construction check' });
  const revB = (await one(dbo, `select id from revisions where document_id = $1 and rev = 'B'`, [docId]))!.id as number;

  // Carry forward two comments from Rev A -> Rev B
  const carriedOpenRes = (await go('reviewer', cCarriedStillOpen, 'CARRY_FORWARD')) as { redirect: string };
  const cCarriedOpenB = Number(carriedOpenRes.redirect.split('/').pop());
  await go('engineer', cCarriedOpenB, 'START_REVIEW');

  const carriedCloseRes = (await go('reviewer', cCarriedThenClosed, 'CARRY_FORWARD')) as { redirect: string };
  const cCarriedClosedB = Number(carriedCloseRes.redirect.split('/').pop());
  await closeComment(cCarriedClosedB, revB);

  // Manually mark one Rev A comment superseded (no carry-forward copy)
  await go('reviewer', cManualSuperseded, 'MARK_SUPERSEDED', { reason: 'Superseded by Rev B complete redraw.' });

  // New comment on Rev B
  const cNewB = await create(revB, 'Surge arrestor mounting elevation exceeds cabinet clearance on Rev B.');

  // Repeated comments on Rev B via external_id, normalized_text, and duplicate_of
  const cExtB = await create(revB, 'Updated wording for metering CT polarity discrepancy on panel M1.', 'reviewer', { externalId: 'ext-cmp-77' });
  const cTextB = await create(revB, '  door interlock wiring reference is missing   from schematic sheet three. ');
  const cDupB = await create(revB, 'Board auxiliary neutral link calculation still absent on Rev B.');
  await go('reviewer', cDupB, 'MARK_DUPLICATE', { duplicateOf: C.refOf(cDupOrig), reason: 'Same issue already raised on Rev A.' });

  // Closed brand-new comment on Rev B
  const cClosedB = await create(revB, 'Panel nameplate font height should be increased to 5mm.');
  await closeComment(cClosedB, revB);

  // Manual related link between cNewB and cOpenNotCarried
  await A.changeLink(as.engineer, cNewB, { other: C.refOf(cOpenNotCarried), reason: 'Same cubicle area' });

  // Default comparison picks Rev A vs Rev B
  const cmp = await compareRevisions(as.engineer.user, at.sub, docId);
  assert.equal(cmp.internal, true);
  assert.equal(cmp.from!.id, revA);
  assert.equal(cmp.to!.id, revB);
  assert.equal(cmp.sameRevision, false);
  assert.equal(cmp.summary.totalFrom, 8);
  assert.equal(cmp.summary.totalTo, 7);

  // New: cNewB, cClosedB
  assert.deepEqual(cmp.rows.new.map((r) => r.id).sort((a, b) => a - b), [cNewB, cClosedB].sort((a, b) => a - b));
  const newRow = cmp.rows.new.find((r) => r.id === cNewB)!;
  assert.ok(newRow.lineage.some((l) => l.kind === 'RELATED' && l.id === cOpenNotCarried));

  // Repeated: carried_from (x2), external_id, exact text, duplicate_of
  assert.equal(cmp.rows.repeated.length, 5);
  const byId = (arr: typeof cmp.rows.repeated, id: number) => arr.find((r) => r.id === id)!;

  assert.equal(byId(cmp.rows.repeated, cCarriedOpenB).matchKind, 'CARRIED_FORWARD');
  assert.equal(byId(cmp.rows.repeated, cCarriedOpenB).counterpart?.id, cCarriedStillOpen);
  assert.equal(byId(cmp.rows.repeated, cCarriedOpenB).statusDelta?.summary, 'Superseded → In review');
  assert.ok(byId(cmp.rows.repeated, cCarriedOpenB).lineage.some((l) => l.kind === 'CARRIED_FROM' && l.id === cCarriedStillOpen));

  assert.equal(byId(cmp.rows.repeated, cCarriedClosedB).matchKind, 'CARRIED_FORWARD');
  assert.equal(byId(cmp.rows.repeated, cCarriedClosedB).statusDelta?.summary, 'Superseded → Closed');

  assert.equal(byId(cmp.rows.repeated, cExtB).matchKind, 'EXTERNAL_ID');
  assert.equal(byId(cmp.rows.repeated, cExtB).counterpart?.id, cExtOrig);

  assert.equal(byId(cmp.rows.repeated, cTextB).matchKind, 'EXACT_TEXT');
  assert.equal(byId(cmp.rows.repeated, cTextB).counterpart?.id, cTextOrig);

  assert.equal(byId(cmp.rows.repeated, cDupB).matchKind, 'DUPLICATE_OF');
  assert.equal(byId(cmp.rows.repeated, cDupB).counterpart?.id, cDupOrig);

  // Unresolved: active on Rev A (not carried forward or linked on Rev B) + carried forward copy still open on Rev B
  // cCarriedThenClosed was carried forward and CLOSED on Rev B, so it must NOT be unresolved.
  const unresolvedIds = cmp.rows.unresolved.map((r) => r.id);
  assert.ok(unresolvedIds.includes(cOpenNotCarried));
  assert.ok(unresolvedIds.includes(cCarriedStillOpen));
  assert.ok(!unresolvedIds.includes(cCarriedThenClosed));
  assert.ok(!unresolvedIds.includes(cClosedA));
  assert.ok(!unresolvedIds.includes(cManualSuperseded));
  assert.equal(byId(cmp.rows.unresolved, cOpenNotCarried).unresolvedState, 'OPEN_NOT_CARRIED');
  assert.equal(byId(cmp.rows.unresolved, cCarriedStillOpen).unresolvedState, 'CARRIED_OPEN');
  assert.equal(byId(cmp.rows.unresolved, cCarriedStillOpen).counterpart?.id, cCarriedOpenB);
  assert.equal(byId(cmp.rows.unresolved, cCarriedStillOpen).statusDelta?.summary, 'Superseded → In review');
  assert.equal(byId(cmp.rows.unresolved, cExtOrig).unresolvedState, 'OPEN_WITH_LINKED_TO');
  assert.equal(byId(cmp.rows.unresolved, cTextOrig).unresolvedState, 'OPEN_WITH_LINKED_TO');
  assert.equal(byId(cmp.rows.unresolved, cDupOrig).unresolvedState, 'OPEN_WITH_LINKED_TO');

  // Closed: cClosedA (FROM), cCarriedClosedB (TO), cClosedB (TO)
  assert.equal(cmp.summary.closedFrom, 1);
  assert.equal(cmp.summary.closedTo, 2);
  assert.equal(cmp.summary.closed, 3);
  assert.ok(byId(cmp.rows.closed, cClosedA).historyTrail?.includes('Closed'));
  assert.equal(byId(cmp.rows.closed, cCarriedClosedB).statusDelta?.summary, 'Superseded → Closed');

  // Superseded: cCarriedStillOpen, cCarriedThenClosed, cManualSuperseded
  assert.equal(cmp.summary.supersededFrom, 3);
  assert.equal(cmp.summary.supersededTo, 0);
  const supCarried = byId(cmp.rows.superseded, cCarriedStillOpen);
  assert.match(supCarried.matchLabel ?? '', new RegExp(C.refOf(cCarriedOpenB)));
  assert.ok(supCarried.lineage.some((l) => l.kind === 'CARRIED_TO' && l.id === cCarriedOpenB));
  assert.ok(supCarried.historyTrail?.includes('Superseded'));

  const supManual = byId(cmp.rows.superseded, cManualSuperseded);
  assert.match(supManual.matchLabel ?? '', /no carried-forward copy/i);

  // Customer view respects RLS: no internal history or manual comment_links
  const custCmp = await compareRevisions(as.customer.user, at.sub, docId);
  assert.equal(custCmp.internal, false);
  const custNewRow = custCmp.rows.new.find((r) => r.id === cNewB)!;
  assert.equal(custNewRow.historyTrail, null);
  assert.equal(custNewRow.lastTransition, null);
  assert.ok(custNewRow.lineage.every((l) => l.kind !== 'RELATED'));

  // Same-revision selection does not throw or self-match
  const selfCmp = await compareRevisions(as.engineer.user, at.sub, docId, revB, revB);
  assert.equal(selfCmp.sameRevision, true);
  assert.equal(selfCmp.summary.repeated, 0);

  // Explicit selection across 3 revisions (default picks two most recent: Rev B vs Rev C)
  await P.createRevision(as.pm, docId, { rev: 'C', effectiveDate: '2026-03-01', changeSummary: 'Third revision' });
  const revC = (await one(dbo, `select id from revisions where document_id = $1 and rev = 'C'`, [docId]))!.id as number;
  const defBC = await compareRevisions(as.engineer.user, at.sub, docId);
  assert.equal(defBC.from!.id, revB);
  assert.equal(defBC.to!.id, revC);
  const explicitAC = await compareRevisions(as.engineer.user, at.sub, docId, revA, revC);
  assert.equal(explicitAC.from!.id, revA);
  assert.equal(explicitAC.to!.id, revC);

  // Revision belonging to another document is rejected with 404
  await fails(404, compareRevisions(as.engineer.user, at.sub, docId, at.revB, revC));
});

test('compareRevisions handles zero/single revision documents cleanly and enforces RLS & document limits', async () => {
  await P.createDocument(as.pm, at.sub, {
    number: 'NG-SUB-01-ONE-001',
    rev: '0',
    title: 'Single Revision Doc',
    docType: 'Report',
    discipline: 'Electrical',
  });
  const singleDocId = (await one(dbo, `select id from documents where number = 'NG-SUB-01-ONE-001'`))!.id as number;
  const singleRevId = (await one(dbo, `select id from revisions where document_id = $1`, [singleDocId]))!.id as number;
  await create(singleRevId, 'Initial comment on the only revision of this report.');

  const singleCmp = await compareRevisions(as.engineer.user, at.sub, singleDocId);
  assert.equal(singleCmp.from, null);
  assert.equal(singleCmp.to!.id, singleRevId);
  assert.equal(singleCmp.summary.totalFrom, 0);
  assert.equal(singleCmp.summary.totalTo, 1);
  assert.equal(singleCmp.rows.new.length, 0);
  assert.equal(singleCmp.rows.repeated.length, 0);

  // Zero-revision document (owner insert)
  const zeroDocId = (await one(
    dbo,
    `insert into documents (project_id, number, title, doc_type, discipline, created_by)
     values ($1, 'NG-SUB-01-ZERO-001', 'Zero Rev Doc', 'Report', 'Electrical', $2) returning id`,
    [at.sub, as.pm.user.id],
  ))!.id as number;
  const zeroCmp = await compareRevisions(as.engineer.user, at.sub, zeroDocId);
  assert.equal(zeroCmp.from, null);
  assert.equal(zeroCmp.to, null);
  assert.equal(zeroCmp.revisions.length, 0);

  // Outsider cannot access NG-SUB-01 comparison
  await fails(404, compareRevisions(as.outsider.user, at.sub, singleDocId));

  // Limited document access: allow engineer only, block engineer2
  await P.setDocumentAccess(as.pm, singleDocId, {
    securityClass: 'RESTRICTED',
    limited: 'on',
    [`user-${as.engineer.user.id}`]: 'on',
  });
  const allowedCmp = await compareRevisions(as.engineer.user, at.sub, singleDocId);
  assert.equal(allowedCmp.document.id, singleDocId);
  await fails(404, compareRevisions(as.engineer2.user, at.sub, singleDocId));
});
