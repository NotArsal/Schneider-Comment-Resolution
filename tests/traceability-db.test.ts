// Integration & migration tests for Generic Requirement Traceability & Conflict Engine (Obs. #4).
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { as, at, dbo, fails, one, q, start, stop } from './harness.ts';

const {
  decideConflict,
  deleteProjectDocCategory,
  listProjectConflicts,
  listProjectDocCategories,
  scanProjectConflicts,
  setDocumentPrecedence,
  setProjectDocCategory,
} = await import('../lib/conflicts.ts');
const { setDocumentAccess } = await import('../lib/projects.ts');
const { setup } = await import('../db/setup.ts');
const { seed } = await import('../db/seed.ts');

before(start);
after(stop);

test('migration 020 is idempotent on a fresh install', async () => {
  const sql = await readFile(new URL('../db/migrations/020_requirement_traceability_conflicts.sql', import.meta.url), 'utf8');
  // Re-applying migration 020 directly must succeed cleanly without errors or duplicate policies/tables.
  await dbo.query(sql);

  const tables = await q<{ table_name: string }>(
    dbo,
    `select table_name from information_schema.tables
     where table_schema = 'public' and table_name in ('project_doc_categories', 'extracted_references', 'conflict_assessments')
     order by table_name`,
  );
  assert.deepEqual(
    tables.map((t) => t.table_name),
    ['conflict_assessments', 'extracted_references', 'project_doc_categories'],
  );
});

test('migration 020 upgrades an existing pre-020 database with data intact', async () => {
  const owner = new URL(process.env.DATABASE_OWNER_URL!);
  const app = new URL(process.env.DATABASE_URL!);
  owner.pathname = app.pathname = '/ecp_mig020_test';
  const adminUrl = new URL(owner.href);
  adminUrl.pathname = '/postgres';

  const admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  await admin.query('drop database if exists ecp_mig020_test with (force)');
  await admin.query('create database ecp_mig020_test');
  await admin.end();

  const c = new pg.Client({ connectionString: owner.href });
  try {
    await c.connect();
    await c.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
    await c.query('create table schema_migrations (name text primary key, at timestamptz not null default now())');
    const files = (await readdir(new URL('../db/migrations/', import.meta.url)))
      .filter((f) => f.endsWith('.sql') && f < '020_')
      .sort();
    for (const f of files) {
      await c.query(await readFile(new URL(`../db/migrations/${f}`, import.meta.url), 'utf8'));
      await c.query('insert into schema_migrations (name) values ($1)', [f]);
    }
    const pw = decodeURIComponent(new URL(app.href).password);
    await c.query(`alter role ecp_app password ${c.escapeLiteral(pw)}`);
    await c.query(`grant connect on database ecp_mig020_test to ecp_app`);
    await seed(c);

    // Ensure at least one extra comment/doc count baseline before upgrade.
    const beforeDocs = (await c.query('select count(*)::int as n from documents')).rows[0].n;
    const beforeComments = (await c.query('select count(*)::int as n from comments')).rows[0].n;
    const beforeProjects = (await c.query('select count(*)::int as n from projects')).rows[0].n;
    assert.ok(beforeDocs > 0 && beforeProjects > 0);
    await c.end();

    // Run upgrade via the real db/setup.ts migrate path.
    const applied = await setup(owner.href, app.href, 'migrate');
    assert.ok(applied.includes('020_requirement_traceability_conflicts.sql'), `Expected 020 in ${applied.join(', ')}`);

    const check = new pg.Client({ connectionString: owner.href });
    await check.connect();
    try {
      assert.equal((await check.query('select count(*)::int as n from documents')).rows[0].n, beforeDocs);
      assert.equal((await check.query('select count(*)::int as n from comments')).rows[0].n, beforeComments);
      assert.equal((await check.query('select count(*)::int as n from projects')).rows[0].n, beforeProjects);
      const nulls = (await check.query('select count(*)::int as n from documents where doc_category is null and precedence_rank is null')).rows[0].n;
      assert.equal(nulls, beforeDocs);
    } finally {
      await check.end();
    }
  } finally {
    const drop = new pg.Client({ connectionString: adminUrl.href });
    await drop.connect();
    await drop.query('drop database if exists ecp_mig020_test with (force)');
    await drop.end();
  }
});

test('configurable doc categories, precedence-aware conflict scan, RLS isolation, and CRS decision updates', async () => {
  // Authorization checks: engineer cannot configure categories/precedence.
  await fails(403, setProjectDocCategory(as.engineer, at.sub, { docCategory: 'Contract Spec', precedenceRank: 1 }));

  // Configure per-project categories (lower rank = higher precedence; nothing hardcoded).
  const c1 = await setProjectDocCategory(as.pm, at.sub, { docCategory: 'Contract Spec', precedenceRank: 1 });
  const c2 = await setProjectDocCategory(as.pm, at.sub, { docCategory: 'Datasheet', precedenceRank: 2 });
  const cTmp = await setProjectDocCategory(as.pm, at.sub, { docCategory: 'Temp Category', precedenceRank: 9 });
  assert.equal(c1.precedence_rank, 1);
  assert.equal(c2.precedence_rank, 2);

  await deleteProjectDocCategory(as.pm, at.sub, { categoryId: cTmp.id });
  const cats = await listProjectDocCategories(as.engineer.user, at.sub);
  assert.deepEqual(
    cats.map((x) => [x.doc_category, x.precedence_rank]),
    [
      ['Contract Spec', 1],
      ['Datasheet', 2],
    ],
  );

  // Create 3 documents with current APPROVED revisions & reference chunks + extracted refs.
  const makeDoc = async (num: string, cat: string, body: string, clause: string, reqId: string, page: number) => {
    const doc = (await one<{ id: number }>(
      dbo,
      `insert into documents (project_id, number, title, doc_type, discipline, created_by)
       values ($1, $2, $3, 'Specification', 'Electrical', $4) returning id`,
      [at.sub, num, `Title ${num}`, as.pm.user.id],
    ))!;
    await setDocumentPrecedence(as.pm, doc.id, { docCategory: cat });
    const rev = (await one<{ id: number }>(
      dbo,
      `insert into revisions (document_id, rev, status, approval_status, created_by)
       values ($1, '0', 'CURRENT', 'APPROVED', $2) returning id`,
      [doc.id, as.pm.user.id],
    ))!;
    const file = (await one<{ id: number }>(
      dbo,
      `insert into reference_files (project_id, revision_id, file_name, storage_key, size, sha256, status, pages, uploaded_by)
       values ($1, $2, $3, $4, 100, 'abc', 'READY', 10, $5) returning id`,
      [at.sub, rev.id, `${num}.pdf`, `key-${num}`, as.pm.user.id],
    ))!;
    const chunk = (await one<{ id: number }>(
      dbo,
      `insert into reference_chunks (file_id, project_id, revision_id, page, body, flagged)
       values ($1, $2, $3, $4, $5, false) returning id`,
      [file.id, at.sub, rev.id, page, body],
    ))!;
    await dbo.query(
      `insert into extracted_references (project_id, document_id, revision_id, file_id, chunk_id, kind, raw_ref, normalized_ref, page, excerpt)
       values ($1,$2,$3,$4,$5,'clause',$6,$6,$7,$8), ($1,$2,$3,$4,$5,'requirement_id',$9,$9,$7,$8)`,
      [at.sub, doc.id, rev.id, file.id, chunk.id, clause, page, body, reqId],
    );
    return { docId: doc.id, revId: rev.id, chunkId: chunk.id };
  };

  const d1 = await makeDoc('TRC-SPEC-01', 'Contract Spec', 'Clause 4.2.1 (REQ-001): The switchgear short circuit rating shall be 40 kA for 1 s.', '4.2.1', 'REQ-001', 4);
  const d2 = await makeDoc('TRC-DS-01', 'Datasheet', 'Sec. 6.3 (REQ-014): The switchgear short circuit rating shall be 31.5 kA for 1 s.', '6.3', 'REQ-014', 9);
  const d3 = await makeDoc('TRC-DS-02', 'Datasheet', '§ 2.1 (R-9): The switchgear short circuit rating shall be 25 kA for 1 s.', '2.1', 'R-9', 2);

  // Scan conflicts across approved docs in the project.
  const scan1 = await scanProjectConflicts(as.reviewer, at.sub);
  assert.equal(scan1.detected, 3);
  assert.equal(scan1.inserted, 3);

  // Second scan is idempotent.
  const scan2 = await scanProjectConflicts(as.reviewer, at.sub);
  assert.equal(scan2.inserted, 0);
  assert.equal(scan2.updated, 3);

  const all = await listProjectConflicts(as.reviewer.user, at.sub);
  assert.equal(all.length, 3);

  const superseded = await listProjectConflicts(as.reviewer.user, at.sub, { precedenceStatus: 'superseded' });
  assert.equal(superseded.length, 2);
  assert.ok(superseded.every((x) => x.winning_doc_id === d1.docId));

  const ambiguous = await listProjectConflicts(as.reviewer.user, at.sub, { precedenceStatus: 'ambiguous_equal_rank' });
  assert.equal(ambiguous.length, 1);
  assert.equal(ambiguous[0].winning_doc_id, null);
  assert.equal(ambiguous[0].superseded_doc_id, null);
  assert.equal(ambiguous[0].side_a.clause, '6.3');
  assert.equal(ambiguous[0].side_b.requirement_id, 'R-9');

  // Create a comment & a DRAFT CRS and a PUBLISHED CRS to test linked assessment updates.
  const comment = (await one<{ id: number }>(
    dbo,
    `insert into comments (customer_id, project_id, document_id, revision_id, source, discipline, raw_text, normalized_text, status, created_by)
     select p.customer_id, p.id, $2, $3, 'MANUAL', 'Electrical', 'Busbar rating check', 'busbar rating check', 'CRS_PENDING', $4
     from projects p where p.id = $1 returning id`,
    [at.sub, d2.docId, d2.revId, as.reviewer.user.id],
  ))!;
  const draftCrs = (await one<{ id: number }>(
    dbo,
    `insert into crs (project_id, revision_id, version, status, snapshot, created_by)
     values ($1, $2, 1, 'DRAFT', $3::jsonb, $4) returning id`,
    [at.sub, d2.revId, JSON.stringify({ header: { document: 'TRC-DS-01', revision: '0' }, items: [{ id: comment.id, ref: 'CMT-1' }] }), as.reviewer.user.id],
  ))!;
  const pubCrs = (await one<{ id: number }>(
    dbo,
    `insert into crs (project_id, revision_id, version, status, snapshot, created_by)
     values ($1, $2, 2, 'PUBLISHED', $3::jsonb, $4) returning id`,
    [at.sub, d2.revId, JSON.stringify({ header: { document: 'TRC-DS-01', revision: '0' }, items: [{ id: comment.id, ref: 'CMT-1' }] }), as.reviewer.user.id],
  ))!;

  // Modifying against a PUBLISHED CRS is refused with 409.
  await fails(
    409,
    decideConflict(as.reviewer, ambiguous[0].id, {
      decision: 'modify',
      resolutionNote: 'Try mutating published CRS',
      resolvedValue: '31.5 kA',
      targetCrsId: pubCrs.id,
      targetCommentId: comment.id,
      targetCrsField: 'governing_ref',
    }),
    /published crs/i,
  );

  // Modify ambiguous conflict and update the DRAFT CRS snapshot + comment governing_ref.
  const decided = await decideConflict(as.reviewer, ambiguous[0].id, {
    decision: 'modify',
    resolutionNote: 'Confirmed with client to hold 40 kA per Contract Spec Clause 4.2.1.',
    resolvedValue: 'TRC-SPEC-01 Clause 4.2.1 (40 kA)',
    targetCrsId: draftCrs.id,
    targetCommentId: comment.id,
    targetCrsField: 'governing_ref',
  });
  assert.equal(decided.status, 'modified');

  const crsAfter = (await one<{ snapshot: { items: { id: number; governing_ref?: string; conflict_assessment_id?: number }[] } }>(
    dbo,
    'select snapshot from crs where id = $1',
    [draftCrs.id],
  ))!;
  assert.equal(crsAfter.snapshot.items[0].governing_ref, 'TRC-SPEC-01 Clause 4.2.1 (40 kA)');
  assert.equal(crsAfter.snapshot.items[0].conflict_assessment_id, ambiguous[0].id);
  const commentAfter = (await one<{ governing_ref: string }>(dbo, 'select governing_ref from comments where id = $1', [comment.id]))!;
  assert.equal(commentAfter.governing_ref, 'TRC-SPEC-01 Clause 4.2.1 (40 kA)');

  // Accept one superseded conflict and reject the other; verify re-scan does NOT reset decided rows!
  await decideConflict(as.reviewer, superseded[0].id, {
    decision: 'accept',
    resolutionNote: 'Contract spec supersedes datasheet per project precedence.',
  });
  await decideConflict(as.reviewer, superseded[1].id, {
    decision: 'reject',
    resolutionNote: 'Applies to a different feeder panel not covered by this requirement.',
  });
  const scan3 = await scanProjectConflicts(as.reviewer, at.sub);
  assert.equal(scan3.inserted, 0);
  assert.equal(scan3.updated, 0);

  // Restrict d3 and verify engineer without access cannot see conflicts involving d3.
  await setDocumentAccess(as.pm, d3.docId, { securityClass: 'RESTRICTED', limited: 'on' });
  const engVisible = await listProjectConflicts(as.engineer.user, at.sub);
  assert.equal(engVisible.length, 1);
  assert.equal(engVisible[0].side_a.document_id, d1.docId);
  assert.equal(engVisible[0].side_b.document_id, d2.docId);
});
