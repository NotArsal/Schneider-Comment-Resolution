// Unit tests for lib/excel/validate.ts, lib/excel/inspect.ts, and lib/excel/roundtrip.ts.
// Programmatically generates tricky .xlsx, protected, encrypted/OLE2, and macro-bearing ZIP fixtures.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { AppError } from '../lib/errors.ts';
import { inspectWorkbook } from '../lib/excel/inspect.ts';
import { exportRoundTripWorkbook, extractRowsWithMapping, type TemplateMappingSpec } from '../lib/excel/roundtrip.ts';
import { validateExcelBuffer } from '../lib/excel/validate.ts';

/** Builds a minimal valid uncompressed ZIP buffer containing the given entry names. */
function buildZipWithEntries(entries: { name: string; content: string }[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.from(entry.content, 'utf8');

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    localParts.push(local, dataBuf);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(0, 12);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(dataBuf.length, 20);
    cd.writeUInt32LE(dataBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + dataBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function buildTrickyWorkbook({ protect = false } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  // Sheet 1: Extra untouched sheet
  const cover = wb.addWorksheet('Cover Notes');
  cover.getCell('A1').value = 'Keep this sheet untouched';
  cover.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FF007A33' } };

  // Sheet 2: Main log with banner, multi-row merged headers, styled rows, validation, and formulas
  const ws = wb.addWorksheet('LogSheet');
  ws.getColumn(1).width = 16;
  ws.getColumn(2).width = 42;
  ws.getColumn(3).width = 40;
  ws.getColumn(4).width = 18;
  ws.getColumn(5).width = 12;
  ws.getColumn(6).width = 12;
  ws.getColumn(7).width = 20;

  // Banner row (row 1)
  ws.mergeCells('A1:G1');
  ws.getCell('A1').value = 'Customer Comment Register';
  ws.getCell('A1').font = { bold: true, size: 15 };

  // Multi-row merged headers (rows 2-3)
  ws.mergeCells('A2:A3');
  ws.getCell('A2').value = 'ID';
  ws.mergeCells('B2:D2');
  ws.getCell('B2').value = 'Review Details';
  ws.getCell('B3').value = 'Comment';
  ws.getCell('C3').value = 'Response';
  ws.getCell('D3').value = 'Location';
  ws.mergeCells('E2:F2');
  ws.getCell('E2').value = 'Metrics';
  ws.getCell('E3').value = 'Hours';
  ws.getCell('F3').value = 'Score';
  ws.mergeCells('G2:G3');
  ws.getCell('G2').value = 'Engineering Status';

  const border = {
    top: { style: 'thin' as const, color: { argb: 'FF333333' } },
    bottom: { style: 'thin' as const, color: { argb: 'FF333333' } },
    left: { style: 'thin' as const, color: { argb: 'FF333333' } },
    right: { style: 'thin' as const, color: { argb: 'FF333333' } },
  };
  const dataFill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFEEF6F0' } };

  // Data row 4
  const r4 = ws.getRow(4);
  r4.height = 28;
  r4.values = ['EXT-1', 'Transformer temperature alarm contact missing.', 'Pending reply', 'Sheet 2', 3, { formula: 'E4*2', result: 6 }, 'Open'];
  for (let c = 1; c <= 7; c++) {
    r4.getCell(c).fill = dataFill;
    r4.getCell(c).border = border;
    r4.getCell(c).font = { name: 'Calibri', size: 11 };
  }

  // Data row 5
  const r5 = ws.getRow(5);
  r5.height = 28;
  r5.values = ['EXT-2', 'Busbar clearance diagram needs dimension callout.', '', 'Sheet 4', 5, { formula: 'E5*2', result: 10 }, 'Open'];
  for (let c = 1; c <= 7; c++) {
    r5.getCell(c).fill = dataFill;
    r5.getCell(c).border = border;
    r5.getCell(c).font = { name: 'Calibri', size: 11, color: { argb: 'FF16221D' } };
  }

  // Formula-only summary row 6
  ws.getCell('E6').value = { formula: 'SUM(E4:E5)', result: 8 };
  ws.getCell('F6').value = { formula: 'SUM(F4:F5)', result: 16 };

  // Data validation on Engineering Status column
  ws.getCell('G4').dataValidation = {
    type: 'list',
    allowBlank: true,
    formulae: ['"Open,In Review,Closed"'],
  };

  if (protect) {
    await ws.protect('test-pw', { selectLockedCells: true });
  }

  // Sheet 3: Revision History
  const revWs = wb.addWorksheet('Rev History');
  revWs.getRow(1).values = ['Date', 'Revision', 'Summary', 'Author'];
  revWs.getRow(2).values = ['2026-12-01', 'A', 'Initial issue', 'Alice'];
  revWs.getRow(2).height = 22;
  for (let c = 1; c <= 4; c++) {
    revWs.getRow(2).getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E1' } };
    revWs.getRow(2).getCell(c).border = border;
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('validateExcelBuffer rejects encrypted OLE2 buffers, .xlsm extensions, and xl/vbaProject.bin ZIPs', async () => {
  // OLE2 encrypted/password-protected magic bytes D0 CF 11 E0
  const ole2 = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
  assert.throws(
    () => validateExcelBuffer(ole2, 'protected.xlsx'),
    (e: unknown) => e instanceof AppError && e.status === 400 && /password-protected|OLE2/i.test(e.message),
  );

  // Macro-enabled extension
  const zipOk = buildZipWithEntries([{ name: '[Content_Types].xml', content: '<Types/>' }]);
  assert.throws(
    () => validateExcelBuffer(zipOk, 'macro.xlsm'),
    (e: unknown) => e instanceof AppError && e.status === 400 && /macro/i.test(e.message),
  );

  // ZIP disguising as .xlsx containing xl/vbaProject.bin
  const macroZip = buildZipWithEntries([
    { name: '[Content_Types].xml', content: '<Types/>' },
    { name: 'xl/vbaProject.bin', content: 'FAKE_VBA_PAYLOAD' },
  ]);
  assert.throws(
    () => validateExcelBuffer(macroZip, 'disguised.xlsx'),
    (e: unknown) => e instanceof AppError && e.status === 400 && /vbaProject\.bin|macro/i.test(e.message),
  );

  // OOXML Agile EncryptedPackage inside ZIP
  const encZip = buildZipWithEntries([
    { name: 'EncryptionInfo', content: 'enc' },
    { name: 'EncryptedPackage', content: 'pkg' },
  ]);
  assert.throws(
    () => validateExcelBuffer(encZip, 'agile.xlsx'),
    (e: unknown) => e instanceof AppError && e.status === 400 && /password-protected|encrypted/i.test(e.message),
  );

  // Valid .xlsx whose cell text literally mentions "xl/vbaProject.bin" must NOT be falsely rejected!
  const wbText = new ExcelJS.Workbook();
  wbText.addWorksheet('Notes').getCell('A1').value = 'Reject uploads containing xl/vbaProject.bin macros.';
  const textBuf = Buffer.from(await wbText.xlsx.writeBuffer());
  assert.doesNotThrow(() => validateExcelBuffer(textBuf, 'notes.xlsx'));
});

test('inspectWorkbook resolves multi-row merged headers, formulas, protection warnings, and 5-row preview', async () => {
  const buf = await buildTrickyWorkbook({ protect: true });
  const info = await inspectWorkbook(buf, 'tricky.xlsx');

  assert.equal(info.sheetCount, 3);
  assert.equal(info.hasProtectedSheets, true);
  assert.deepEqual(info.protectedSheets, ['LogSheet']);
  assert.ok(info.warnings.some((w) => /protection/i.test(w)));

  const log = info.sheets.find((s) => s.name === 'LogSheet')!;
  assert.ok(log);
  assert.equal(log.protected, true);
  assert.equal(log.headerRowStart, 2);
  assert.equal(log.headerRowEnd, 3);
  assert.equal(log.dataStartRow, 4);
  assert.deepEqual(
    log.columns.map((c) => c.header),
    [
      'ID',
      'Review Details > Comment',
      'Review Details > Response',
      'Review Details > Location',
      'Metrics > Hours',
      'Metrics > Score',
      'Engineering Status',
    ],
  );
  assert.ok(log.merges.includes('B2:D2'));
  assert.ok(log.merges.includes('A2:A3'));
  assert.ok(log.formulaCount >= 4);
  assert.ok(log.formulas.some((f) => f.address === 'F4' && f.formula === 'E4*2'));
  assert.ok(log.formulas.some((f) => f.address === 'E6' && f.formula === 'SUM(E4:E5)'));
  assert.equal(log.sampleRows.length, 2);
  assert.equal(log.sampleRows[0].values.A, 'EXT-1');
  assert.equal(log.sampleRows[0].values.F, 6);
});

test('round-trip import and export preserves untouched sheets, styles, widths, data validations, formulas, and appends revision row', async () => {
  const original = await buildTrickyWorkbook();
  const mapping: TemplateMappingSpec = {
    sheetName: 'LogSheet',
    headerRowStart: 2,
    headerRowEnd: 3,
    dataStartRow: 4,
    columnMap: {
      externalId: 'ID',
      commentText: 'Review Details > Comment',
      responseText: 'Review Details > Response',
      location: 'Review Details > Location',
      // Deliberately map status to column F (formula column) to prove formula cells are NEVER overwritten!
      status: 'Metrics > Score',
      priority: 'Engineering Status',
    },
    revisionSheetConfig: {
      sheetName: 'Rev History',
      startRow: 2,
      dateColumn: 'A',
      revisionColumn: 'B',
      summaryColumn: 'C',
      authorColumn: 'D',
    },
  };

  // Import using resolved multi-row headers (no hardcoded letters).
  const imported = await extractRowsWithMapping(original, mapping, 'tricky.xlsx');
  assert.equal(imported.rows.length, 2);
  assert.equal(imported.rows[0].externalId, 'EXT-1');
  assert.equal(imported.rows[0].commentText, 'Transformer temperature alarm contact missing.');
  assert.equal(imported.rows[0].location, 'Sheet 2');

  // Round-trip export: update EXT-1 in place, append new EXT-3, write revision history row.
  const exported = await exportRoundTripWorkbook(
    original,
    mapping,
    [
      {
        externalId: 'EXT-1',
        responseText: 'Alarm contact added on Sheet 2 Rev B.',
        status: 'Closed', // targets formula column F4 — MUST BE SKIPPED
        priority: 'Closed',
      },
      {
        rowNumber: 6, // targets formula-only SUM summary row 6 — MUST BE SKIPPED
        commentText: 'Must not write onto totals row',
      },
      {
        externalId: 'EXT-3',
        commentText: 'Added earthing stud detail for panel door.',
        responseText: 'Included on Rev B.',
        location: 'Sheet 6',
        priority: 'Open',
      },
    ],
    {
      date: '2026-12-26',
      revision: 'B',
      summary: 'Updated 1 row, appended 1 row',
      author: 'Bob',
    },
    'tricky.xlsx',
  );

  assert.equal(exported.updatedRows, 1);
  assert.equal(exported.appendedRows, 1);
  assert.ok(exported.skippedFormulas.some((sf) => sf.address === 'F4' && sf.field === 'status'));
  assert.ok(exported.skippedFormulas.some((sf) => sf.row === 6 && sf.field === 'row'));
  assert.equal(exported.revisionRowAppended, 3);

  // Reload exported buffer with exceljs and verify every preservation invariant.
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(exported.buffer as unknown as ArrayBuffer);

  // 1. Extra untouched sheet preserved
  const cover2 = wb2.getWorksheet('Cover Notes')!;
  assert.equal(cover2.getCell('A1').value, 'Keep this sheet untouched');
  assert.equal(cover2.getCell('A1').font?.bold, true);

  // 2. Column widths, merges, data validations preserved
  const ws2 = wb2.getWorksheet('LogSheet')!;
  assert.equal(ws2.getColumn(2).width, 42);
  assert.ok((ws2.model.merges ?? []).includes('B2:D2'));
  assert.equal(ws2.getCell('G4').dataValidation?.type, 'list');

  // 3. Updated row modified in place, formula cell F4 NEVER overwritten
  assert.equal(ws2.getCell('C4').value, 'Alarm contact added on Sheet 2 Rev B.');
  assert.equal(ws2.getCell('G4').value, 'Closed');
  assert.equal(ws2.getCell('F4').type, ExcelJS.ValueType.Formula);
  assert.equal((ws2.getCell('F4').value as { formula: string }).formula, 'E4*2');

  // 4. Summary totals row 6 preserved intact; new row appended after it at row 7 with cloned style
  assert.equal(ws2.getCell('B6').value, null);
  assert.equal(ws2.getCell('E6').type, ExcelJS.ValueType.Formula);
  assert.equal((ws2.getCell('E6').value as { formula: string }).formula, 'SUM(E4:E5)');
  assert.equal(ws2.getCell('A7').value, 'EXT-3');
  assert.equal(ws2.getCell('B7').value, 'Added earthing stud detail for panel door.');
  assert.equal((ws2.getCell('A7').fill as { fgColor?: { argb?: string } })?.fgColor?.argb, 'FFEEF6F0');
  assert.equal(ws2.getRow(7).height, 28);

  // 5. Revision history row appended with cloned styling
  const rev2 = wb2.getWorksheet('Rev History')!;
  assert.equal(rev2.getCell('A3').value, '2026-12-26');
  assert.equal(rev2.getCell('B3').value, 'B');
  assert.equal(rev2.getCell('C3').value, 'Updated 1 row, appended 1 row');
  assert.equal(rev2.getCell('D3').value, 'Bob');
  assert.equal((rev2.getCell('A3').fill as { fgColor?: { argb?: string } })?.fgColor?.argb, 'FFFFF8E1');
  assert.equal(rev2.getRow(3).height, 22);
});
