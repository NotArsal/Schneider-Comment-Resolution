// Approved project documents as AI sources (11.1 to 11.3). The EDMS owns the document; this keeps a text copy for retrieval.
import { as, one, pool, q, tx, vec } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { audit, inMyProjects, mayBeQuoted, member, need, type Comment } from './access.ts';
import type { Ctx, User } from './auth.ts';
import { EMBEDDING_MODEL, embedAll, embedOne } from './embeddings.ts';
import { recordIngestion } from './monitor.ts';
import { readPages } from './pdf.ts';
import { getFile } from './storage.ts';
import { looksLikeInjection, orQuery } from './text.ts';
import { oneOf, type Input } from './validate.ts';

async function revisionOf(db: Parameters<typeof one>[0], revisionId: number) {
  const r = await one(db, `select r.id, r.rev, r.status, r.approval_status, d.project_id, d.number from revisions r join documents d on d.id = r.document_id where r.id = $1`, [revisionId]);
  if (!r) throw notFound();
  return r;
}

/** Records the approval status shown in the EDMS. Only approved, current revisions are ever used as AI sources. */
export async function setApproval(ctx: Ctx, revisionId: number, i: Input) {
  const status = oneOf(i, 'approvalStatus', ['FOR_REVIEW', 'APPROVED'] as const, 'Approval status');
  return tx(ctx.user, async (db) => {
    const r = await revisionOf(db, revisionId);
    need(ctx.user, 'reference.manage', await member(db, ctx.user, r.project_id, true), 'record document approval');
    await db.query('update revisions set approval_status = $2 where id = $1', [revisionId, status]);
    await audit(db, ctx, { project: r.project_id, entity: 'revision', id: revisionId, action: 'SET_APPROVAL', old: { approval_status: r.approval_status }, new: { approval_status: status } });
    return { ok: true };
  });
}

export async function assertCanAddReference(user: User, revisionId: number) {
  const r = await revisionOf(as(user), revisionId);
  need(user, 'reference.manage', await member(as(user), user, r.project_id), 'add reference documents');
}

export async function addReference(ctx: Ctx, revisionId: number, file: { name: string; key: string; size: number; sha256: string }) {
  return tx(ctx.user, async (db) => {
    const r = await revisionOf(db, revisionId);
    need(ctx.user, 'reference.manage', await member(db, ctx.user, r.project_id, true), 'add reference documents');
    await db.query(`update reference_files set status = 'REMOVED' where revision_id = $1 and status in ('QUEUED', 'READY', 'FAILED')`, [revisionId]);
    const f = (await one(db, 'insert into reference_files (project_id, revision_id, file_name, storage_key, size, sha256, uploaded_by) values ($1,$2,$3,$4,$5,$6,$7) returning id',
      [r.project_id, revisionId, file.name, file.key, file.size, file.sha256, ctx.user.id]))!;
    await db.query(`insert into jobs (kind, target_id, created_by) values ('INGEST_REFERENCE', $1, $2)`, [f.id, ctx.user.id]);
    await audit(db, ctx, { project: r.project_id, entity: 'reference', id: f.id, action: 'UPLOAD', new: { document: r.number, revision: r.rev, file_name: file.name, sha256: file.sha256 } });
    return { ok: true };
  });
}

export async function removeReference(ctx: Ctx, fileId: number) {
  return tx(ctx.user, async (db) => {
    const f = await one(db, `select id, project_id, revision_id, file_name from reference_files where id = $1 and status <> 'REMOVED'`, [fileId]);
    if (!f) throw notFound();
    need(ctx.user, 'reference.manage', await member(db, ctx.user, f.project_id, true), 'remove reference documents');
    await db.query(`update reference_files set status = 'REMOVED' where id = $1`, [fileId]);
    await audit(db, ctx, { project: f.project_id, entity: 'reference', id: fileId, action: 'REMOVE', old: { file_name: f.file_name } });
    return { ok: true };
  });
}

// ---------- Deterministic clause / section & requirement ID extraction ----------

export type ReferenceKind = 'clause' | 'requirement_id';
export type ExtractedRef = {
  kind: ReferenceKind;
  raw: string;
  normalized: string;
  page: number;
  excerpt: string;
};
export type ExtractionOptions = {
  /** Override or supply additional requirement ID regex patterns (must use global flag `g` or one is added). */
  requirementPatterns?: RegExp[];
  /** Prefixes excluded from the default generic requirement ID pattern (e.g. standards/figures). */
  excludedPrefixes?: string[];
};

const DEFAULT_EXCLUDED_REQ_PREFIXES = [
  'FIG', 'TAB', 'TBL', 'REV', 'PAGE', 'PG', 'CH', 'APP', 'ANN', 'REF', 'DOC', 'SEC', 'CL',
  'ISO', 'IEC', 'IEEE', 'NFPA', 'ANSI', 'EN', 'BS', 'DIN', 'UL', 'ASME', 'API', 'NEMA',
];

const MEASUREMENT_UNITS = /^(?:kVA|MVA|kA|mA|kV|mV|MWh|kWh|MW|kW|VA|GHz|MHz|kHz|Hz|mm²|mm2|m³\/h|l\/s|mm|cm|km|kPa|MPa|bar|°C|mΩ|kΩ|Ω|dB|kg|ms|%|A|V|m|s|h|ohm|ohms|percent|sec|min|hr|hrs|days?|deg)(?![A-Za-z])/i;

// Matches explicit prefixed clause/section references: "Clause 4.2.1", "Cl. 3.2(a)", "Section 3.1.4", "Sec. 5.2", "§ 5.2.1".
const PREFIXED_CLAUSE_RE =
  /(?<![\p{L}\p{N}.])(?:(clause|cl\.?|section|sec\.?)\s+|§§?\s*)(\d{1,3}(?:\.\d{1,3}){0,4}(?:\s*\([a-z0-9]{1,3}\))?)(?![\d.]|\s*\.\.)/giu;

// Matches standalone hierarchical headings at line start: "4.2.1 Busbar rating", "3.1 Scope".
const HEADING_CLAUSE_RE =
  /^[\t ]*(\d{1,3}(?:\.\d{1,3}){1,4}(?:\([a-z0-9]{1,3}\))?)(?:[\t ]+([^\n]*))?$/;

// Generic requirement IDs: "REQ-001", "SPEC-4.2", "SPEC-4.2.1", "R-12", "FR-045". Negative lookbehind/ahead avoids slicing doc numbers like NG-SUB-01-EL-SLD-001.
const DEFAULT_REQ_PATTERNS: RegExp[] = [
  /(?<![A-Za-z0-9-])([A-Z]{2,8}-\d{1,6}(?:\.\d{1,3}){0,2})(?![A-Za-z0-9-]|\.\d)/g,
  /(?<![A-Za-z0-9-])(R-\d{1,6}(?:\.\d{1,3}){0,2})(?![A-Za-z0-9-]|\.\d)/g,
];

function validClauseSegments(core: string): boolean {
  const numPart = core.replace(/\([^)]*\)$/, '');
  const parts = numPart.split('.');
  if (!parts.length || parts.length > 5) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return Number.isInteger(n) && n >= 0 && n <= 99;
  });
}

function normalizeClause(rawNum: string): string {
  return rawNum.replace(/\s+/g, '').replace(/\.+$/, '').toLowerCase();
}

function lineExcerpt(line: string, maxLen = 240): string {
  const clean = line.replace(/\s+/g, ' ').trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function ensureGlobal(re: RegExp): RegExp {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  return new RegExp(re.source, flags);
}

/**
 * Deterministically extracts clause/section numbers and generic requirement IDs from page text.
 * Deduplicates by `(kind, normalized)` within a page and rejects common PDF noise (double dots,
 * measurements, dates, IPv4 addresses, and slices of longer hyphenated document numbers).
 */
export function extractReferences(text: string, page: number, options: ExtractionOptions = {}): ExtractedRef[] {
  if (!text || !text.trim() || !Number.isInteger(page) || page < 1) return [];
  const out: ExtractedRef[] = [];
  const seen = new Set<string>();
  const excluded = new Set((options.excludedPrefixes ?? DEFAULT_EXCLUDED_REQ_PREFIXES).map((p) => p.toUpperCase()));
  const reqPatterns = (options.requirementPatterns ?? DEFAULT_REQ_PATTERNS).map(ensureGlobal);

  const push = (kind: ReferenceKind, raw: string, normalized: string, excerpt: string) => {
    const cleanRaw = raw.replace(/\s+/g, ' ').trim();
    const cleanNorm = normalized.trim();
    if (!cleanRaw || !cleanNorm) return;
    const key = `${kind}:${cleanNorm}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, raw: cleanRaw, normalized: cleanNorm, page, excerpt });
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const excerpt = lineExcerpt(line);

    // 1. Explicit prefixed clauses/sections ("Clause 4.2.1", "Sec. 3.1.4", "§ 5.2")
    PREFIXED_CLAUSE_RE.lastIndex = 0;
    for (const m of line.matchAll(PREFIXED_CLAUSE_RE)) {
      const fullMatch = m[0];
      const numRaw = m[2];
      const startIdx = m.index ?? 0;
      const before = line.slice(0, startIdx);
      const afterIdx = startIdx + fullMatch.length;
      const tail = line.slice(afterIdx);
      // Reject malformed dotted continuations ("Clause 4..2", "Clause 4.2.a"), "cross section 240 mm²", and trailing measurement units.
      if (/^\.[.\p{L}\p{N}]/u.test(tail)) continue;
      if (/\bcross[\s-]+$/i.test(before) || MEASUREMENT_UNITS.test(tail.trimStart())) continue;
      const normalized = normalizeClause(numRaw);
      if (!validClauseSegments(normalized)) continue;
      push('clause', fullMatch, normalized, excerpt);
    }

    // 2. Standalone hierarchical headings at line start ("4.2.1 Short-circuit withstand", "3.1 Scope")
    const hm = line.match(HEADING_CLAUSE_RE);
    if (hm) {
      const numRaw = hm[1];
      const rest = (hm[2] ?? '').trim();
      const segs = numRaw.replace(/\([^)]*\)$/, '').split('.');
      // Skip measurements ("31.5 kA"), dates ("12.04.26"), IPv4 addresses, malformed dots, and bare 2-segment table numbers ("3.1").
      const startsWithUnit = rest.length > 0 && MEASUREMENT_UNITS.test(rest);
      const hasLetters = /[A-Za-z]/.test(rest);
      const isDateLike = segs.length === 3 && Number(segs[0]) <= 31 && Number(segs[1]) <= 12 && !hasLetters;
      const isIpv4Like = segs.length === 4 && (!hasLetters || /\b(?:ip|ipv4|address|host|subnet|mask|gateway)\b/i.test(rest));
      const isBareTwoSeg = segs.length === 2 && !hasLetters;
      const isShortLeadingNoise = segs.length >= 2 && numRaw.endsWith('.');
      if (
        validClauseSegments(normalizeClause(numRaw)) &&
        !startsWithUnit &&
        !isDateLike &&
        !isIpv4Like &&
        !isBareTwoSeg &&
        !isShortLeadingNoise
      ) {
        push('clause', numRaw, normalizeClause(numRaw), excerpt);
      }
    }

    // 3. Requirement IDs ("REQ-001", "R-12", "SPEC-4.2", plus optional caller-supplied patterns)
    for (const pattern of reqPatterns) {
      pattern.lastIndex = 0;
      for (const m of line.matchAll(pattern)) {
        const raw = (m[1] ?? m[0]).trim();
        const prefix = raw.split('-')[0].toUpperCase();
        if (!options.requirementPatterns && excluded.has(prefix)) continue;
        // Skip hyphenated year-month or numeric-only fragments just in case a custom pattern is broad.
        if (!/[A-Za-z]/.test(raw) || !/\d/.test(raw)) continue;
        push('requirement_id', raw, raw.toUpperCase(), excerpt);
      }
    }
  }

  return out;
}

/** Extracts references across an array of 0-indexed document pages (page numbers are 1-indexed). */
export function extractReferencesFromPages(pages: string[], options?: ExtractionOptions): ExtractedRef[] {
  return pages.flatMap((text, idx) => extractReferences(text, idx + 1, options));
}

/** Splits text into passages of about `size` characters at paragraph or sentence ends, with a little overlap so no sentence loses its context. */
export function chunk(text: string, size = 900, overlap = 150): string[] {
  const clean = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const out: string[] = [];
  let at = 0;
  while (at < clean.length) {
    let end = Math.min(at + size, clean.length);
    if (end < clean.length) {
      const window = clean.slice(at + size / 2, end);
      const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('. '), window.lastIndexOf('\n'));
      if (cut > 0) end = at + size / 2 + cut + 1;
    }
    const piece = clean.slice(at, end).trim();
    if (piece.length >= 40) out.push(piece);
    if (end >= clean.length) break;
    at = Math.max(end - overlap, at + 1);
    const space = clean.indexOf(' ', at);
    if (space > 0 && space < end) at = space + 1;
  }
  return out;
}

const list = (pages: number[]) => pages.slice(0, 10).join(', ') + (pages.length > 10 ? ` and ${pages.length - 10} more` : '');

/** The ingestion pipeline: validate, parse, chunk, screen, embed, store. Runs as a background job. */
export async function ingest(user: { id: number }, fileId: number) {
  const f = await tx(user, (db) => one(db, 'select * from reference_files where id = $1', [fileId]));
  if (!f) throw new AppError(403, 'The person who added this file can no longer open it.'); // retrying will not help
  if (f.status !== 'QUEUED' && f.status !== 'FAILED') return; // already done, or removed
  const bytes = await getFile(f.storage_key);
  const { pages, scanned, unread } = f.file_name.toLowerCase().endsWith('.pdf') ? await readPages(bytes) : { pages: [bytes.toString('utf8')], scanned: [], unread: [] };
  const pieces = pages.flatMap((text, p) => chunk(text).map((body) => ({ page: p + 1, body, flagged: looksLikeInjection(body) })));
  const refs = extractReferencesFromPages(pages);
  if (!pieces.length) throw new AppError(400, 'No readable text was found in this document.');
  if (pieces.length > 5000) throw new AppError(400, 'The document is too long to index.');
  const vectors = await embedAll(pieces.map((p) => p.body));
  if (!vectors) throw new Error('the embedding model is not available');
  const done = await tx(user, async (db) => {
    // A second run of the same job must not leave two copies: the file becomes READY exactly once.
    const claimed = await one(db, `update reference_files set status = 'READY', pages = $2, message = $3 where id = $1 and status in ('QUEUED', 'FAILED') returning id`,
      [fileId, pages.length, [scanned.length && `Read with text recognition: page ${list(scanned)}. Check quoted values against the document.`, unread.length && `Not readable: page ${list(unread)}.`,
        pieces.some((p) => p.flagged) && `${pieces.filter((p) => p.flagged).length} passage(s) that look like instructions to an AI are never used.`].filter(Boolean).join(' ').slice(0, 500) || null]);
    if (!claimed) return false;
    const chunkIdsByPage = new Map<number, { id: number; body: string }[]>();
    for (const [n, p] of pieces.entries()) {
      const inserted = (await one<{ id: number }>(
        db,
        'insert into reference_chunks (file_id, project_id, revision_id, page, body, flagged, embedding, embedding_model) values ($1,$2,$3,$4,$5,$6,$7::vector,$8) returning id',
        [fileId, f.project_id, f.revision_id, p.page, p.body, p.flagged, vec(vectors[n]), EMBEDDING_MODEL],
      ))!;
      const listForPage = chunkIdsByPage.get(p.page);
      if (listForPage) listForPage.push({ id: inserted.id, body: p.body });
      else chunkIdsByPage.set(p.page, [{ id: inserted.id, body: p.body }]);
    }
    for (const ref of refs) {
      const onPage = chunkIdsByPage.get(ref.page) ?? [];
      const chunkId = onPage.find((c) => c.body.includes(ref.raw))?.id ?? onPage[0]?.id ?? null;
      await db.query(
        `insert into extracted_references (project_id, document_id, revision_id, file_id, chunk_id, kind, raw_ref, normalized_ref, page, excerpt)
         select $1, r.document_id, $2, $3, $4, $5, $6, $7, $8, $9
         from revisions r where r.id = $2
         on conflict (file_id, page, kind, normalized_ref) do nothing`,
        [f.project_id, f.revision_id, fileId, chunkId, ref.kind, ref.raw, ref.normalized, ref.page, ref.excerpt],
      );
    }
    return true;
  });
  if (done) await recordIngestion('REFERENCE', 'READ');
}

/** Through a narrow database function: the person who queued the file may no longer see it. */
export async function ingestFailed(fileId: number, why: string, refused = false) {
  await pool.query('select fail_reference($1, $2)', [fileId, why]);
  await recordIngestion('REFERENCE', refused ? 'REJECTED' : 'FAILED');
}

export type Passage = { tag: string; chunk_id: number; document: string; title: string; rev: string; page: number; body: string; similarity: number | null; priority: 1 | 2 };

/** Passages of current, approved documents of the comment's own project. The filters run before anything reaches a model. */
export async function retrievePassages(user: User, c: Comment, topK: number, minSimilarity: number): Promise<Passage[]> {
  const v = await embedOne(c.raw_text);
  const from = `from reference_chunks k join reference_files f on f.id = k.file_id and f.status = 'READY' join revisions r on r.id = k.revision_id join documents d on d.id = r.document_id
    where k.project_id = $2 and ${inMyProjects('k.project_id', 1)} and ${mayBeQuoted(3)} and not k.flagged and r.status = 'CURRENT' and r.approval_status = 'APPROVED'`;
  const rows = v
    ? await q(as(user), `select k.id, k.page, k.body, d.number, d.title, d.doc_type, r.rev, 1 - (k.embedding <=> $4::vector) as sim ${from} and k.embedding_model = $5 and 1 - (k.embedding <=> $4::vector) >= $6 order by sim desc limit $7`,
        [user.id, c.project_id, c.document_id, vec(v), EMBEDDING_MODEL, minSimilarity, topK])
    : await q(as(user), `select k.id, k.page, k.body, d.number, d.title, d.doc_type, r.rev, null::float8 as sim ${from} and to_tsvector('english', k.body) @@ to_tsquery('english', $4)
        order by ts_rank(to_tsvector('english', k.body), to_tsquery('english', $4)) desc limit $5`, [user.id, c.project_id, c.document_id, orQuery(c.raw_text), topK]);
  return rows.map((r) => ({ tag: `D${r.id}`, chunk_id: r.id, document: r.number, title: r.title, rev: r.rev, page: r.page, body: r.body,
    similarity: r.sim === null ? null : +r.sim.toFixed(3), priority: /spec|proced|standard/i.test(r.doc_type) ? 2 : 1 }));
}
