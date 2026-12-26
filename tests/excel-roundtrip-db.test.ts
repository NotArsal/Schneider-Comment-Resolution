// Integration & migration tests for template_mappings (migration 021) and round-trip Excel service (Obs. #5).
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { as, at, dbo, fails, one, q, start, stop } from './harness.ts';

const {
  createTemplateMapping,
  deleteTemplateMapping,
  exportRoundTripWithMapping,
  importCommentsWithMapping,
  inspectUploadedTemplate,
  listTemplateMappings,
  updateTemplateMapping,
} = await import('../lib/excel/roundtrip.ts');
const { setup } = await import('../db/setup.ts');
const { seed } = await import('../db/seed.ts');

before(start);
after(stop);

async function makeSimpleCustomerWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Comments Log');
  ws.getRow(1).values = ['Ref ID', 'Document', 'Rev', 'Discipline', 'Comment Text', 'Our Reply', 'Score'];
  ws.getRow(2).values = [
    'CUST-101',
    'NG-SUB-01-EL-SLD-001',
    'B',
    'Electrical',
    'Verify earth switch interlock timing on feeder bay 2.',
    '',
    { formula: '1+1', result: 2 },
  ];
  ws.getRow(2).getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF4EC' } };
  const hist = wb.addWorksheet('RevLog');
  hist.getRow(1).values = ['Date', 'Rev', 'Note', 'By'];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('migration 021 is idempotent on a fresh install', async () => {
  const sql = await readFile(new URL('../db/migrations/021_template_mappings.sql', import.meta.url), 'utf8');
  await dbo.query(sql);
  const tbl = await one(
    dbo,
    `select table_name from information_schema.tables where table_schema = 'public' and table_name = 'template_mappings'`,
  );
  assert.ok(tbl);
});

test('migration 021 upgrades an existing pre-021 database with data intact', async () => {
  const owner = new URL(process.env.DATABASE_OWNER_URL!);
  const app = new URL(process.env.DATABASE_URL!);
  owner.pathname = app.pathname = '/ecp_mig021_test';
  const adminUrl = new URL(owner.href);
  adminUrl.pathname = '/postgres';

  const admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  await admin.query('drop database if exists ecp_mig021_test with (force)');
  await admin.query('create database ecp_mig021_test');
  await admin.end();

  const c = new pg.Client({ connectionString: owner.href });
  try {
    await c.connect();
    await c.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
    await c.query('create table schema_migrations (name text primary key, at timestamptz not null default now())');
    const files = (await readdir(new URL('../db/migrations/', import.meta.url)))
      .filter((f) => f.endsWith('.sql') && f < '021_')
      .sort();
    for (const f of files) {
      await c.query(await readFile(new URL(`../db/migrations/${f}`, import.meta.url), 'utf8'));
      await c.query('insert into schema_migrations (name) values ($1)', [f]);
    }
    const pw = decodeURIComponent(new URL(app.href).password);
    await c.query(`alter role ecp_app password ${c.escapeLiteral(pw)}`);
    await c.query(`grant connect on database ecp_mig021_test to ecp_app`);
    await seed(c);
    const beforeDocs = (await c.query('select count(*)::int as n from documents')).rows[0].n;
    const beforeComments = (await c.query('select count(*)::int as n from comments')).rows[0].n;
    await c.end();

    const applied = await setup(owner.href, app.href, 'migrate');
    assert.deepEqual(applied, ['021_template_mappings.sql']);

    const check = new pg.Client({ connectionString: owner.href });
    await check.connect();
    try {
      assert.equal((await check.query('select count(*)::int as n from documents')).rows[0].n, beforeDocs);
      assert.equal((await check.query('select count(*)::int as n from comments')).rows[0].n, beforeComments);
      assert.equal((await check.query('select count(*)::int as n from template_mappings')).rows[0].n, 0);
    } finally {
      await check.end();
    }
  } finally {
    const drop = new pg.Client({ connectionString: adminUrl.href });
    await drop.connect();
    await drop.query('drop database if exists ecp_mig021_test with (force)');
    await drop.end();
  }
});

test('template mapping CRUD, RBAC, import, and style/formula-preserving round-trip export', async () => {
  const buf = await makeSimpleCustomerWorkbook();

  // Inspect template
  const inspection = await inspectUploadedTemplate(as.pm, at.sub, buf, 'customer-crs.xlsx');
  assert.equal(inspection.sheetCount, 2);
  assert.equal(inspection.sheets[0].name, 'Comments Log');

  // Engineer cannot create mappings
  await fails(
    403,
    createTemplateMapping(
      as.engineer,
      at.sub,
      {
        name: 'Forbidden',
        sheetName: 'Comments Log',
        headerRowStart: 1,
        headerRowEnd: 1,
        dataStartRow: 2,
        columnMap: { commentText: 'Comment Text' },
      },
      buf,
      'customer-crs.xlsx',
    ),
  );

  // Create reusable mapping for customer
  const created = await createTemplateMapping(
    as.pm,
    at.sub,
    {
      name: 'Customer Alpha CRS',
      customerName: 'Alpha Grid',
      sheetName: 'Comments Log',
      headerRowStart: 1,
      headerRowEnd: 1,
      dataStartRow: 2,
      columnMap: {
        externalId: 'Ref ID',
        documentNumber: 'Document',
        revision: 'Rev',
        discipline: 'Discipline',
        commentText: 'Comment Text',
        responseText: 'Our Reply',
        status: 'Score', // targets formula cell G2 -> must stay skipped!
      },
      revisionSheetConfig: {
        sheetName: 'RevLog',
        startRow: 2,
        dateColumn: 'A',
        revisionColumn: 'B',
        summaryColumn: 'C',
        authorColumn: 'D',
      },
    },
    buf,
    'customer-crs.xlsx',
  );
  assert.equal(created.customer_name, 'Alpha Grid');

  const listed = await listTemplateMappings(as.reviewer.user, at.sub, 'alpha grid');
  assert.equal(listed.length, 1);

  // Update mapping name
  const updated = await updateTemplateMapping(as.pm, created.id, { name: 'Customer Alpha CRS v2' });
  assert.equal(updated.name, 'Customer Alpha CRS v2');

  // Import comment using the saved mapping
  const imported = await importCommentsWithMapping(as.pm, created.id, buf, 'incoming.xlsx');
  assert.equal(imported.imported, 1);
  assert.equal(imported.skipped.length, 0);

  // Round-trip export back into the ORIGINAL template
  const exported = await exportRoundTripWithMapping(as.pm, created.id, {
    revisionLabel: 'B',
    summary: 'Round-trip verification',
  });
  assert.equal(exported.updatedRows, 1);
  assert.ok(exported.skippedFormulas.some((s) => s.address === 'G2'));
  assert.equal(exported.revisionRowAppended, 2);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(exported.buffer as unknown as ArrayBuffer);
  const ws = wb.getWorksheet('Comments Log')!;
  assert.equal(ws.getCell('G2').type, ExcelJS.ValueType.Formula);
  assert.equal((ws.getCell('A2').fill as { fgColor?: { argb?: string } })?.fgColor?.argb, 'FFEAF4EC');
  const hist = wb.getWorksheet('RevLog')!;
  assert.equal(hist.getCell('B2').value, 'B');
  assert.equal(hist.getCell('C2').value, 'Round-trip verification');

  // Verify audit log entries recorded
  const audits = await q(dbo, `select action from audit_log where entity = 'template_mapping' and entity_id = $1`, [created.id]);
  const actions = new Set(audits.map((a) => a.action));
  assert.ok(actions.has('CREATE') && actions.has('UPDATE') && actions.has('EXPORT'));

  // Delete mapping
  await deleteTemplateMapping(as.pm, created.id);
  assert.equal((await listTemplateMappings(as.pm.user, at.sub)).length, 0);
});
