// Invokes the real auditArchive() and verifyArchives() jobs from lib/governance.ts
// against the isolated `ecp_flagship_demo` database and `_app_storage` folder so that
// /records displays authentic chained SHA-256 JSONL archive files during Chapter 6.
//
// Usage:
//   STORAGE_DIR=... DATABASE_URL=... DATABASE_OWNER_URL=... node --env-file=.env.local scripts/flagship/archive-hook.mjs

import { archiveAudit, verifyArchives } from '../../lib/governance.ts';
import { pool } from '../../lib/db.ts';

try {
  const files = await archiveAudit();
  const problems = await verifyArchives(0);
  console.log(JSON.stringify({ archivedFilesCreated: files, problems }));
  if (problems.length) process.exitCode = 1;
} finally {
  await pool.end();
}
