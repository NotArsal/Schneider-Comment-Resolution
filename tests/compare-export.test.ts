// Unit tests for Rev A vs Rev B comparison CSV and Excel (.xlsx) exports.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { comparisonColumns, comparisonCsv, comparisonWorkbook } from '../lib/export.ts';
import type { CompareRow, RevisionComparison } from '../lib/revisions.ts';

function parseCsv(text: string): string[][] {
  const input = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && input[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function makeRow(overrides: Partial<CompareRow> & Pick<CompareRow, 'id' | 'ref' | 'side' | 'rev' | 'rawText' | 'status' | 'statusLabel'>): CompareRow {
  return {
    revisionId: overrides.side === 'FROM' ? 10 : 11,
    externalId: null,
    discipline: 'Electrical',
    severity: 'MAJOR',
    source: 'MANUAL',
    responsible: 'A. Engineer',
    dueDate: '2026-03-15',
    overdue: false,
    disposed: false,
    matchKind: null,
    matchLabel: null,
    unresolvedState: null,
    unresolvedLabel: null,
    counterpart: null,
    statusDelta: null,
    lastTransition: null,
    historyTrail: null,
    lineage: [],
    ...overrides,
  };
}

function mockComparison(internal = true): RevisionComparison {
  const newRow = makeRow({
    id: 201,
    ref: 'C-0201',
    side: 'TO',
    rev: 'B',
    rawText: '=SUM(A1:A2) Surge arrestor, "bay 4" clearance check.',
    status: 'NEW',
    statusLabel: 'New',
    externalId: 'EXT-201',
    lineage: [
      {
        id: 101,
        ref: 'C-0101',
        rev: 'A',
        docNumber: 'NG-SUB-01-EL-SLD-001',
        sameDocument: true,
        sameComparison: true,
        status: 'IN_REVIEW',
        direction: 'PEER',
        kind: 'RELATED',
        label: 'Related to C-0101 on Rev A',
        reason: 'Same cubicle area',
      },
    ],
    historyTrail: internal ? 'New' : null,
    lastTransition: internal ? { fromStatus: null, toStatus: 'NEW', action: 'CREATE', reason: 'Initial raise', at: '2026-02-15T10:00:00.000Z' } : null,
  });

  const repeatedRow = makeRow({
    id: 202,
    ref: 'C-0202',
    side: 'TO',
    rev: 'B',
    rawText: 'Busbar label for feeder F3 does not match single line schedule.',
    status: 'IN_REVIEW',
    statusLabel: 'In review',
    overdue: true,
    matchKind: 'CARRIED_FORWARD',
    matchLabel: 'Carried forward from C-0102 on Rev A',
    counterpart: { id: 102, ref: 'C-0102', rev: 'A', status: 'SUPERSEDED', statusLabel: 'Superseded', side: 'FROM' },
    statusDelta: { fromStatus: 'SUPERSEDED', toStatus: 'IN_REVIEW', changed: true, summary: 'Superseded → In review' },
    historyTrail: internal ? 'New → In review' : null,
    lastTransition: internal ? { fromStatus: 'NEW', toStatus: 'IN_REVIEW', action: 'START_REVIEW', reason: 'Picked up for Rev B', at: '2026-02-16T09:00:00.000Z' } : null,
    lineage: [
      {
        id: 102,
        ref: 'C-0102',
        rev: 'A',
        docNumber: 'NG-SUB-01-EL-SLD-001',
        sameDocument: true,
        sameComparison: true,
        status: 'SUPERSEDED',
        direction: 'IN',
        kind: 'CARRIED_FROM',
        label: 'Carried forward from C-0102 on Rev A',
      },
    ],
  });

  const unresolvedNotCarried = makeRow({
    id: 101,
    ref: 'C-0101',
    side: 'FROM',
    rev: 'A',
    rawText: 'Cable tray earthing jumper missing along north wall bay 2.',
    status: 'IN_REVIEW',
    statusLabel: 'In review',
    responsible: null,
    dueDate: null,
    unresolvedState: 'OPEN_NOT_CARRIED',
    unresolvedLabel: 'Still open on Rev A (not carried forward to Rev B)',
    historyTrail: internal ? 'New → In review' : null,
  });

  const unresolvedCarriedOpen = makeRow({
    id: 102,
    ref: 'C-0102',
    side: 'FROM',
    rev: 'A',
    rawText: 'Busbar label for feeder F3 does not match single line schedule.',
    status: 'SUPERSEDED',
    statusLabel: 'Superseded',
    disposed: true,
    unresolvedState: 'CARRIED_OPEN',
    unresolvedLabel: 'Carried forward to Rev B as C-0202 (still in review)',
    counterpart: { id: 202, ref: 'C-0202', rev: 'B', status: 'IN_REVIEW', statusLabel: 'In review', side: 'TO' },
    statusDelta: { fromStatus: 'SUPERSEDED', toStatus: 'IN_REVIEW', changed: true, summary: 'Superseded → In review' },
    lineage: [
      {
        id: 202,
        ref: 'C-0202',
        rev: 'B',
        docNumber: 'NG-SUB-01-EL-SLD-001',
        sameDocument: true,
        sameComparison: true,
        status: 'IN_REVIEW',
        direction: 'OUT',
        kind: 'CARRIED_TO',
        label: 'Carried forward as C-0202 on Rev B',
      },
    ],
    historyTrail: internal ? 'New → Superseded' : null,
  });

  const closedFromRow = makeRow({
    id: 103,
    ref: 'C-0103',
    side: 'FROM',
    rev: 'A',
    rawText: 'Title block project code spelling mistake on sheet one.',
    status: 'CLOSED',
    statusLabel: 'Closed',
    severity: 'MINOR',
    historyTrail: internal ? 'New → … → CRS pending → Closed' : null,
    lastTransition: internal ? { fromStatus: 'CRS_PENDING', toStatus: 'CLOSED', action: 'CLOSE', reason: 'Verified against updated drawing', at: '2026-01-20T14:00:00.000Z' } : null,
  });

  const closedToRow = makeRow({
    id: 203,
    ref: 'C-0203',
    side: 'TO',
    rev: 'B',
    rawText: 'Breaker trip unit rating on bay 4 requires update to 800A.',
    status: 'CLOSED',
    statusLabel: 'Closed',
    matchKind: 'EXTERNAL_ID',
    matchLabel: 'Same external ID (EXT-77) as C-0104 on Rev A',
    externalId: 'EXT-77',
    counterpart: { id: 104, ref: 'C-0104', rev: 'A', status: 'SUPERSEDED', statusLabel: 'Superseded', side: 'FROM' },
    statusDelta: { fromStatus: 'SUPERSEDED', toStatus: 'CLOSED', changed: true, summary: 'Superseded → Closed' },
    historyTrail: internal ? 'New → … → CRS pending → Closed' : null,
  });

  const supersededRow = makeRow({
    id: 104,
    ref: 'C-0104',
    side: 'FROM',
    rev: 'A',
    rawText: 'Temporary construction note needs deletion before final issue.',
    status: 'SUPERSEDED',
    statusLabel: 'Superseded',
    disposed: true,
    matchLabel: 'Superseded on Rev A (no carried-forward copy on Rev B)',
    historyTrail: internal ? 'New → Superseded' : null,
    lastTransition: internal ? { fromStatus: 'NEW', toStatus: 'SUPERSEDED', action: 'MARK_SUPERSEDED', reason: 'Replaced by Rev B redraw', at: '2026-02-15T11:00:00.000Z' } : null,
  });

  return {
    project: { id: 1, code: 'NG-SUB-01', name: 'North Grid Substation', status: 'ACTIVE' },
    document: {
      id: 5,
      project_id: 1,
      number: 'NG-SUB-01-EL-SLD-001',
      title: 'Main Single Line Diagram',
      doc_type: 'Drawing',
      discipline: 'Electrical',
      security_class: 'INTERNAL',
      limited: false,
    },
    internal,
    revisions: [
      { id: 10, document_id: 5, rev: 'A', status: 'SUPERSEDED', approval_status: 'APPROVED', effective_date: '2026-01-10', change_summary: 'Issued for review', comment_count: 4 },
      { id: 11, document_id: 5, rev: 'B', status: 'CURRENT', approval_status: 'FOR_REVIEW', effective_date: '2026-02-15', change_summary: 'Issued for construction check', comment_count: 3 },
    ],
    from: { id: 10, document_id: 5, rev: 'A', status: 'SUPERSEDED', approval_status: 'APPROVED', effective_date: '2026-01-10', change_summary: 'Issued for review', comment_count: 4 },
    to: { id: 11, document_id: 5, rev: 'B', status: 'CURRENT', approval_status: 'FOR_REVIEW', effective_date: '2026-02-15', change_summary: 'Issued for construction check', comment_count: 3 },
    sameRevision: false,
    summary: {
      totalFrom: 4,
      totalTo: 3,
      new: 1,
      repeated: 1,
      unresolved: 2,
      closed: 2,
      closedFrom: 1,
      closedTo: 1,
      superseded: 1,
      supersededFrom: 1,
      supersededTo: 0,
    },
    rows: {
      new: [newRow],
      repeated: [repeatedRow],
      unresolved: [unresolvedNotCarried, unresolvedCarriedOpen],
      closed: [closedFromRow, closedToRow],
      superseded: [supersededRow],
    },
  };
}

test('comparisonCsv exports expected columns, row counts, escaping, and formula safety', () => {
  const cmp = mockComparison(true);
  const csv = comparisonCsv(cmp);

  assert.equal(csv.startsWith('\uFEFF'), true, 'CSV should include UTF-8 BOM');
  const parsed = parseCsv(csv);
  const expectedKeys = comparisonColumns(true).map((c) => c.key);

  assert.deepEqual(parsed[0], expectedKeys);
  const expectedDataRows =
    cmp.rows.new.length +
    cmp.rows.repeated.length +
    cmp.rows.unresolved.length +
    cmp.rows.closed.length +
    cmp.rows.superseded.length;
  assert.equal(parsed.length, expectedDataRows + 1);

  const col = (name: string) => expectedKeys.indexOf(name);
  const newCsvRow = parsed[1];
  assert.equal(newCsvRow[col('category')], 'New');
  assert.equal(newCsvRow[col('ref')], 'C-0201');
  assert.equal(newCsvRow[col('external_id')], 'EXT-201');
  assert.equal(newCsvRow[col('rev')], 'B');
  assert.equal(newCsvRow[col('side')], 'TO');
  // Single leading quote neutralizes formula injection without double-escaping.
  assert.equal(newCsvRow[col('raw_text')], "'=SUM(A1:A2) Surge arrestor, \"bay 4\" clearance check.");
  assert.equal(newCsvRow[col('lineage')], 'Related to C-0101 on Rev A (In review) — Same cubicle area');
  assert.equal(newCsvRow[col('last_transition_reason')], 'Initial raise');

  const repeatedCsvRow = parsed[2];
  assert.equal(repeatedCsvRow[col('category')], 'Repeated');
  assert.equal(repeatedCsvRow[col('match_kind')], 'Carried forward');
  assert.equal(repeatedCsvRow[col('counterpart')], 'C-0102 (Rev A · Superseded)');
  assert.equal(repeatedCsvRow[col('status_delta')], 'Superseded → In review');
  assert.equal(repeatedCsvRow[col('overdue')], 'Yes');

  const unresolvedCsvRow = parsed[3];
  assert.equal(unresolvedCsvRow[col('category')], 'Unresolved');
  assert.equal(unresolvedCsvRow[col('unresolved_state')], 'Open · not carried forward');

  const unresolvedCarriedRow = parsed[4];
  assert.equal(unresolvedCarriedRow[col('unresolved_state')], 'Carried forward · open');
  assert.equal(unresolvedCarriedRow[col('disposed')], 'Yes');

  assert.deepEqual(
    parsed.slice(1).map((r) => r[col('category')]),
    ['New', 'Repeated', 'Unresolved', 'Unresolved', 'Closed', 'Closed', 'Superseded'],
  );
});

test('comparisonWorkbook produces formatted Summary and Comparison sheets with expected columns and row counts', async () => {
  const cmp = mockComparison(true);
  const buf = await comparisonWorkbook(cmp);
  assert.ok(buf.length > 0);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);

  assert.deepEqual(wb.worksheets.map((ws) => ws.name), ['Summary', 'Comparison']);

  const summaryWs = wb.getWorksheet('Summary')!;
  const summaryMap = new Map<string, unknown>();
  summaryWs.eachRow((row) => {
    const k = row.getCell(1).value;
    const v = row.getCell(2).value;
    if (typeof k === 'string') summaryMap.set(k, v);
  });

  assert.equal(summaryMap.get('Project'), 'NG-SUB-01 — North Grid Substation');
  assert.equal(summaryMap.get('Document'), 'NG-SUB-01-EL-SLD-001 — Main Single Line Diagram');
  assert.equal(summaryMap.get('Total on Rev A'), 4);
  assert.equal(summaryMap.get('Total on Rev B'), 3);
  assert.equal(summaryMap.get('New'), 1);
  assert.equal(summaryMap.get('Repeated'), 1);
  assert.equal(summaryMap.get('Unresolved'), 2);
  assert.equal(summaryMap.get('Closed'), 2);
  assert.equal(summaryMap.get('Closed (Rev A)'), 1);
  assert.equal(summaryMap.get('Closed (Rev B)'), 1);
  assert.equal(summaryMap.get('Superseded'), 1);
  assert.equal(summaryMap.get('Superseded (Rev A)'), 1);
  assert.equal(summaryMap.get('Superseded (Rev B)'), 0);

  const detailWs = wb.getWorksheet('Comparison')!;
  const expectedHeaders = comparisonColumns(true).map((c) => c.header);
  const actualHeaders = expectedHeaders.map((_, i) => detailWs.getRow(1).getCell(i + 1).value);
  assert.deepEqual(actualHeaders, expectedHeaders);

  const expectedDataRows =
    cmp.rows.new.length +
    cmp.rows.repeated.length +
    cmp.rows.unresolved.length +
    cmp.rows.closed.length +
    cmp.rows.superseded.length;
  assert.equal(detailWs.rowCount, expectedDataRows + 1);
  assert.equal(detailWs.views[0]?.state, 'frozen');

  const hIdx = (name: string) => expectedHeaders.indexOf(name) + 1;
  assert.equal(detailWs.getRow(2).getCell(hIdx('Category')).value, 'New');
  assert.equal(detailWs.getRow(2).getCell(hIdx('Comment text')).value, "'=SUM(A1:A2) Surge arrestor, \"bay 4\" clearance check.");
  assert.equal(detailWs.getRow(3).getCell(hIdx('Status delta')).value, 'Superseded → In review');
  assert.equal(detailWs.getRow(3).getCell(hIdx('Counterpart')).value, 'C-0102 (Rev A · Superseded)');
  assert.equal(detailWs.getRow(3).getCell(hIdx('Lineage')).value, 'Carried forward from C-0102 on Rev A (Superseded)');
  assert.equal(detailWs.getRow(7).getCell(hIdx('Category')).value, 'Closed');
  assert.equal(detailWs.getRow(7).getCell(hIdx('Match kind')).value, 'Same external ID');
  assert.equal(detailWs.getRow(8).getCell(hIdx('Category')).value, 'Superseded');
  assert.equal(detailWs.getRow(8).getCell(hIdx('Last transition reason')).value, 'Replaced by Rev B redraw');
});

test('non-internal exports omit internal history columns and empty diffs export cleanly', async () => {
  const nonInternal = mockComparison(false);
  const csvRows = parseCsv(comparisonCsv(nonInternal));
  assert.ok(!csvRows[0].includes('history_trail'));
  assert.ok(!csvRows[0].includes('last_transition_reason'));

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await comparisonWorkbook(nonInternal)) as unknown as ArrayBuffer);
  const headers = comparisonColumns(false).map((c) => c.header);
  const actualHeaders = headers.map((_, i) => wb.getWorksheet('Comparison')!.getRow(1).getCell(i + 1).value);
  assert.deepEqual(actualHeaders, headers);
  assert.ok(!actualHeaders.includes('History trail'));
  assert.ok(!actualHeaders.includes('Last transition reason'));

  const empty: RevisionComparison = {
    ...mockComparison(true),
    summary: {
      totalFrom: 0, totalTo: 0,
      new: 0, repeated: 0, unresolved: 0,
      closed: 0, closedFrom: 0, closedTo: 0,
      superseded: 0, supersededFrom: 0, supersededTo: 0,
    },
    rows: { new: [], repeated: [], unresolved: [], closed: [], superseded: [] },
  };
  assert.equal(parseCsv(comparisonCsv(empty)).length, 1);
  const emptyWb = new ExcelJS.Workbook();
  await emptyWb.xlsx.load((await comparisonWorkbook(empty)) as unknown as ArrayBuffer);
  assert.equal(emptyWb.getWorksheet('Comparison')!.rowCount, 1);
});
