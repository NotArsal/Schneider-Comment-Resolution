// Read-only revision comparison service: Rev A (baseline) vs Rev B (target).
import { as, one, q } from './db.ts';
import { notFound } from './errors.ts';
import { inMyProjects, member } from './access.ts';
import type { User } from './auth.ts';
import { refOf } from './comments.ts';
import { can } from './permissions.ts';
import { ENDED_SQL, isActive, label, type Status } from './workflow.ts';

export type CompareSide = 'FROM' | 'TO';
export type RepeatMatchKind = 'CARRIED_FORWARD' | 'DUPLICATE_OF' | 'EXTERNAL_ID' | 'EXACT_TEXT';
export type UnresolvedState = 'OPEN_NOT_CARRIED' | 'CARRIED_OPEN' | 'OPEN_WITH_LINKED_TO';

export type RevisionMeta = {
  id: number;
  document_id: number;
  rev: string;
  status: string;
  approval_status: string;
  effective_date: string | null;
  change_summary: string;
  comment_count: number;
};

export type LineageLink = {
  id: number;
  ref: string;
  rev: string | null;
  docNumber: string | null;
  sameDocument: boolean;
  sameComparison: boolean;
  status: Status;
  direction: 'IN' | 'OUT' | 'PEER';
  kind: 'CARRIED_FROM' | 'CARRIED_TO' | 'DUPLICATE_OF' | 'HAS_DUPLICATE' | 'RELATED';
  label: string;
  reason?: string;
};

export type StatusTransition = {
  fromStatus: string | null;
  toStatus: string;
  action: string;
  reason: string | null;
  at: string;
};

export type CompareRow = {
  id: number;
  ref: string;
  side: CompareSide;
  revisionId: number;
  rev: string;
  rawText: string;
  externalId: string | null;
  discipline: string;
  severity: string | null;
  status: Status;
  statusLabel: string;
  source: string;
  responsible: string | null;
  dueDate: string | null;
  overdue: boolean;
  disposed: boolean;
  matchKind: RepeatMatchKind | null;
  matchLabel: string | null;
  unresolvedState: UnresolvedState | null;
  unresolvedLabel: string | null;
  counterpart: {
    id: number;
    ref: string;
    rev: string;
    status: Status;
    statusLabel: string;
    side: CompareSide;
  } | null;
  statusDelta: {
    fromStatus: Status;
    toStatus: Status;
    changed: boolean;
    summary: string;
  } | null;
  lastTransition: StatusTransition | null;
  historyTrail: string | null;
  lineage: LineageLink[];
};

export type RevisionComparison = {
  project: { id: number; code: string; name: string; status: string };
  document: {
    id: number;
    project_id: number;
    number: string;
    title: string;
    doc_type: string;
    discipline: string;
    security_class: string;
    limited: boolean;
  };
  internal: boolean;
  revisions: RevisionMeta[];
  from: RevisionMeta | null;
  to: RevisionMeta | null;
  sameRevision: boolean;
  summary: {
    totalFrom: number;
    totalTo: number;
    new: number;
    repeated: number;
    unresolved: number;
    closed: number;
    closedFrom: number;
    closedTo: number;
    superseded: number;
    supersededFrom: number;
    supersededTo: number;
  };
  rows: {
    new: CompareRow[];
    repeated: CompareRow[];
    unresolved: CompareRow[];
    closed: CompareRow[];
    superseded: CompareRow[];
  };
};

type CommentRec = {
  id: number;
  revision_id: number;
  document_id: number;
  project_id: number;
  external_id: string | null;
  source: string;
  discipline: string;
  raw_text: string;
  normalized_text: string;
  severity: string | null;
  status: Status;
  due_date: string | null;
  carried_from: number | null;
  duplicate_of: number | null;
  disposed_at: Date | string | null;
  responsible: string | null;
  overdue: boolean;
};

type LinkedCommentRec = {
  id: number;
  carried_from: number | null;
  duplicate_of: number | null;
  revision_id: number;
  document_id: number;
  status: Status;
  rev: string;
  doc_number: string;
};

type LinkRow = {
  comment_a: number;
  comment_b: number;
  reason: string;
  status_a: Status;
  rev_a: string;
  doc_a: string;
  doc_id_a: number;
  status_b: Status;
  rev_b: string;
  doc_b: string;
  doc_id_b: number;
};

type HistoryRow = {
  comment_id: number;
  from_status: string | null;
  to_status: string;
  action: string;
  reason: string | null;
  at: Date | string;
};

const extKey = (s: string | null) => (s ? s.trim().toLowerCase() : '');

function buildTrail(entries: HistoryRow[]): string | null {
  if (!entries.length) return null;
  const seq: string[] = [];
  const first = entries[0].from_status ?? entries[0].to_status;
  seq.push(first);
  for (const h of entries) {
    if (seq[seq.length - 1] !== h.to_status) seq.push(h.to_status);
  }
  if (seq.length === 1) return label(seq[0]);
  if (seq.length <= 4) return seq.map(label).join(' → ');
  return `${label(seq[0])} → … → ${label(seq[seq.length - 2])} → ${label(seq[seq.length - 1])}`;
}

function formatDelta(fromStatus: Status, toStatus: Status) {
  return {
    fromStatus,
    toStatus,
    changed: fromStatus !== toStatus,
    summary: fromStatus === toStatus ? `${label(toStatus)} (unchanged)` : `${label(fromStatus)} → ${label(toStatus)}`,
  };
}

function emptyComparison(
  project: RevisionComparison['project'],
  document: RevisionComparison['document'],
  internal: boolean,
  revisions: RevisionMeta[],
  from: RevisionMeta | null,
  to: RevisionMeta | null,
): RevisionComparison {
  return {
    project,
    document,
    internal,
    revisions,
    from,
    to,
    sameRevision: Boolean(from && to && from.id === to.id),
    summary: {
      totalFrom: from?.comment_count ?? 0,
      totalTo: to?.comment_count ?? 0,
      new: 0,
      repeated: 0,
      unresolved: 0,
      closed: 0,
      closedFrom: 0,
      closedTo: 0,
      superseded: 0,
      supersededFrom: 0,
      supersededTo: 0,
    },
    rows: { new: [], repeated: [], unresolved: [], closed: [], superseded: [] },
  };
}

/**
 * Compares two revisions of a document (defaulting to the two most recent revisions).
 * Respects project membership, document-level access limits, and PostgreSQL RLS via as(user).
 */
export async function compareRevisions(
  user: User,
  projectId: number,
  documentId: number,
  fromRevId?: number,
  toRevId?: number,
): Promise<RevisionComparison> {
  if (!Number.isInteger(projectId) || projectId <= 0 || !Number.isInteger(documentId) || documentId <= 0) {
    throw notFound();
  }
  const db = as(user);
  const m = await member(db, user, projectId);
  const internal = can(user.role, 'internal.read', m);

  const [project, document, revisions] = await Promise.all([
    one<RevisionComparison['project']>(
      db,
      `select p.id, p.code, p.name, p.status from projects p where p.id = $1 and ${inMyProjects('p.id', 2)}`,
      [projectId, user.id],
    ),
    one<RevisionComparison['document']>(
      db,
      `select d.id, d.project_id, d.number, d.title, d.doc_type, d.discipline, d.security_class, d.limited
       from documents d
       where d.id = $1 and d.project_id = $2 and ${inMyProjects('d.project_id', 3)}`,
      [documentId, projectId, user.id],
    ),
    q<RevisionMeta>(
      db,
      `select r.id, r.document_id, r.rev, r.status, r.approval_status, r.effective_date, r.change_summary,
         (select count(*)::int from comments c where c.revision_id = r.id) as comment_count
       from revisions r
       join documents d on d.id = r.document_id
       where r.document_id = $1 and d.project_id = $2 and ${inMyProjects('d.project_id', 3)}
       order by r.id asc`,
      [documentId, projectId, user.id],
    ),
  ]);

  if (!project || !document) throw notFound();

  if (revisions.length === 0) {
    return emptyComparison(project, document, internal, [], null, null);
  }

  if (revisions.length === 1) {
    const only = revisions[0];
    if ((fromRevId !== undefined && fromRevId !== only.id) || (toRevId !== undefined && toRevId !== only.id)) {
      throw notFound();
    }
    return emptyComparison(project, document, internal, revisions, null, only);
  }

  const findRev = (revId: number) => {
    const found = revisions.find((r) => r.id === revId);
    if (!found) throw notFound();
    return found;
  };

  let from: RevisionMeta;
  let to: RevisionMeta;
  if (fromRevId !== undefined && toRevId !== undefined) {
    from = findRev(fromRevId);
    to = findRev(toRevId);
  } else if (toRevId !== undefined) {
    to = findRev(toRevId);
    const toIdx = revisions.findIndex((r) => r.id === to.id);
    from = toIdx > 0 ? revisions[toIdx - 1] : revisions[1];
  } else if (fromRevId !== undefined) {
    from = findRev(fromRevId);
    const fromIdx = revisions.findIndex((r) => r.id === from.id);
    to = fromIdx < revisions.length - 1 ? revisions[revisions.length - 1] : revisions[fromIdx - 1];
  } else {
    from = revisions[revisions.length - 2];
    to = revisions[revisions.length - 1];
  }

  const sameRevision = from.id === to.id;
  const revIds = sameRevision ? [from.id] : [from.id, to.id];

  const comments = await q<CommentRec>(
    db,
    `select c.id, c.revision_id, c.document_id, c.project_id, c.external_id, c.source, c.discipline,
       c.raw_text, c.normalized_text, c.severity, c.status, c.due_date, c.carried_from, c.duplicate_of,
       c.disposed_at, u.name as responsible,
       (c.due_date < current_date and c.status <> all(${ENDED_SQL})) as overdue
     from comments c
     left join users u on u.id = c.responsible_id
     where c.project_id = $1 and c.document_id = $2 and c.revision_id = any($3::int[]) and ${inMyProjects('c.project_id', 4)}
     order by c.id asc`,
    [projectId, documentId, revIds, user.id],
  );

  const fromComments = comments.filter((c) => c.revision_id === from.id);
  const toComments = comments.filter((c) => c.revision_id === to.id);
  const allIds = comments.map((c) => c.id);
  const allIdSet = new Set(allIds);
  const fromById = new Map(fromComments.map((c) => [c.id, c]));

  const externalTargetIds = [...new Set(
    comments
      .flatMap((c) => [c.carried_from, c.duplicate_of])
      .filter((n): n is number => n !== null && !allIdSet.has(n)),
  )];

  const [relatedComments, manualLinks, historyRows] = await Promise.all([
    allIds.length
      ? q<LinkedCommentRec>(
          db,
          `select c.id, c.carried_from, c.duplicate_of, c.revision_id, c.document_id, c.status, r.rev, d.number as doc_number
           from comments c
           join revisions r on r.id = c.revision_id
           join documents d on d.id = c.document_id
           where c.project_id = $1
             and (c.carried_from = any($2::int[]) or c.duplicate_of = any($2::int[]) or c.id = any($3::int[]))
             and ${inMyProjects('c.project_id', 4)}
           order by c.id asc`,
          [projectId, allIds, externalTargetIds, user.id],
        )
      : Promise.resolve([] as LinkedCommentRec[]),
    internal && allIds.length
      ? q<LinkRow>(
          db,
          `select l.comment_a, l.comment_b, l.reason,
             ca.status as status_a, ra.rev as rev_a, da.number as doc_a, ca.document_id as doc_id_a,
             cb.status as status_b, rb.rev as rev_b, db.number as doc_b, cb.document_id as doc_id_b
           from comment_links l
           join comments ca on ca.id = l.comment_a
           join revisions ra on ra.id = ca.revision_id
           join documents da on da.id = ca.document_id
           join comments cb on cb.id = l.comment_b
           join revisions rb on rb.id = cb.revision_id
           join documents db on db.id = cb.document_id
           where ca.project_id = $1 and cb.project_id = $1
             and (l.comment_a = any($2::int[]) or l.comment_b = any($2::int[]))
             and ${inMyProjects('ca.project_id', 3)}
           order by l.id asc`,
          [projectId, allIds, user.id],
        )
      : Promise.resolve([] as LinkRow[]),
    internal && allIds.length
      ? q<HistoryRow>(
          db,
          `select comment_id, from_status, to_status, action, reason, at
           from status_history
           where comment_id = any($1::int[])
           order by id asc`,
          [allIds],
        )
      : Promise.resolve([] as HistoryRow[]),
  ]);

  const metaById = new Map<number, { rev: string; docNumber: string; documentId: number; status: Status }>();
  for (const c of comments) {
    metaById.set(c.id, {
      rev: c.revision_id === from.id ? from.rev : to.rev,
      docNumber: document.number,
      documentId: c.document_id,
      status: c.status,
    });
  }
  for (const rc of relatedComments) {
    if (!metaById.has(rc.id)) {
      metaById.set(rc.id, {
        rev: rc.rev,
        docNumber: rc.doc_number,
        documentId: rc.document_id,
        status: rc.status,
      });
    }
  }

  // Group history by comment_id.
  const historyByComment = new Map<number, HistoryRow[]>();
  for (const h of historyRows) {
    const arr = historyByComment.get(h.comment_id);
    if (arr) arr.push(h);
    else historyByComment.set(h.comment_id, [h]);
  }

  // Build reverse carried_from / duplicate_of maps from all visible related comments.
  const carriedToBySource = new Map<number, LinkedCommentRec[]>();
  const duplicatesByTarget = new Map<number, LinkedCommentRec[]>();
  for (const rc of relatedComments) {
    if (rc.carried_from !== null) {
      const list = carriedToBySource.get(rc.carried_from);
      if (list) list.push(rc);
      else carriedToBySource.set(rc.carried_from, [rc]);
    }
    if (rc.duplicate_of !== null) {
      const list = duplicatesByTarget.get(rc.duplicate_of);
      if (list) list.push(rc);
      else duplicatesByTarget.set(rc.duplicate_of, [rc]);
    }
  }

  // Group manual comment_links by comment_id.
  const manualByComment = new Map<number, LineageLink[]>();
  const addManual = (cid: number, link: LineageLink) => {
    const list = manualByComment.get(cid);
    if (list) list.push(link);
    else manualByComment.set(cid, [link]);
  };
  for (const l of manualLinks) {
    if (allIdSet.has(l.comment_a)) {
      const sameDoc = l.doc_id_b === documentId;
      addManual(l.comment_a, {
        id: l.comment_b,
        ref: refOf(l.comment_b),
        rev: l.rev_b,
        docNumber: l.doc_b,
        sameDocument: sameDoc,
        sameComparison: allIdSet.has(l.comment_b),
        status: l.status_b,
        direction: 'PEER',
        kind: 'RELATED',
        label: `Related to ${refOf(l.comment_b)}${sameDoc ? ` on Rev ${l.rev_b}` : ` (${l.doc_b} Rev ${l.rev_b})`}`,
        reason: l.reason || undefined,
      });
    }
    if (allIdSet.has(l.comment_b)) {
      const sameDoc = l.doc_id_a === documentId;
      addManual(l.comment_b, {
        id: l.comment_a,
        ref: refOf(l.comment_a),
        rev: l.rev_a,
        docNumber: l.doc_a,
        sameDocument: sameDoc,
        sameComparison: allIdSet.has(l.comment_a),
        status: l.status_a,
        direction: 'PEER',
        kind: 'RELATED',
        label: `Related to ${refOf(l.comment_a)}${sameDoc ? ` on Rev ${l.rev_a}` : ` (${l.doc_a} Rev ${l.rev_a})`}`,
        reason: l.reason || undefined,
      });
    }
  }

  const buildLineage = (c: CommentRec): LineageLink[] => {
    const links: LineageLink[] = [];
    const seen = new Set<string>();
    const push = (link: LineageLink) => {
      const key = `${link.kind}:${link.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      links.push(link);
    };

    if (c.carried_from !== null) {
      const src = metaById.get(c.carried_from);
      if (src) {
        const sameDoc = src.documentId === documentId;
        push({
          id: c.carried_from,
          ref: refOf(c.carried_from),
          rev: src.rev,
          docNumber: src.docNumber,
          sameDocument: sameDoc,
          sameComparison: allIdSet.has(c.carried_from),
          status: src.status,
          direction: 'IN',
          kind: 'CARRIED_FROM',
          label: `Carried forward from ${refOf(c.carried_from)}${sameDoc ? ` on Rev ${src.rev}` : ` (${src.docNumber} Rev ${src.rev})`}`,
        });
      }
    }

    for (const child of carriedToBySource.get(c.id) ?? []) {
      const sameDoc = child.document_id === documentId;
      push({
        id: child.id,
        ref: refOf(child.id),
        rev: child.rev,
        docNumber: child.doc_number,
        sameDocument: sameDoc,
        sameComparison: allIdSet.has(child.id),
        status: child.status,
        direction: 'OUT',
        kind: 'CARRIED_TO',
        label: `Carried forward as ${refOf(child.id)}${sameDoc ? ` on Rev ${child.rev}` : ` (${child.doc_number} Rev ${child.rev})`}`,
      });
    }

    if (c.duplicate_of !== null) {
      const orig = metaById.get(c.duplicate_of);
      if (orig) {
        const sameDoc = orig.documentId === documentId;
        push({
          id: c.duplicate_of,
          ref: refOf(c.duplicate_of),
          rev: orig.rev,
          docNumber: orig.docNumber,
          sameDocument: sameDoc,
          sameComparison: allIdSet.has(c.duplicate_of),
          status: orig.status,
          direction: 'OUT',
          kind: 'DUPLICATE_OF',
          label: `Duplicate of ${refOf(c.duplicate_of)}${sameDoc ? ` on Rev ${orig.rev}` : ` (${orig.docNumber} Rev ${orig.rev})`}`,
        });
      }
    }

    for (const dup of duplicatesByTarget.get(c.id) ?? []) {
      const sameDoc = dup.document_id === documentId;
      push({
        id: dup.id,
        ref: refOf(dup.id),
        rev: dup.rev,
        docNumber: dup.doc_number,
        sameDocument: sameDoc,
        sameComparison: allIdSet.has(dup.id),
        status: dup.status,
        direction: 'IN',
        kind: 'HAS_DUPLICATE',
        label: `Has duplicate ${refOf(dup.id)}${sameDoc ? ` on Rev ${dup.rev}` : ` (${dup.doc_number} Rev ${dup.rev})`}`,
      });
    }

    for (const mLink of manualByComment.get(c.id) ?? []) {
      push(mLink);
    }

    return links;
  };

  // Lookup indexes on `from` for repeat detection.
  const fromByExt = new Map<string, CommentRec>();
  const fromByText = new Map<string, CommentRec>();
  for (const fc of fromComments) {
    const ek = extKey(fc.external_id);
    if (ek && !fromByExt.has(ek)) fromByExt.set(ek, fc);
    if (fc.normalized_text && !fromByText.has(fc.normalized_text)) fromByText.set(fc.normalized_text, fc);
  }

  // Track carried-forward / linked relationships from `from` -> `to`.
  const carriedToOnTarget = new Map<number, CommentRec>();
  const matchedToByFrom = new Map<number, { comment: CommentRec; kind: RepeatMatchKind }>();

  const toMatches = new Map<number, { fromComment: CommentRec; kind: RepeatMatchKind; label: string }>();
  if (!sameRevision) {
    for (const tc of toComments) {
      let match: { fromComment: CommentRec; kind: RepeatMatchKind; label: string } | null = null;
      if (tc.carried_from !== null && fromById.has(tc.carried_from)) {
        const fc = fromById.get(tc.carried_from)!;
        carriedToOnTarget.set(fc.id, tc);
        match = {
          fromComment: fc,
          kind: 'CARRIED_FORWARD',
          label: `Carried forward from ${refOf(fc.id)} on Rev ${from.rev}`,
        };
      } else if (tc.duplicate_of !== null && fromById.has(tc.duplicate_of)) {
        const fc = fromById.get(tc.duplicate_of)!;
        match = {
          fromComment: fc,
          kind: 'DUPLICATE_OF',
          label: `Marked duplicate of ${refOf(fc.id)} on Rev ${from.rev}`,
        };
      } else {
        const ek = extKey(tc.external_id);
        if (ek && fromByExt.has(ek)) {
          const fc = fromByExt.get(ek)!;
          match = {
            fromComment: fc,
            kind: 'EXTERNAL_ID',
            label: `Same external ID (${tc.external_id}) as ${refOf(fc.id)} on Rev ${from.rev}`,
          };
        } else if (tc.normalized_text && fromByText.has(tc.normalized_text)) {
          const fc = fromByText.get(tc.normalized_text)!;
          match = {
            fromComment: fc,
            kind: 'EXACT_TEXT',
            label: `Same wording as ${refOf(fc.id)} on Rev ${from.rev}`,
          };
        }
      }

      if (match) {
        toMatches.set(tc.id, match);
        if (!matchedToByFrom.has(match.fromComment.id)) {
          matchedToByFrom.set(match.fromComment.id, { comment: tc, kind: match.kind });
        }
      }
    }
  }

  const makeRow = (
    c: CommentRec,
    side: CompareSide,
    opts: {
      matchKind?: RepeatMatchKind | null;
      matchLabel?: string | null;
      unresolvedState?: UnresolvedState | null;
      unresolvedLabel?: string | null;
      counterpart?: CommentRec | null;
    } = {},
  ): CompareRow => {
    const rev = side === 'FROM' ? from.rev : to.rev;
    const history = historyByComment.get(c.id) ?? [];
    const last = history.length ? history[history.length - 1] : null;
    const cp = opts.counterpart ?? null;
    const cpSide: CompareSide = side === 'FROM' ? 'TO' : 'FROM';
    const cpRev = cp ? (cpSide === 'FROM' ? from.rev : to.rev) : null;

    const statusDelta = cp
      ? side === 'FROM'
        ? formatDelta(c.status, cp.status)
        : formatDelta(cp.status, c.status)
      : null;

    return {
      id: c.id,
      ref: refOf(c.id),
      side,
      revisionId: c.revision_id,
      rev,
      rawText: c.raw_text,
      externalId: c.external_id,
      discipline: c.discipline,
      severity: c.severity,
      status: c.status,
      statusLabel: label(c.status),
      source: c.source,
      responsible: c.responsible,
      dueDate: c.due_date,
      overdue: Boolean(c.overdue),
      disposed: Boolean(c.disposed_at),
      matchKind: opts.matchKind ?? null,
      matchLabel: opts.matchLabel ?? null,
      unresolvedState: opts.unresolvedState ?? null,
      unresolvedLabel: opts.unresolvedLabel ?? null,
      counterpart: cp
        ? {
            id: cp.id,
            ref: refOf(cp.id),
            rev: cpRev!,
            status: cp.status,
            statusLabel: label(cp.status),
            side: cpSide,
          }
        : null,
      statusDelta,
      lastTransition: last
        ? {
            fromStatus: last.from_status,
            toStatus: last.to_status,
            action: last.action,
            reason: last.reason,
            at: last.at instanceof Date ? last.at.toISOString() : String(last.at),
          }
        : null,
      historyTrail: buildTrail(history),
      lineage: buildLineage(c),
    };
  };

  // Build categorized row lists.
  const newRows: CompareRow[] = [];
  const repeatedRows: CompareRow[] = [];
  const unresolvedRows: CompareRow[] = [];
  const closedRows: CompareRow[] = [];
  const supersededRows: CompareRow[] = [];

  if (!sameRevision) {
    for (const tc of toComments) {
      const m = toMatches.get(tc.id);
      if (m) {
        repeatedRows.push(
          makeRow(tc, 'TO', {
            matchKind: m.kind,
            matchLabel: m.label,
            counterpart: m.fromComment,
          }),
        );
      } else {
        newRows.push(makeRow(tc, 'TO'));
      }
    }

    for (const fc of fromComments) {
      const carried = carriedToOnTarget.get(fc.id) ?? null;
      const linked = matchedToByFrom.get(fc.id) ?? null;

      if (carried && isActive(carried.status)) {
        unresolvedRows.push(
          makeRow(fc, 'FROM', {
            unresolvedState: 'CARRIED_OPEN',
            unresolvedLabel: `Carried forward to Rev ${to.rev} as ${refOf(carried.id)} (still ${label(carried.status).toLowerCase()})`,
            counterpart: carried,
          }),
        );
      } else if (isActive(fc.status)) {
        if (linked) {
          unresolvedRows.push(
            makeRow(fc, 'FROM', {
              unresolvedState: 'OPEN_WITH_LINKED_TO',
              unresolvedLabel: `Still open on Rev ${from.rev} (linked to ${refOf(linked.comment.id)} on Rev ${to.rev})`,
              counterpart: linked.comment,
            }),
          );
        } else {
          unresolvedRows.push(
            makeRow(fc, 'FROM', {
              unresolvedState: 'OPEN_NOT_CARRIED',
              unresolvedLabel: `Still open on Rev ${from.rev} (not carried forward to Rev ${to.rev})`,
            }),
          );
        }
      }
    }
  } else {
    for (const fc of fromComments) {
      if (isActive(fc.status)) {
        unresolvedRows.push(
          makeRow(fc, 'FROM', {
            unresolvedState: 'OPEN_NOT_CARRIED',
            unresolvedLabel: `Open on Rev ${from.rev}`,
          }),
        );
      }
    }
  }

  // Closed & Superseded include comments on `from` and `to` (distinguished by `side`).
  const sidesToScan: { side: CompareSide; list: CommentRec[] }[] = sameRevision
    ? [{ side: 'FROM', list: fromComments }]
    : [
        { side: 'FROM', list: fromComments },
        { side: 'TO', list: toComments },
      ];

  for (const { side, list } of sidesToScan) {
    for (const c of list) {
      let counterpart: CommentRec | null = null;
      if (!sameRevision) {
        if (side === 'FROM') {
          counterpart = carriedToOnTarget.get(c.id) ?? matchedToByFrom.get(c.id)?.comment ?? null;
        } else {
          counterpart = toMatches.get(c.id)?.fromComment ?? null;
        }
      }

      if (c.status === 'CLOSED') {
        closedRows.push(
          makeRow(c, side, {
            matchKind: side === 'TO' ? (toMatches.get(c.id)?.kind ?? null) : null,
            matchLabel: side === 'TO' ? (toMatches.get(c.id)?.label ?? null) : null,
            counterpart,
          }),
        );
      } else if (c.status === 'SUPERSEDED') {
        const carriedTarget = carriedToOnTarget.get(c.id);
        supersededRows.push(
          makeRow(c, side, {
            matchKind: carriedTarget ? 'CARRIED_FORWARD' : null,
            matchLabel: carriedTarget
              ? `Carried forward to Rev ${to.rev} as ${refOf(carriedTarget.id)} (${label(carriedTarget.status)})`
              : side === 'FROM' && !sameRevision
                ? `Superseded on Rev ${from.rev} (no carried-forward copy on Rev ${to.rev})`
                : `Superseded on Rev ${side === 'FROM' ? from.rev : to.rev}`,
            counterpart,
          }),
        );
      }
    }
  }

  return {
    project,
    document,
    internal,
    revisions,
    from,
    to,
    sameRevision,
    summary: {
      totalFrom: fromComments.length,
      totalTo: toComments.length,
      new: newRows.length,
      repeated: repeatedRows.length,
      unresolved: unresolvedRows.length,
      closed: closedRows.length,
      closedFrom: closedRows.filter((r) => r.side === 'FROM').length,
      closedTo: closedRows.filter((r) => r.side === 'TO').length,
      superseded: supersededRows.length,
      supersededFrom: supersededRows.filter((r) => r.side === 'FROM').length,
      supersededTo: supersededRows.filter((r) => r.side === 'TO').length,
    },
    rows: {
      new: newRows,
      repeated: repeatedRows,
      unresolved: unresolvedRows,
      closed: closedRows,
      superseded: supersededRows,
    },
  };
}
