// Generic Requirement Traceability & Precedence-Aware Conflict Engine (Obs. #4).
// Cross-checks all current, approved reference documents within a project using lib/text.ts#valueConflicts
// and compares configurable per-project precedence_rank (lower integer = higher precedence).
import { as, one, q, tx } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { audit, member, need } from './access.ts';
import type { Ctx, User } from './auth.ts';
import { extractReferences, type ExtractedRef } from './references.ts';
import { valueConflicts } from './text.ts';
import { id, optId, optStr, str, type Input } from './validate.ts';

export const PRECEDENCE_STATUSES = ['superseded', 'ambiguous_equal_rank'] as const;
export type PrecedenceStatus = (typeof PRECEDENCE_STATUSES)[number];

export const ASSESSMENT_STATUSES = ['pending', 'accepted', 'modified', 'rejected'] as const;
export type AssessmentStatus = (typeof ASSESSMENT_STATUSES)[number];

export const CRS_TARGET_FIELDS = ['governing_ref', 'conflict_resolution', 'reference_clause', 'reference_page', 'location'] as const;
export type CrsTargetField = (typeof CRS_TARGET_FIELDS)[number];

// ---------- Pure precedence & conflict detection helpers ----------

export type PrecedenceOutcome = {
  precedenceStatus: PrecedenceStatus;
  winningDocId: number | null;
  supersededDocId: number | null;
};

/**
 * Compares configurable precedence ranks (lower integer = higher precedence).
 * - Strictly lower rank wins (`superseded`).
 * - Equal ranks OR any missing/null rank yields `ambiguous_equal_rank` so nothing is silently superseded.
 */
export function resolvePrecedence(
  docA: { id: number; precedenceRank: number | null },
  docB: { id: number; precedenceRank: number | null },
): PrecedenceOutcome {
  const rankA = docA.precedenceRank;
  const rankB = docB.precedenceRank;
  if (
    rankA !== null &&
    rankB !== null &&
    Number.isInteger(rankA) &&
    Number.isInteger(rankB)
  ) {
    if (rankA < rankB) {
      return { precedenceStatus: 'superseded', winningDocId: docA.id, supersededDocId: docB.id };
    }
    if (rankB < rankA) {
      return { precedenceStatus: 'superseded', winningDocId: docB.id, supersededDocId: docA.id };
    }
  }
  return { precedenceStatus: 'ambiguous_equal_rank', winningDocId: null, supersededDocId: null };
}

export type ApprovedDocChunk = {
  documentId: number;
  revisionId: number;
  chunkId: number | null;
  docCategory: string | null;
  precedenceRank: number | null;
  page: number;
  body: string;
  refs?: ExtractedRef[];
};

export type DetectedConflict = {
  unit: string;
  docAId: number;
  revAId: number;
  chunkAId: number | null;
  docACategory: string | null;
  docAPrecedenceRank: number | null;
  refAPage: number;
  refAClause: string | null;
  refAReqId: string | null;
  valuesA: string[];
  excerptA: string;
  docBId: number;
  revBId: number;
  chunkBId: number | null;
  docBCategory: string | null;
  docBPrecedenceRank: number | null;
  refBPage: number;
  refBClause: string | null;
  refBReqId: string | null;
  valuesB: string[];
  excerptB: string;
  precedenceStatus: PrecedenceStatus;
  winningDocId: number | null;
  supersededDocId: number | null;
};

const clip = (s: string, max = 320) => {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
};

function pickRefs(chunk: ApprovedDocChunk): { clause: string | null; reqId: string | null } {
  const refs = chunk.refs ?? extractReferences(chunk.body, chunk.page);
  const clause = refs.find((r) => r.kind === 'clause')?.normalized ?? null;
  const reqId = refs.find((r) => r.kind === 'requirement_id')?.normalized ?? null;
  return { clause, reqId };
}

/**
 * Cross-checks all approved document chunks across distinct documents using `lib/text.ts#valueConflicts`.
 * Always orders pairs canonically (`docAId < docBId`) so mirror duplicates are never emitted.
 */
export function detectCrossDocumentConflicts(chunks: ApprovedDocChunk[]): DetectedConflict[] {
  const out: DetectedConflict[] = [];
  const sorted = [...chunks].sort((x, y) => x.documentId - y.documentId || x.page - y.page || (x.chunkId ?? 0) - (y.chunkId ?? 0));
  const refsCache = new Map<number, { clause: string | null; reqId: string | null }>();
  const getRefs = (idx: number) => {
    let cached = refsCache.get(idx);
    if (!cached) {
      cached = pickRefs(sorted[idx]);
      refsCache.set(idx, cached);
    }
    return cached;
  };

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (a.documentId === b.documentId) continue;
      const found = valueConflicts(a.body, b.body);
      if (!found.length) continue;

      const refsA = getRefs(i);
      const refsB = getRefs(j);
      const precedence = resolvePrecedence(
        { id: a.documentId, precedenceRank: a.precedenceRank },
        { id: b.documentId, precedenceRank: b.precedenceRank },
      );

      for (const c of found) {
        out.push({
          unit: c.unit,
          docAId: a.documentId,
          revAId: a.revisionId,
          chunkAId: a.chunkId,
          docACategory: a.docCategory,
          docAPrecedenceRank: a.precedenceRank,
          refAPage: a.page,
          refAClause: refsA.clause,
          refAReqId: refsA.reqId,
          valuesA: c.here,
          excerptA: clip(a.body),
          docBId: b.documentId,
          revBId: b.revisionId,
          chunkBId: b.chunkId,
          docBCategory: b.docCategory,
          docBPrecedenceRank: b.precedenceRank,
          refBPage: b.page,
          refBClause: refsB.clause,
          refBReqId: refsB.reqId,
          valuesB: c.there,
          excerptB: clip(b.body),
          precedenceStatus: precedence.precedenceStatus,
          winningDocId: precedence.winningDocId,
          supersededDocId: precedence.supersededDocId,
        });
      }
    }
  }
  return out;
}

// ---------- Per-project configurable doc_category & precedence_rank ----------

function parseRank(i: Input, key = 'precedenceRank', required = true): number | null {
  const raw = i[key];
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw new AppError(400, 'Precedence rank is required.');
    return null;
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 100000) {
    throw new AppError(400, 'Precedence rank must be a non-negative whole number (lower = higher precedence).');
  }
  return n;
}

export async function listProjectDocCategories(user: User, projectId: number) {
  const m = await member(as(user), user, projectId);
  need(user, 'internal.read', m, 'read document categories');
  return q(
    as(user),
    `select c.id, c.project_id, c.doc_category, c.precedence_rank, c.updated_at, u.name as updated_by_name
     from project_doc_categories c left join users u on u.id = c.updated_by
     where c.project_id = $1
     order by c.precedence_rank asc, lower(c.doc_category) asc`,
    [projectId],
  );
}

export async function setProjectDocCategory(ctx: Ctx, projectId: number, i: Input) {
  const docCategory = str(i, 'docCategory', { min: 1, max: 100, label: 'Document category' });
  const precedenceRank = parseRank(i, 'precedenceRank', true)!;
  return tx(ctx.user, async (db) => {
    const m = await member(db, ctx.user, projectId, true);
    need(ctx.user, 'reference.manage', m, 'configure document category precedence');
    const prev = await one(
      db,
      `select id, doc_category, precedence_rank from project_doc_categories
       where project_id = $1 and lower(btrim(doc_category)) = lower(btrim($2)) for update`,
      [projectId, docCategory],
    );
    const saved = (await one<{ id: number; doc_category: string; precedence_rank: number }>(
      db,
      prev
        ? `update project_doc_categories set doc_category = $2, precedence_rank = $3, updated_by = $4, updated_at = now()
           where id = $1 returning id, doc_category, precedence_rank`
        : `insert into project_doc_categories (project_id, doc_category, precedence_rank, updated_by)
           values ($1, $2, $3, $4) returning id, doc_category, precedence_rank`,
      prev ? [prev.id, docCategory, precedenceRank, ctx.user.id] : [projectId, docCategory, precedenceRank, ctx.user.id],
    ))!;
    await audit(db, ctx, {
      project: projectId,
      entity: 'project_doc_category',
      id: saved.id,
      action: prev ? 'UPDATE' : 'CREATE',
      old: prev ? { doc_category: prev.doc_category, precedence_rank: prev.precedence_rank } : undefined,
      new: { doc_category: saved.doc_category, precedence_rank: saved.precedence_rank },
    });
    return saved;
  });
}

export async function deleteProjectDocCategory(ctx: Ctx, projectId: number, i: Input) {
  const catId = id(i, 'categoryId', 'document category');
  return tx(ctx.user, async (db) => {
    const m = await member(db, ctx.user, projectId, true);
    need(ctx.user, 'reference.manage', m, 'remove document category precedence');
    const old = await one(
      db,
      `delete from project_doc_categories where id = $1 and project_id = $2 returning id, doc_category, precedence_rank`,
      [catId, projectId],
    );
    if (!old) throw notFound();
    await audit(db, ctx, {
      project: projectId,
      entity: 'project_doc_category',
      id: catId,
      action: 'DELETE',
      old: { doc_category: old.doc_category, precedence_rank: old.precedence_rank },
    });
    return { ok: true };
  });
}

/** Assigns an editable `doc_category` and/or explicit `precedence_rank` override on a document. */
export async function setDocumentPrecedence(ctx: Ctx, documentId: number, i: Input) {
  const docCategory = optStr(i, 'docCategory', 100, 'Document category');
  const precedenceRank = parseRank(i, 'precedenceRank', false);
  return tx(ctx.user, async (db) => {
    const d = await one(
      db,
      `select id, project_id, number, doc_category, precedence_rank from documents where id = $1 for update`,
      [documentId],
    );
    if (!d) throw notFound();
    const m = await member(db, ctx.user, d.project_id, true);
    need(ctx.user, 'reference.manage', m, 'configure document precedence');
    await db.query(
      `update documents set doc_category = $2, precedence_rank = $3 where id = $1`,
      [documentId, docCategory, precedenceRank],
    );
    await audit(db, ctx, {
      project: d.project_id,
      entity: 'document',
      id: documentId,
      action: 'SET_PRECEDENCE',
      old: { doc_category: d.doc_category, precedence_rank: d.precedence_rank },
      new: { doc_category: docCategory, precedence_rank: precedenceRank },
    });
    return { ok: true, id: documentId, docCategory, precedenceRank };
  });
}

// ---------- Conflict scanning, querying, and human-confirmed assessment ----------

export async function scanProjectConflicts(ctx: Ctx, projectId: number) {
  return tx(ctx.user, async (db) => {
    const m = await member(db, ctx.user, projectId, true);
    need(ctx.user, 'reference.manage', m, 'scan documents for conflicts');

    const chunkRows = await q<{
      chunk_id: number;
      page: number;
      body: string;
      revision_id: number;
      document_id: number;
      effective_category: string | null;
      effective_rank: number | null;
    }>(
      db,
      `select k.id as chunk_id, k.page, k.body, k.revision_id, d.id as document_id,
         coalesce(nullif(btrim(d.doc_category), ''), d.doc_type) as effective_category,
         coalesce(d.precedence_rank, pc.precedence_rank) as effective_rank
       from reference_chunks k
       join reference_files f on f.id = k.file_id and f.status = 'READY'
       join revisions r on r.id = k.revision_id and r.status = 'CURRENT' and r.approval_status = 'APPROVED'
       join documents d on d.id = r.document_id
       left join project_doc_categories pc
         on pc.project_id = d.project_id
        and lower(btrim(pc.doc_category)) = lower(btrim(coalesce(nullif(btrim(d.doc_category), ''), d.doc_type)))
       where k.project_id = $1 and not k.flagged
       order by d.id, k.page, k.id`,
      [projectId],
    );

    const refRows = await q<{
      chunk_id: number | null;
      page: number;
      kind: 'clause' | 'requirement_id';
      raw_ref: string;
      normalized_ref: string;
      excerpt: string;
      revision_id: number;
    }>(
      db,
      `select e.chunk_id, e.page, e.kind, e.raw_ref, e.normalized_ref, e.excerpt, e.revision_id
       from extracted_references e
       join reference_files f on f.id = e.file_id and f.status = 'READY'
       join revisions r on r.id = e.revision_id and r.status = 'CURRENT' and r.approval_status = 'APPROVED'
       where e.project_id = $1
       order by e.id`,
      [projectId],
    );

    const refsByChunk = new Map<number, ExtractedRef[]>();
    for (const rr of refRows) {
      if (rr.chunk_id === null) continue;
      const entry: ExtractedRef = {
        kind: rr.kind,
        raw: rr.raw_ref,
        normalized: rr.normalized_ref,
        page: rr.page,
        excerpt: rr.excerpt,
      };
      const arr = refsByChunk.get(rr.chunk_id);
      if (arr) arr.push(entry);
      else refsByChunk.set(rr.chunk_id, [entry]);
    }

    const chunks: ApprovedDocChunk[] = chunkRows.map((row) => ({
      documentId: row.document_id,
      revisionId: row.revision_id,
      chunkId: row.chunk_id,
      docCategory: row.effective_category,
      precedenceRank: row.effective_rank,
      page: row.page,
      body: row.body,
      refs: refsByChunk.get(row.chunk_id),
    }));

    const detected = detectCrossDocumentConflicts(chunks);
    let inserted = 0;
    let updated = 0;

    for (const c of detected) {
      const existing = await one<{ id: number; status: AssessmentStatus }>(
        db,
        `select id, status from conflict_assessments
         where project_id = $1 and rev_a_id = $2 and rev_b_id = $3
           and coalesce(chunk_a_id, 0) = coalesce($4::int, 0)
           and coalesce(chunk_b_id, 0) = coalesce($5::int, 0)
           and unit = $6 for update`,
        [projectId, c.revAId, c.revBId, c.chunkAId, c.chunkBId, c.unit],
      );
      if (!existing) {
        await db.query(
          `insert into conflict_assessments (
             project_id, unit,
             doc_a_id, rev_a_id, chunk_a_id, doc_a_category, doc_a_precedence_rank, ref_a_page, ref_a_clause, ref_a_req_id, values_a, excerpt_a,
             doc_b_id, rev_b_id, chunk_b_id, doc_b_category, doc_b_precedence_rank, ref_b_page, ref_b_clause, ref_b_req_id, values_b, excerpt_b,
             precedence_status, winning_doc_id, superseded_doc_id
           ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb,$22,$23,$24,$25)`,
          [
            projectId, c.unit,
            c.docAId, c.revAId, c.chunkAId, c.docACategory, c.docAPrecedenceRank, c.refAPage, c.refAClause, c.refAReqId, JSON.stringify(c.valuesA), c.excerptA,
            c.docBId, c.revBId, c.chunkBId, c.docBCategory, c.docBPrecedenceRank, c.refBPage, c.refBClause, c.refBReqId, JSON.stringify(c.valuesB), c.excerptB,
            c.precedenceStatus, c.winningDocId, c.supersededDocId,
          ],
        );
        inserted++;
      } else if (existing.status === 'pending') {
        // Refresh rank/precedence/citations on pending assessments; never overwrite human decisions.
        await db.query(
          `update conflict_assessments set
             doc_a_category = $2, doc_a_precedence_rank = $3, ref_a_page = $4, ref_a_clause = $5, ref_a_req_id = $6, values_a = $7::jsonb, excerpt_a = $8,
             doc_b_category = $9, doc_b_precedence_rank = $10, ref_b_page = $11, ref_b_clause = $12, ref_b_req_id = $13, values_b = $14::jsonb, excerpt_b = $15,
             precedence_status = $16, winning_doc_id = $17, superseded_doc_id = $18, updated_at = now()
           where id = $1`,
          [
            existing.id,
            c.docACategory, c.docAPrecedenceRank, c.refAPage, c.refAClause, c.refAReqId, JSON.stringify(c.valuesA), c.excerptA,
            c.docBCategory, c.docBPrecedenceRank, c.refBPage, c.refBClause, c.refBReqId, JSON.stringify(c.valuesB), c.excerptB,
            c.precedenceStatus, c.winningDocId, c.supersededDocId,
          ],
        );
        updated++;
      }
    }

    await audit(db, ctx, {
      project: projectId,
      entity: 'conflict_scan',
      id: null,
      action: 'SCAN',
      new: { scanned_chunks: chunks.length, detected: detected.length, inserted, updated },
    });

    return { scannedChunks: chunks.length, detected: detected.length, inserted, updated };
  });
}

export async function listProjectConflicts(
  user: User,
  projectId: number,
  filters: { status?: string; precedenceStatus?: string } = {},
) {
  const m = await member(as(user), user, projectId);
  need(user, 'internal.read', m, 'read conflict assessments');

  const params: unknown[] = [projectId];
  const where: string[] = ['ca.project_id = $1'];
  if (filters.status) {
    const s = filters.status.toLowerCase();
    if (!ASSESSMENT_STATUSES.includes(s as AssessmentStatus)) {
      throw new AppError(400, `Status must be one of: ${ASSESSMENT_STATUSES.join(', ')}.`);
    }
    where.push(`ca.status = $${params.push(s)}`);
  }
  if (filters.precedenceStatus) {
    const p = filters.precedenceStatus.toLowerCase();
    if (!PRECEDENCE_STATUSES.includes(p as PrecedenceStatus)) {
      throw new AppError(400, `Precedence status must be one of: ${PRECEDENCE_STATUSES.join(', ')}.`);
    }
    where.push(`ca.precedence_status = $${params.push(p)}`);
  }

  return q(
    as(user),
    `select ca.id, ca.project_id, ca.unit, ca.precedence_status, ca.status,
       ca.resolution_note, ca.resolved_value,
       ca.target_crs_id, ca.target_comment_id, ca.target_crs_field,
       ca.decided_by, dec_u.name as decided_by_name, ca.decided_at,
       ca.created_at, ca.updated_at,
       ca.winning_doc_id, wd.number as winning_doc_number,
       ca.superseded_doc_id, sd.number as superseded_doc_number,
       jsonb_build_object(
         'document_id', da.id, 'document_number', da.number, 'title', da.title, 'rev', ra.rev,
         'doc_category', ca.doc_a_category, 'precedence_rank', ca.doc_a_precedence_rank,
         'page', ca.ref_a_page, 'clause', ca.ref_a_clause, 'requirement_id', ca.ref_a_req_id,
         'values', ca.values_a, 'excerpt', ca.excerpt_a, 'chunk_id', ca.chunk_a_id
       ) as side_a,
       jsonb_build_object(
         'document_id', db.id, 'document_number', db.number, 'title', db.title, 'rev', rb.rev,
         'doc_category', ca.doc_b_category, 'precedence_rank', ca.doc_b_precedence_rank,
         'page', ca.ref_b_page, 'clause', ca.ref_b_clause, 'requirement_id', ca.ref_b_req_id,
         'values', ca.values_b, 'excerpt', ca.excerpt_b, 'chunk_id', ca.chunk_b_id
       ) as side_b
     from conflict_assessments ca
     join documents da on da.id = ca.doc_a_id
     join revisions ra on ra.id = ca.rev_a_id
     join documents db on db.id = ca.doc_b_id
     join revisions rb on rb.id = ca.rev_b_id
     left join documents wd on wd.id = ca.winning_doc_id
     left join documents sd on sd.id = ca.superseded_doc_id
     left join users dec_u on dec_u.id = ca.decided_by
     where ${where.join(' and ')}
     order by (ca.status = 'pending') desc, (ca.precedence_status = 'ambiguous_equal_rank') desc, ca.id desc`,
    params,
  );
}

const DECISION_MAP: Record<string, Exclude<AssessmentStatus, 'pending'>> = {
  accept: 'accepted',
  accepted: 'accepted',
  modify: 'modified',
  modified: 'modified',
  reject: 'rejected',
  rejected: 'rejected',
};

export async function decideConflict(ctx: Ctx, conflictId: number, i: Input) {
  const rawDecision = String(i.decision ?? '').trim().toLowerCase();
  const status = DECISION_MAP[rawDecision];
  if (!status) {
    throw new AppError(400, 'Decision must be one of: accept, modify, reject.');
  }
  const resolutionNote = str(i, 'resolutionNote', { min: 3, max: 2000, label: 'Resolution note' });
  const resolvedValue =
    status === 'modified'
      ? str(i, 'resolvedValue', { min: 1, max: 500, label: 'Resolved value' })
      : optStr(i, 'resolvedValue', 500, 'Resolved value');
  const targetCrsId = optId(i, 'targetCrsId', 'target CRS');
  const targetCommentId = optId(i, 'targetCommentId', 'target comment');
  const rawField = optStr(i, 'targetCrsField', 60, 'target CRS field');
  const targetCrsField = (rawField ?? (targetCrsId !== null ? 'conflict_resolution' : null)) as CrsTargetField | null;
  if (targetCrsField !== null && !CRS_TARGET_FIELDS.includes(targetCrsField)) {
    throw new AppError(400, `Target CRS field must be one of: ${CRS_TARGET_FIELDS.join(', ')}.`);
  }

  return tx(ctx.user, async (db) => {
    const existing = await one(
      db,
      `select id, project_id, status, precedence_status, resolution_note, resolved_value,
              target_crs_id, target_comment_id, target_crs_field
       from conflict_assessments where id = $1 for update`,
      [conflictId],
    );
    if (!existing) throw notFound();
    const m = await member(db, ctx.user, existing.project_id, true);
    need(ctx.user, 'reference.manage', m, 'assess conflicts');

    if (targetCommentId !== null) {
      const c = await one(db, 'select id, project_id from comments where id = $1', [targetCommentId]);
      if (!c || c.project_id !== existing.project_id) {
        throw new AppError(400, 'Target comment must belong to this project.');
      }
    }

    if (targetCrsId !== null) {
      const crsRow = await one(db, 'select id, project_id, status from crs where id = $1', [targetCrsId]);
      if (!crsRow || crsRow.project_id !== existing.project_id) {
        throw notFound();
      }
      if (crsRow.status === 'PUBLISHED') {
        throw new AppError(409, 'Published CRS versions cannot be changed.');
      }
      const valueToWrite = resolvedValue ?? resolutionNote;
      try {
        await db.query(
          `select apply_conflict_to_crs($1, $2, $3, $4, $5)`,
          [targetCrsId, targetCommentId, targetCrsField ?? 'conflict_resolution', valueToWrite, conflictId],
        );
      } catch (e) {
        const code = (e as { code?: string }).code;
        if (code === '42501') throw new AppError(403, (e as Error).message);
        if (code === 'P0002') throw new AppError(404, (e as Error).message);
        if (code === '22023') throw new AppError(409, (e as Error).message);
        throw e;
      }
    }

    if (targetCommentId !== null && targetCrsField === 'governing_ref') {
      await db.query(
        `update comments set governing_ref = $2, updated_at = now() where id = $1 and disposed_at is null`,
        [targetCommentId, resolvedValue ?? resolutionNote],
      );
    }

    const updated = (await one(
      db,
      `update conflict_assessments set
         status = $2,
         resolution_note = $3,
         resolved_value = $4,
         target_crs_id = coalesce($5, target_crs_id),
         target_comment_id = coalesce($6, target_comment_id),
         target_crs_field = coalesce($7, target_crs_field),
         decided_by = $8,
         decided_at = now(),
         updated_at = now()
       where id = $1
       returning id, project_id, status, precedence_status, resolution_note, resolved_value,
                 target_crs_id, target_comment_id, target_crs_field, decided_by, decided_at`,
      [conflictId, status, resolutionNote, resolvedValue, targetCrsId, targetCommentId, targetCrsField, ctx.user.id],
    ))!;

    await audit(db, ctx, {
      project: existing.project_id,
      entity: 'conflict_assessment',
      id: conflictId,
      action: status.toUpperCase(),
      old: {
        status: existing.status,
        resolution_note: existing.resolution_note,
        resolved_value: existing.resolved_value,
      },
      new: {
        status,
        resolution_note: resolutionNote,
        resolved_value: resolvedValue,
        target_crs_id: updated.target_crs_id,
        target_comment_id: updated.target_comment_id,
        target_crs_field: updated.target_crs_field,
      },
    });

    return updated;
  });
}
