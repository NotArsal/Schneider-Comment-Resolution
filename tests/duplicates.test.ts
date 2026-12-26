// Cross-revision duplicate detection (Observation #2): exact, external ID, semantic, confirmation, history preservation, import, and isolation.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import { as, at, dbo, one, q, reads, start, stop } from './harness.ts';
import { AppError } from '../lib/errors.ts';
import type { Duplicate } from '../lib/comments.ts';

const C = await import('../lib/comments.ts');
const { previewImport, commitImport, template } = await import('../lib/import.ts');
const { embeddingsReady } = await import('../lib/embeddings.ts');
const { setDocumentAccess } = await import('../lib/projects.ts');

let revA = 0;
let otherDocRev = 0;
let helioRev = 0;

before(async () => {
  await start();
  revA = (await one(dbo, `select r.id from revisions r join documents d on d.id = r.document_id where d.number = 'NG-SUB-01-EL-SLD-001' and r.rev = 'A'`))!.id;
  otherDocRev = (await one(dbo, `select r.id from revisions r join documents d on d.id = r.document_id where d.number = 'NG-SUB-01-IC-PHI-002' and r.rev = 'A'`))!.id;
  helioRev = (await one(dbo, `select r.id from revisions r join documents d on d.id = r.document_id where d.number = 'HD-DC-07-EL-SLD-001' and r.rev = 'A'`))!.id;
});
after(stop);

async function expectDup(p: Promise<unknown>) {
  let caught: unknown;
  try {
    await p;
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof AppError, `Expected 409 AppError, got ${String(caught)}`);
  assert.equal(caught.status, 409, caught.message);
  const duplicates = (caught.details as { duplicates?: Duplicate[] } | undefined)?.duplicates;
  assert.ok(Array.isArray(duplicates) && duplicates.length > 0, 'Expected non-empty details.duplicates');
  return duplicates;
}

test('exact wording on Rev A is flagged when creating on Rev B', async () => {
  const text = 'Transformer winding temperature alarm contact is missing from the marshalling kiosk schematic.';
  const revAId = (await C.createComment(as.reviewer, { revisionId: revA, text, discipline: 'Electrical', confirmDuplicate: true })).id;

  const dups = await expectDup(C.createComment(as.reviewer, { revisionId: at.revB, text: `  ${text.toUpperCase()}  `, discipline: 'Electrical' }));
  const hit = dups.find((d) => d.id === revAId);
  assert.ok(hit, 'Rev A comment should be returned');
  assert.equal(hit.ref, C.refOf(revAId));
  assert.equal(hit.rev, 'A');
  assert.equal(hit.rev_status, 'SUPERSEDED');
  assert.equal(hit.same_revision, false);
  assert.equal(hit.match_kind, 'EXACT_TEXT');
  assert.equal(hit.similarity, null);
  assert.equal(hit.status, 'NEW');
  assert.match(hit.why, /exact wording on Rev A/i);
});

test('same external ID across revisions and documents is flagged and prioritized', async () => {
  const ext = 'EXT-XREV-401';
  const revAId = (await C.createComment(as.reviewer, {
    revisionId: revA,
    externalId: ext,
    text: 'Busbar differential relay CT polarity convention is not specified on sheet 3.',
    discipline: 'Electrical',
    confirmDuplicate: true,
  })).id;

  const crossRev = await expectDup(C.createComment(as.reviewer, {
    revisionId: at.revB,
    externalId: ext,
    text: 'Completely distinct wording verifying external ID priority across revisions.',
    discipline: 'Electrical',
  }));
  assert.equal(crossRev[0].id, revAId);
  assert.equal(crossRev[0].match_kind, 'EXTERNAL_ID');
  assert.equal(crossRev[0].rev, 'A');
  assert.equal(crossRev[0].same_revision, false);
  assert.equal(crossRev[0].similarity, null);
  assert.match(crossRev[0].why, /same external ID \(Rev A\)/i);

  const crossDoc = await expectDup(C.createComment(as.reviewer, {
    revisionId: otherDocRev,
    externalId: ext,
    text: 'Unrelated instrumentation wording reusing the same external identifier.',
    discipline: 'Instrumentation & Control',
  }));
  assert.equal(crossDoc[0].id, revAId);
  assert.equal(crossDoc[0].match_kind, 'EXTERNAL_ID');
  assert.match(crossDoc[0].why, /another document \(Rev A\)/i);
});

test('paraphrased comment on Rev A is flagged semantically on Rev B while unrelated comment is not', async (t) => {
  if (!(await embeddingsReady())) {
    t.skip('Local embedding model is not available in this environment');
    return;
  }

  const orig = 'Anchor bolt embedment depth for the power transformer foundation is not stated on the drawing.';
  const paraphrase = 'Foundation drawing does not specify how deep the power transformer anchor bolts must be embedded.';
  const unrelated = 'Cable tray fire barrier penetration schedule for control room roof risers is missing.';

  const revAId = (await C.createComment(as.reviewer, { revisionId: revA, text: orig, discipline: 'Structural', confirmDuplicate: true })).id;

  const dups = await expectDup(C.createComment(as.reviewer, { revisionId: at.revB, text: paraphrase, discipline: 'Structural' }));
  const hit = dups.find((d) => d.id === revAId);
  assert.ok(hit, 'Paraphrased Rev A comment should be flagged');
  assert.equal(hit.match_kind, 'SEMANTIC');
  assert.equal(hit.rev, 'A');
  assert.equal(hit.same_revision, false);
  assert.ok(hit.similarity !== null && hit.similarity >= C.DUPLICATE_SIMILARITY, `Expected similarity >= ${C.DUPLICATE_SIMILARITY}, got ${hit.similarity}`);
  assert.match(hit.why, /similar wording on Rev A \(\d+% match\)/i);

  // Same-revision check uses the stricter NEAR_DUPLICATE floor so paraphrases below 0.95 do not block distinct same-rev notes.
  const sameRevCreated = await C.createComment(as.reviewer, { revisionId: revA, text: paraphrase, discipline: 'Structural' });
  assert.ok(sameRevCreated.id > 0);

  // Unrelated comment on the same document must NOT trigger a false duplicate warning.
  const created = await C.createComment(as.reviewer, { revisionId: at.revB, text: unrelated, discipline: 'Structural' });
  assert.ok(created.id > 0);
});

test('confirmDuplicate creates separate record and preserves Rev A history; MARK_DUPLICATE links across revisions', async () => {
  const text = 'Battery charger float voltage temperature compensation curve is missing from the DC schedule.';
  const revAId = (await C.createComment(as.reviewer, { revisionId: revA, text, discipline: 'Electrical', confirmDuplicate: true })).id;
  await C.act(as.reviewer, revAId, 'START_REVIEW', {});
  const revAHistoryBefore = await q(dbo, 'select from_status, to_status, action from status_history where comment_id = $1 order by id', [revAId]);

  const revBId = (await C.createComment(as.reviewer, { revisionId: at.revB, text, discipline: 'Electrical', confirmDuplicate: true })).id;
  assert.notEqual(revBId, revAId);

  // Rev A record and its status history remain completely intact.
  const revAAfter = await one(dbo, 'select status, raw_text, duplicate_of from comments where id = $1', [revAId]);
  assert.equal(revAAfter!.status, 'IN_REVIEW');
  assert.equal(revAAfter!.raw_text, text);
  assert.equal(revAAfter!.duplicate_of, null);
  assert.deepEqual(
    await q(dbo, 'select from_status, to_status, action from status_history where comment_id = $1 order by id', [revAId]),
    revAHistoryBefore,
  );

  // Engineer explicitly marks Rev B record as duplicate of Rev A; history is preserved and linked.
  await C.act(as.reviewer, revBId, 'MARK_DUPLICATE', { duplicateOf: C.refOf(revAId), reason: 'Repeated from Rev A issue' });
  const revBAfter = await one(dbo, 'select status, duplicate_of from comments where id = $1', [revBId]);
  assert.equal(revBAfter!.status, 'DUPLICATE');
  assert.equal(revBAfter!.duplicate_of, revAId);
  assert.equal((await one(dbo, 'select status from comments where id = $1', [revAId]))!.status, 'IN_REVIEW');
});

test('disposed comments are excluded from duplicate detection', async () => {
  const text = 'Disposed historical note about emergency lighting battery autonomy calculation.';
  const disposedId = (await C.createComment(as.reviewer, { revisionId: revA, text, discipline: 'Electrical', confirmDuplicate: true })).id;
  await dbo.query(`update comments set disposed_at = now() where id = $1`, [disposedId]);

  const dups = await C.findDuplicates(reads(as.reviewer.user), {
    projectId: at.sub,
    documentId: at.sld,
    revisionId: at.revB,
    externalId: null,
    text,
    vector: null,
  });
  assert.equal(dups.some((d) => d.id === disposedId), false);
});

test('import preview surfaces cross-revision and intra-file duplicates with criteria and requires confirmation', async () => {
  const origText = 'Neutral CT secondary earthing link location is not marked on the protection schematic.';
  const revAId = (await C.createComment(as.reviewer, { revisionId: revA, text: origText, discipline: 'Electrical', confirmDuplicate: true })).id;

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await template()) as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('Comments')!;
  ws.spliceRows(2, 1);
  // Row 2: cross-revision exact match against Rev A comment
  ws.addRow(['', 'NG-SUB-01-EL-SLD-001', 'B', 'Electrical', origText]);
  // Row 3: fresh comment on Rev A
  ws.addRow(['', 'NG-SUB-01-EL-SLD-001', 'A', 'Electrical', 'Diesel generator exhaust silencer acoustic rating is missing from the layout.']);
  // Row 4: intra-file cross-revision exact wording repeat of row 3 on Rev B
  ws.addRow(['', 'NG-SUB-01-EL-SLD-001', 'B', 'Electrical', 'Diesel generator exhaust silencer acoustic rating is missing from the layout.']);

  const bytes = Buffer.from(await wb.xlsx.writeBuffer());
  const source = { kind: 'xlsx' as const, name: 'xrev.xlsx', bytes, input: {} };
  const preview = await previewImport(as.pm, at.sub, source);

  assert.deepEqual(preview.rows.map((r) => r.state), ['DUPLICATE', 'READY', 'DUPLICATE']);
  assert.ok(preview.rows[0].duplicates?.length, 'Row 2 should carry structured duplicates');
  assert.equal(preview.rows[0].duplicates![0].id, revAId);
  assert.equal(preview.rows[0].duplicates![0].rev, 'A');
  assert.equal(preview.rows[0].duplicates![0].same_revision, false);
  assert.equal(preview.rows[0].duplicates![0].match_kind, 'EXACT_TEXT');
  assert.match(preview.rows[0].message, new RegExp(`${C.refOf(revAId)}.*Rev A.*New`, 'i'));

  assert.equal(preview.rows[2].duplicates, undefined);
  assert.match(preview.rows[2].message, /row 3 on Rev A/i);

  // Committing the duplicate row without explicit confirmation is rejected.
  await assert.rejects(
    commitImport(as.pm, at.sub, source, [2]),
    (e: unknown) => e instanceof AppError && e.status === 409,
  );
  // Explicit confirmation creates a separate comment and leaves the Rev A record intact.
  const done = await commitImport(as.pm, at.sub, { ...source, input: { confirmed: '2' } }, [2]);
  assert.equal(done.imported, 1);
  assert.equal((await one(dbo, 'select status from comments where id = $1', [revAId]))!.status, 'NEW');
});

test('customer and document-access isolation: foreign or restricted comments never appear as duplicates', async () => {
  const sharedExt = 'ISO-EXT-999';
  const sharedText = 'Cross-customer isolation check comment with identical wording and external ID.';

  // Created under Helio (different customer & project)
  await C.createComment(as.outsider, { revisionId: helioRev, externalId: sharedExt, text: sharedText, discipline: 'Electrical', confirmDuplicate: true });

  // Northgrid reviewer creating identical text + external ID must NOT see Helio's comment.
  const north = await C.createComment(as.reviewer, { revisionId: at.revB, externalId: sharedExt, text: sharedText, discipline: 'Electrical' });
  assert.ok(north.id > 0);

  // Restricted document inside the same project: engineer without access must NOT see its external ID match.
  const restrictedExt = 'RESTRICTED-EXT-77';
  await C.createComment(as.pm, {
    revisionId: otherDocRev,
    externalId: restrictedExt,
    text: 'Confidential control philosophy note on a limited-access document.',
    discipline: 'Instrumentation & Control',
    confirmDuplicate: true,
  });
  const restrictedDocId = (await one(dbo, `select document_id from revisions where id = $1`, [otherDocRev]))!.document_id;
  await setDocumentAccess(as.pm, restrictedDocId, {
    securityClass: 'RESTRICTED',
    limited: 'on',
    [`user-${as.reviewer.user.id}`]: 'on',
  });

  const allowed = await C.createComment(as.engineer, {
    revisionId: at.revB,
    externalId: restrictedExt,
    text: 'Separate comment on an open drawing reusing a restricted document external ID.',
    discipline: 'Electrical',
  });
  assert.ok(allowed.id > 0);
});
