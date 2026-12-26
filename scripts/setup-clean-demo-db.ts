// Prepares a completely blank, separate PostgreSQL database (`ecp_full_demo`)
// with NO pre-seeded sample projects/documents/comments (`FIRST_ADMIN_EMAIL` mode),
// plus one platform administrator and clean synthetic PDF files to upload live on camera.
//
// Usage:
//   node --env-file=.env.local scripts/setup-clean-demo-db.ts

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { embedOne } from '../lib/embeddings.ts';
import { platformAdmin, setup } from '../db/setup.ts';

const DB_NAME = 'ecp_full_demo';
const DEMO_PW = process.env.CLEAN_DEMO_PASSWORD || process.env.DEMO_PASSWORD;
if (!DEMO_PW || DEMO_PW.length < 12) {
  throw new Error('DEMO_PASSWORD (or CLEAN_DEMO_PASSWORD) with at least 12 characters is required in .env.local.');
}

function withDb(rawUrl: string, dbName: string): string {
  const u = new URL(rawUrl);
  u.pathname = `/${dbName}`;
  return u.toString();
}

function buildTextPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[^\x20-\x7E]/g, ' ').replace(/([\\()])/g, '\\$1');
  const stream = ['BT /F1 11 Tf 16 TL 48 780 Td', ...lines.map((l) => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [5 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objs.map((body, i) => {
    const pos = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return pos;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const ownerBase = process.env.DATABASE_OWNER_URL;
const appBase = process.env.DATABASE_URL;
if (!ownerBase || !appBase) throw new Error('DATABASE_OWNER_URL and DATABASE_URL must be set in .env.local.');

// 1. Recreate dedicated blank database (never touches the user's primary DB)
const adminConn = new pg.Client({ connectionString: withDb(ownerBase, 'postgres') });
await adminConn.connect();
try {
  await adminConn.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`, [DB_NAME]);
  await adminConn.query(`drop database if exists ${DB_NAME}`);
  await adminConn.query(`create database ${DB_NAME}`);
} finally {
  await adminConn.end();
}

// 2. Run clean schema setup (FIRST_ADMIN_EMAIL skips seed() completely!)
process.env.FIRST_ADMIN_EMAIL = 'admin@se-platform.local';
process.env.FIRST_ADMIN_PASSWORD = DEMO_PW;
const targetOwnerUrl = withDb(ownerBase, DB_NAME);
const targetAppUrl = withDb(appBase, DB_NAME);
await setup(targetOwnerUrl, targetAppUrl, 'new');
await platformAdmin(targetOwnerUrl, 'platform@se-platform.local', DEMO_PW);

// 3. Verify clean empty tables (zero sample projects/documents/comments)
const verify = new pg.Client({ connectionString: targetOwnerUrl });
await verify.connect();
try {
  const counts = await verify.query(`select
    (select count(*)::int from users) as users,
    (select count(*)::int from customers) as customers,
    (select count(*)::int from projects) as projects,
    (select count(*)::int from documents) as documents,
    (select count(*)::int from comments) as comments`);
  console.log('Clean DB ready:', DB_NAME, counts.rows[0]);
} finally {
  await verify.end();
}

// 4. Generate clean synthetic PDFs for live on-camera uploads
const baseOut = path.resolve('storage/demo-videos/full-workflow');
const appStorage = path.join(baseOut, '_app_storage');
const inputDir = path.join(baseOut, 'inputs');
rmSync(appStorage, { recursive: true, force: true });
mkdirSync(appStorage, { recursive: true });
mkdirSync(inputDir, { recursive: true });

writeFileSync(path.join(inputDir, 'SUB-01-EL-SPE-010-RevA.pdf'), buildTextPdf([
  'Project SUB-01 - 33 kV Substation Upgrade',
  'Document SUB-01-EL-SPE-010 Rev A - Switchgear Technical Specification',
  '',
  'Clause 4.1 Short-Circuit Withstand Rating:',
  'The 33 kV switchgear busbar short-time withstand rating shall be minimum 40 kA for 1 s',
  'for both Bus Section A and Bus Section B, verified by type test certificate and fault',
  'level calculation study prior to manufacture.',
  '',
  'Clause 4.2 Current Transformer Sizing:',
  'Protection current transformer ratio and accuracy class shall be sized to prevent',
  'saturation under maximum through-fault current with relay burden calculations attached.',
  '',
  'Clause 4.3 Earthing and Bonding:',
  'Main earth bar cross-section shall be sized for the full 40 kA earth fault current',
  'duration with bolted copper links at each switchgear panel bay.',
]));

writeFileSync(path.join(inputDir, 'SUB-01-Fault-Calc-v1.pdf'), buildTextPdf([
  'Project SUB-01 - 33 kV Substation Upgrade',
  'Fault Level Calculation v1 (Draft)',
  'Bus Section A symmetrical fault level: 36.4 kA',
  'Bus Section B verification: PENDING - not yet included in this revision.',
  'Note: Preliminary draft only.',
]));

writeFileSync(path.join(inputDir, 'SUB-01-Fault-Calc-v2.pdf'), buildTextPdf([
  'Project SUB-01 - 33 kV Substation Upgrade',
  'Fault Level Calculation v2 (Final Verified)',
  'Calculated three-phase symmetrical fault current: 36.4 kA',
  'Specified short-time withstand rating (SUB-01-EL-SPE-010 Rev A Cl. 4.1): 40 kA for 1 s',
  'Bus Section A rated 40 kA / 1 s - COMPLIANT.',
  'Bus Section B rated 40 kA / 1 s - COMPLIANT.',
  'Signed for technical review.',
]));

// 5. Verify actual embedding similarity scores for the scripted Rev A -> Rev B demo comments
const ext102RevA = 'Transformer foundation anchor bolt embedment depth is not shown on the structural drawing.';
const ext102RevBParaphrase = 'The embedment depth for anchor bolts on the transformer foundation is missing from the drawing.';
const genuinelyNewRevB = 'Confirm SCADA Modbus TCP register map for breaker remote trip alarms and status indication.';
const [va, vp, vn] = await Promise.all([embedOne(ext102RevA), embedOne(ext102RevBParaphrase), embedOne(genuinelyNewRevB)]);
if (va && vp && vn) {
  console.log('Similarity check (Rev A EXT-102 vs Rev B paraphrase):', cosine(va, vp).toFixed(4), '(must be >= 0.78)');
  console.log('Similarity check (Rev A EXT-102 vs Rev B new SCADA): ', cosine(va, vn).toFixed(4), '(must be < 0.78)');
} else {
  console.warn('Warning: embedding model unavailable.');
}
console.log('Inputs ready at:', inputDir);
