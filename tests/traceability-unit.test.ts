// Pure unit tests for clause/requirement extraction (lib/references.ts) and precedence-aware conflict engine (lib/conflicts.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractReferences, extractReferencesFromPages } from '../lib/references.ts';
import { detectCrossDocumentConflicts, resolvePrecedence } from '../lib/conflicts.ts';

test('extractReferences: standard prefixed clauses and standalone hierarchical headings', () => {
  const pageText = [
    '4.2.1 Short-Circuit Withstand',
    'Per Clause 4.2.1(a), Sec. 3.1.4, Section 7.2, Cl. 9.4, and § 5.2.1 the busbar shall comply.',
    'See also §§ 6.1 for earthing clearance.',
    '3.1 General Scope',
  ].join('\n');

  const refs = extractReferences(pageText, 4);
  const clauses = refs.filter((r) => r.kind === 'clause');
  const normSet = new Set(clauses.map((c) => c.normalized));

  assert.ok(normSet.has('4.2.1'), 'standalone heading 4.2.1');
  assert.ok(normSet.has('4.2.1(a)'), 'prefixed sub-clause 4.2.1(a)');
  assert.ok(normSet.has('3.1.4'), 'Sec. 3.1.4');
  assert.ok(normSet.has('7.2'), 'Section 7.2');
  assert.ok(normSet.has('9.4'), 'Cl. 9.4');
  assert.ok(normSet.has('5.2.1'), '§ 5.2.1');
  assert.ok(normSet.has('6.1'), '§§ 6.1');
  assert.ok(normSet.has('3.1'), 'standalone heading 3.1 Scope');
  assert.ok(clauses.every((c) => c.page === 4 && c.excerpt.length > 0));
});

test('extractReferences: deduplicates equivalent normalized clause forms on same page', () => {
  const text = 'Clause 4.2.1 defines the rating. See Sec. 4.2.1 and § 4.2.1 for details.';
  const clauses = extractReferences(text, 2).filter((r) => r.kind === 'clause');
  assert.equal(clauses.length, 1);
  assert.equal(clauses[0].normalized, '4.2.1');
  assert.equal(clauses[0].page, 2);
});

test('extractReferences: generic requirement IDs and configurable custom patterns', () => {
  const text = 'Satisfies REQ-001, (R-12), [SPEC-4.2], SPEC-4.2.1, and req-001 repeated plus FR-045.';
  const reqs = extractReferences(text, 1).filter((r) => r.kind === 'requirement_id');
  assert.deepEqual(
    reqs.map((r) => r.normalized).sort(),
    ['FR-045', 'R-12', 'REQ-001', 'SPEC-4.2', 'SPEC-4.2.1'],
  );

  // Custom project-specific requirement pattern
  const custom = extractReferences('Tag: SCHN_9042 and SCHN_108.', 3, {
    requirementPatterns: [/\b(SCHN_\d{2,6})\b/g],
  });
  assert.deepEqual(
    custom.map((r) => [r.kind, r.normalized, r.page]),
    [
      ['requirement_id', 'SCHN_9042', 3],
      ['requirement_id', 'SCHN_108', 3],
    ],
  );
});

test('extractReferences: rejects noisy/malformed PDF text, units, dates, IPs, and doc number slices', () => {
  const noisy = [
    'Malformed Clause 4..2, Clause 4.2.a, Sec. ... and Clause abc should not match.',
    'Cable cross section 240 mm² and section 31.5 kA must not be extracted as clauses.',
    '31.5 kA fault rating at 50.0 Hz and 240 mm² cable.',
    '12.04.26',
    '192.168.1.1',
    '10.0.0.1 host IP gateway',
    '3.1',
    'Document NG-SUB-01-EL-SLD-001 Rev B cites IEC-61850, IEEE-1584, FIG-12, TAB-3, REV-02.',
    '2026.12.26 issue date.',
    '1.2.3.4.5.6 corrupted OCR header',
  ].join('\n');

  const refs = extractReferences(noisy, 7);
  assert.deepEqual(refs, []);
});

test('extractReferences: handles long pathological strings in linear time without backtracking', () => {
  const longLine = `Clause ${'1.'.repeat(50)} ${'REQ-'.repeat(50)} ${'a '.repeat(2000)}`;
  const t0 = performance.now();
  const refs = extractReferences(longLine, 1);
  const elapsedMs = performance.now() - t0;
  assert.deepEqual(refs, []);
  assert.ok(elapsedMs < 100, `Expected linear runtime <100ms, got ${elapsedMs}ms`);
});

test('extractReferencesFromPages preserves 1-indexed page numbers', () => {
  const refs = extractReferencesFromPages(['', 'Clause 2.1 requires REQ-10.', '§ 8.3 references R-5.']);
  assert.deepEqual(
    refs.map((r) => [r.page, r.kind, r.normalized]),
    [
      [2, 'clause', '2.1'],
      [2, 'requirement_id', 'REQ-10'],
      [3, 'clause', '8.3'],
      [3, 'requirement_id', 'R-5'],
    ],
  );
});

test('resolvePrecedence: lower rank wins (superseded), equal or null ranks are ambiguous_equal_rank', () => {
  assert.deepEqual(resolvePrecedence({ id: 10, precedenceRank: 1 }, { id: 20, precedenceRank: 2 }), {
    precedenceStatus: 'superseded',
    winningDocId: 10,
    supersededDocId: 20,
  });
  assert.deepEqual(resolvePrecedence({ id: 10, precedenceRank: 3 }, { id: 20, precedenceRank: 1 }), {
    precedenceStatus: 'superseded',
    winningDocId: 20,
    supersededDocId: 10,
  });
  assert.deepEqual(resolvePrecedence({ id: 10, precedenceRank: 2 }, { id: 20, precedenceRank: 2 }), {
    precedenceStatus: 'ambiguous_equal_rank',
    winningDocId: null,
    supersededDocId: null,
  });
  assert.deepEqual(resolvePrecedence({ id: 10, precedenceRank: 1 }, { id: 20, precedenceRank: null }), {
    precedenceStatus: 'ambiguous_equal_rank',
    winningDocId: null,
    supersededDocId: null,
  });
  assert.deepEqual(resolvePrecedence({ id: 10, precedenceRank: null }, { id: 20, precedenceRank: null }), {
    precedenceStatus: 'ambiguous_equal_rank',
    winningDocId: null,
    supersededDocId: null,
  });
});

test('detectCrossDocumentConflicts: flags superseded vs ambiguous_equal_rank, attaches citations, skips self pairs', () => {
  const conflicts = detectCrossDocumentConflicts([
    {
      documentId: 1,
      revisionId: 101,
      chunkId: 1001,
      docCategory: 'Contract Spec',
      precedenceRank: 1,
      page: 4,
      body: 'Clause 4.2.1 (REQ-001): The switchgear short circuit rating shall be 40 kA for 1 s.',
    },
    {
      documentId: 2,
      revisionId: 201,
      chunkId: 2001,
      docCategory: 'Datasheet',
      precedenceRank: 2,
      page: 9,
      body: 'Sec. 6.3 (REQ-014): The switchgear short circuit rating shall be 31.5 kA for 1 s.',
    },
    {
      documentId: 3,
      revisionId: 301,
      chunkId: 3001,
      docCategory: 'Datasheet',
      precedenceRank: 2,
      page: 2,
      body: '§ 2.1 (R-9): The switchgear short circuit rating shall be 25 kA for 1 s.',
    },
    // Same doc 1 chunk — must NOT trigger self-conflict
    {
      documentId: 1,
      revisionId: 101,
      chunkId: 1002,
      docCategory: 'Contract Spec',
      precedenceRank: 1,
      page: 5,
      body: 'The switchgear short circuit rating shall be 50 kA for 1 s.',
    },
  ]);

  // Expected unique cross-doc pairs: (1,2) superseded, (1,3) superseded, (2,3) ambiguous_equal_rank,
  // plus (1[chunk 1002], 2) superseded and (1[chunk 1002], 3) superseded. No (1,1) self pair!
  assert.ok(conflicts.every((c) => c.docAId < c.docBId));

  const pair12 = conflicts.find((c) => c.chunkAId === 1001 && c.chunkBId === 2001)!;
  assert.ok(pair12);
  assert.equal(pair12.unit, 'kA');
  assert.equal(pair12.precedenceStatus, 'superseded');
  assert.equal(pair12.winningDocId, 1);
  assert.equal(pair12.supersededDocId, 2);
  assert.equal(pair12.refAClause, '4.2.1');
  assert.equal(pair12.refAReqId, 'REQ-001');
  assert.equal(pair12.refAPage, 4);
  assert.equal(pair12.refBClause, '6.3');
  assert.equal(pair12.refBReqId, 'REQ-014');
  assert.equal(pair12.refBPage, 9);

  const pair23 = conflicts.find((c) => c.chunkAId === 2001 && c.chunkBId === 3001)!;
  assert.ok(pair23);
  assert.equal(pair23.precedenceStatus, 'ambiguous_equal_rank');
  assert.equal(pair23.winningDocId, null);
  assert.equal(pair23.supersededDocId, null);
  assert.equal(pair23.refAClause, '6.3');
  assert.equal(pair23.refBClause, '2.1');
  assert.equal(pair23.refBReqId, 'R-9');
});
