// Prepares a completely blank, isolated PostgreSQL database (`ecp_flagship_demo`)
// with ZERO pre-seeded projects/documents/comments (`FIRST_ADMIN_EMAIL` mode),
// generates clean synthetic PDFs (including a spoofed PDF for screening tests),
// and verifies local embedding similarities + numeric conflict detection offline.
//
// Usage:
//   node --env-file=.env.local scripts/flagship/setup-db.ts

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { embedOne } from '../../lib/embeddings.ts';
import { valueConflicts } from '../../lib/text.ts';
import { platformAdmin, setup } from '../../db/setup.ts';

const DB_NAME = 'ecp_flagship_demo';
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

// 1. Recreate dedicated blank database (never touches the user's primary DB or ecp_full_demo)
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

// 3. Verify zero sample data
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

// 4. Prepare isolated storage & clean synthetic PDFs for live on-camera uploads
const baseOut = path.resolve('storage/demo-videos/flagship');
const appStorage = path.join(baseOut, '_app_storage');
const inputDir = path.join(baseOut, 'inputs');
rmSync(appStorage, { recursive: true, force: true });
mkdirSync(appStorage, { recursive: true });
mkdirSync(inputDir, { recursive: true });

const specClause = 'The 33 kV switchgear busbar short-time withstand rating shall be minimum 40 kA for 1 s for both Bus Section A and Bus Section B, verified by type test certificate and fault level calculation study prior to manufacture.';
const priorResolution = 'For the 33 kV switchgear busbar short-time withstand rating on Bus Section A, 25 kA for 1 s was accepted on the earlier tender after fault level study confirmation.';

writeFileSync(path.join(inputDir, 'SUB-01-EL-SPE-010-RevA.pdf'), buildTextPdf([
  'Project SUB-01 - 33 kV Substation Upgrade',
  'Document SUB-01-EL-SPE-010 Rev A - Switchgear Technical Specification',
  '',
  'Clause 4.1 Short-Circuit Withstand Rating:',
  specClause,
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
  'Project SUB-01 - Preliminary Short-Circuit Study (Draft v1)',
  'Status: Draft - Bus Section B fault current case omitted.',
  'Note: Initial calculation covers Bus Section A only (40 kA / 1 s).',
]));

writeFileSync(path.join(inputDir, 'SUB-01-Fault-Calc-v2.pdf'), buildTextPdf([
  'Project SUB-01 - Verified Short-Circuit Study (Final v2)',
  'Status: Checked and verified for both Bus Section A and Bus Section B.',
  'Result: 33 kV switchgear busbar withstand rating confirmed at 40 kA for 1 s.',
  'Includes relay burden and protection CT saturation margin verification.',
]));

writeFileSync(path.join(inputDir, 'SUB-01-SEC-001-RevA.pdf'), buildTextPdf([
  'Project SUB-01 - Substation Protection Philosophy (Rev A)',
  'Restricted technical reference for authorized project personnel only.',
  'Covers busbar differential zone tripping and breaker failure coordination.',
]));

// Spoofed PDF for file screening check (plain text with .pdf extension — NO magic header bytes!)
writeFileSync(path.join(inputDir, 'spoofed-drawing.pdf'), Buffer.from('Plain text file renamed with a pdf extension. No valid document header bytes.\n'));

// 5. Verify numeric conflict detection & cosine similarities BEFORE filming
const conflicts = valueConflicts(priorResolution, specClause);
console.log('Numeric conflict check (25 kA vs 40 kA):', JSON.stringify(conflicts));
if (!conflicts.some((c) => c.unit === 'kA' && c.here.includes('25') && c.there.includes('40'))) {
  throw new Error('Expected live kA value conflict between priorResolution and specClause!');
}

const texts = {
  busbar: 'Confirm the 33 kV switchgear busbar short-time withstand current rating of 40 kA for 1 second across both bus sections with supporting fault calculations.',
  busbarPrior: 'Confirm the 33 kV switchgear busbar short-time withstand current rating and provide fault calculations for Bus Section A.',
  busbarRelated: 'Please verify the 33 kV busbar fault withstand duration and attach the short-circuit current calculation study for switchgear panels.',
  anchorOrig: 'Foundation anchor bolt embedment depth and concrete pedestal layout are missing on the switchgear base frame drawing.',
  anchorPara: 'Switchgear base frame drawing omits pedestal concrete layout and depth of the foundation anchor bolts.',
  scadaNew: 'Add dual redundant IEC 61850 fiber communication ring architecture labels to the SCADA bay controller diagram.',
};

const vecs: Record<string, number[]> = {};
for (const [k, t] of Object.entries(texts)) {
  const v = await embedOne(t);
  if (!v) throw new Error(`Embedding failed for ${k}`);
  vecs[k] = v;
}

const simCheck = {
  busbar_vs_spec: +cosine(vecs.busbar, (await embedOne(specClause))!).toFixed(4),
  busbar_vs_prior: +cosine(vecs.busbar, vecs.busbarPrior).toFixed(4),
  busbar_vs_related: +cosine(vecs.busbar, vecs.busbarRelated).toFixed(4),
  anchor_cross_rev_paraphrase: +cosine(vecs.anchorOrig, vecs.anchorPara).toFixed(4),
  anchor_vs_scada_new: +cosine(vecs.anchorOrig, vecs.scadaNew).toFixed(4),
};
console.log('Embedding similarity checks:', simCheck);
if (simCheck.anchor_cross_rev_paraphrase < 0.78) throw new Error('Cross-rev paraphrase below DUPLICATE_SIMILARITY (0.78)!');
if (simCheck.busbar_vs_related < 0.50) throw new Error('Related comment below AI_RELATED_SIMILARITY (0.50)!');
if (simCheck.busbar_vs_spec < 0.38) throw new Error('Busbar vs spec below AI_MIN_SIMILARITY (0.38)!');
if (simCheck.busbar_vs_prior < 0.38) throw new Error('Busbar vs prior case below AI_MIN_SIMILARITY (0.38)!');
console.log('All flagship DB, PDF, conflict, and similarity checks PASSED.');
