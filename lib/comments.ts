// Comment service: create, search, and every workflow step.
import { as, one, q, tx, vec, type Db, type Row } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { ESCALATION_OPEN, OWNERLESS, REOPEN_ASKED, audit, inMyProjects, loadComment, mayBeQuoted, member, need, type Comment } from './access.ts';
import type { Ctx, User } from './auth.ts';
import { can, type Member, type Permission } from './permissions.ts';
import { EMBEDDING_MODEL, embedOne } from './embeddings.ts';
import { enqueue } from './jobs.ts';
import { notify } from './notify.ts';
import { normalize } from './text.ts';
import { CATEGORIES } from './training.ts';
import { bool, id, oneOf, optDate, optId, optStr, str, type Input } from './validate.ts';
import { closureChecks, refusal, rule, skippedStages, label, ENDED, ENDED_SQL, type ClosureRules, type Facts, type Status, type WorkflowAction } from './workflow.ts';

export const DISCIPLINES = ['Electrical', 'Instrumentation & Control', 'Mechanical', 'Structural', 'Safety & Compliance', 'Documentation', 'Interface'] as const;
export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
export const SEVERITIES = ['MINOR', 'MAJOR', 'CRITICAL'] as const;
export const REJECT_CODES = ['FACTUAL_ERROR', 'IRRELEVANT_SOURCE', 'MISSING_EVIDENCE', 'OTHER'] as const;
export const DISPOSITIONS = ['ACCEPTED', 'ACCEPTED_AS_NOTED', 'NOTED', 'NOT_ACCEPTED'] as const;
export const refOf = (n: number) => `CMT-${String(n).padStart(5, '0')}`;

// ---------- Create ----------

export type NewComment = {
  revisionId: number; text: string; discipline: string; externalId: string | null; packageSystem: string | null; commentType: string | null;
  location: string | null; priority: string | null; severity: string | null; dueDate: string | null;
  source: 'MANUAL' | 'EXCEL' | 'PDF' | 'CUSTOMER' | 'CARRIED_FORWARD'; carriedFrom?: number; proposedResolution?: string | null;
};

export type Duplicate = {
  id: number;
  ref: string;
  text: string;
  status: string;
  why: string;
  rev: string;
  rev_status: string;
  same_revision: boolean;
  match_kind: 'EXTERNAL_ID' | 'EXACT_TEXT' | 'SEMANTIC';
  similarity: number | null;
};

const envNum = (name: string, fallback: number) => {
  const raw = process.env[name];
  const v = Number(raw);
  return raw && Number.isFinite(v) && v > 0 && v <= 1 ? v : fallback;
};

/** Same-revision semantic duplicate floor (matches original repo behavior so distinct comments on the same
 *  subsystem/revision — e.g. busbar fault rating variants in tests/features.test.ts up to ~0.92 — are not blocked). */
export const NEAR_DUPLICATE = 0.95;

/** Cross-revision semantic duplicate floor for all-MiniLM-L6-v2 (env-configurable via DUPLICATE_SIMILARITY).
 *  Calibrated against real embeddings: unrelated same-doc comments score ~0.14-0.23, while cross-revision
 *  paraphrases score ~0.79-0.90+. Exact text & external ID always match regardless of revision or vector. */
export const DUPLICATE_SIMILARITY = envNum('DUPLICATE_SIMILARITY', 0.78);

/** Section 19.2. Cross-revision check across all revisions of the same document (and external ID project-wide).
 *  Only suggests: a person confirms, and existing records/history are never merged or deleted. */
export async function findDuplicates(db: Db, p: { projectId: number; documentId: number; revisionId: number; externalId: string | null; text: string; vector: number[] | null }): Promise<Duplicate[]> {
  const rows = await q(db, `select c.id, c.raw_text, c.status, c.document_id, r.rev, r.status as rev_status,
      (c.revision_id = $4) as same_revision,
      (c.external_id is not null and c.external_id = $2) as same_ext,
      (c.document_id = $3 and c.normalized_text = $5) as same_text,
      case when $6::vector is not null and c.embedding_model = $7 then 1 - (c.embedding <=> $6::vector) else null end as sim
    from comments c join revisions r on r.id = c.revision_id
    where c.project_id = $1 and c.disposed_at is null and (
      (c.external_id is not null and c.external_id = $2)
      or (c.document_id = $3 and (
        c.normalized_text = $5
        or ($6::vector is not null and c.embedding_model = $7 and (
          (c.revision_id = $4 and 1 - (c.embedding <=> $6::vector) >= $8)
          or (c.revision_id <> $4 and 1 - (c.embedding <=> $6::vector) >= $9)
        ))
      ))
    )
    order by
      (c.external_id is not null and c.external_id = $2) desc,
      (c.document_id = $3 and c.normalized_text = $5) desc,
      (c.revision_id = $4) desc,
      sim desc nulls last,
      c.id
    limit 5`,
    [p.projectId, p.externalId, p.documentId, p.revisionId, normalize(p.text), p.vector && vec(p.vector), EMBEDDING_MODEL, NEAR_DUPLICATE, DUPLICATE_SIMILARITY]);
  return rows.map((r) => {
    const match_kind: Duplicate['match_kind'] = r.same_ext ? 'EXTERNAL_ID' : r.same_text ? 'EXACT_TEXT' : 'SEMANTIC';
    const similarity = match_kind === 'SEMANTIC' && r.sim !== null ? +Number(r.sim).toFixed(3) : null;
    const pct = similarity !== null ? `${Math.round(similarity * 100)}% match` : '';
    const revNote = `Rev ${r.rev}`;
    const sameDoc = r.document_id === p.documentId;
    const why = match_kind === 'EXTERNAL_ID'
      ? (sameDoc ? `same external ID (${revNote})` : `same external ID on another document (${revNote})`)
      : match_kind === 'EXACT_TEXT'
        ? (r.same_revision ? `exact wording on this revision (${revNote})` : `exact wording on ${revNote}`)
        : (r.same_revision ? `similar wording on this revision (${revNote}, ${pct})` : `similar wording on ${revNote} (${pct})`);
    return {
      id: r.id, ref: refOf(r.id), text: r.raw_text, status: r.status, why,
      rev: r.rev, rev_status: r.rev_status, same_revision: r.same_revision, match_kind, similarity,
    };
  });
}

/** Without a vector the comment is saved anyway and a background job adds it. */
export async function insertComment(db: Db, ctx: Ctx, n: NewComment, vector: number[] | null): Promise<number> {
  const r = await one(db, `select r.id, r.document_id, d.project_id, p.customer_id from revisions r
    join documents d on d.id = r.document_id join projects p on p.id = d.project_id where r.id = $1`, [n.revisionId]);
  if (!r) throw notFound();
  const row = (await one<{ id: number }>(db, `insert into comments (customer_id, project_id, document_id, revision_id, external_id, source, discipline,
      package_system, comment_type, raw_text, normalized_text, location, priority, severity, due_date, carried_from, embedding, embedding_model, proposed_resolution, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::vector,$18,$19,$20) returning id`,
    [r.customer_id, r.project_id, r.document_id, r.id, n.externalId, n.source, n.discipline, n.packageSystem, n.commentType, n.text, normalize(n.text),
      n.location, n.priority, n.severity, n.dueDate, n.carriedFrom ?? null, vector && vec(vector), vector && EMBEDDING_MODEL, n.proposedResolution ?? null, ctx.user.id]))!;
  if (!vector) await enqueue(db, ctx, 'EMBED_COMMENT', row.id);
  await db.query(`insert into status_history (comment_id, to_status, action, user_id) values ($1, 'NEW', 'CREATE', $2)`, [row.id, ctx.user.id]);
  await audit(db, ctx, { project: r.project_id, entity: 'comment', id: row.id, action: 'CREATE', new: n });
  // New work for whoever assigns it. Imports and carried-forward comments arrive in bulk and would only make noise.
  if (n.source === 'MANUAL' || n.source === 'CUSTOMER') await notify(db, ctx, { project: r.project_id, comment: row.id, link: `/comments/${row.id}` }, { roles: ['PROJECT_MANAGER'] }, `New comment ${refOf(row.id)} needs an owner`);
  return row.id;
}

export async function createComment(ctx: Ctx, i: Input) {
  const text = str(i, 'text', { min: 10, label: 'Comment text' });
  const vector = await embedOne(text); // before the transaction, so it holds no locks while the model runs
  return tx(ctx.user, async (db) => {
    const revisionId = id(i, 'revisionId', 'document revision');
    const r = await one(db, 'select r.document_id, d.project_id from revisions r join documents d on d.id = r.document_id where r.id = $1', [revisionId]);
    if (!r) throw notFound();
    const m = await member(db, ctx.user, r.project_id, true);
    need(ctx.user, 'comment.create', m, 'create comments');
    const isCustomer = ctx.user.role === 'CUSTOMER';
    const n: NewComment = {
      revisionId, text, proposedResolution: optStr(i, 'proposedResolution', 2000, 'Proposed resolution'), discipline: oneOf(i, 'discipline', DISCIPLINES, 'Discipline'),
      externalId: optStr(i, 'externalId', 100, 'External ID'), packageSystem: optStr(i, 'packageSystem', 200, 'Package'),
      commentType: optStr(i, 'commentType', 100, 'Comment type'), location: optStr(i, 'location', 300, 'Location'),
      priority: null, severity: null, dueDate: optDate(i, 'dueDate', 'Due date'), source: isCustomer ? 'CUSTOMER' : 'MANUAL',
    };
    // Two people saving the same comment at once: the second one waits, then sees the first as a duplicate.
    await db.query('select pg_advisory_xact_lock(72, $1)', [r.project_id]);
    if (!bool(i, 'confirmDuplicate')) {
      const duplicates = await findDuplicates(db, { projectId: r.project_id, documentId: r.document_id, revisionId, externalId: n.externalId, text, vector });
      if (duplicates.length) throw new AppError(409, 'This looks like an existing comment. Check it before creating another.', { duplicates });
    }
    const newId = await insertComment(db, ctx, n, vector);
    return { id: newId, redirect: `/comments/${newId}` };
  });
}

// ---------- Facts used by the workflow rules ----------

/** When the comment last entered a stage. A decision or action from an earlier pass does not fill the stage again. */
const entered = (s: Status) => `coalesce((select max(at) from status_history where comment_id = $1 and to_status = '${s}'), '-infinity')`;

export async function loadFacts(db: Db, c: Comment): Promise<Facts> {
  const r = (await one(db, `select
    (select state from responses where comment_id = $1 order by version desc limit 1) as last_state,
    (select created_by from responses where comment_id = $1 order by version desc limit 1) as last_author,
    (select id from responses where comment_id = $1 and state = 'APPROVED') as approved_id,
    (select count(*)::int from clarifications where comment_id = $1 and state <> 'RESOLVED') as open_clar,
    (select count(*)::int from decisions where comment_id = $1 and state = 'PENDING') as pending_dec,
    (select count(*)::int from decisions where comment_id = $1 and state = 'APPROVED' and approved_at >= ${entered('DECISION_PENDING')}) as approved_dec,
    (select count(*)::int from actions where comment_id = $1 and created_at >= ${entered('ACTION_PENDING')}) as actions,
    (select count(*)::int from actions where comment_id = $1 and mandatory and state = 'OPEN') as open_actions,
    (select count(*)::int from evidence where comment_id = $1 and not superseded and upload_state = 'STORED' and approval_status <> 'REJECTED') as evidence,
    (select count(*)::int from evidence where comment_id = $1 and not superseded and upload_state = 'STORED' and approval_status = 'APPROVED') as approved_evidence,
    (select coalesce(p.closure_rules, cu.closure_rules) from projects p join customers cu on cu.id = p.customer_id where p.id = $2) as rules,
    exists (select 1 from crs_items ci join crs on crs.id = ci.crs_id join responses rs on rs.id = ci.response_id
      where ci.comment_id = $1 and rs.state = 'APPROVED' and crs.status in ('APPROVED','PUBLISHED')
        and not exists (select 1 from evidence e where e.comment_id = $1 and e.reviewed_at > crs.created_at)) as crs_covers`, [c.id, c.project_id]))!;
  const rules = r.rules as ClosureRules;
  return {
    hasDraft: r.last_state === 'DRAFT', draftAuthorId: r.last_author, approvedResponseId: r.approved_id,
    openClarifications: r.open_clar, pendingDecisions: r.pending_dec, approvedDecisions: r.approved_dec, actions: r.actions,
    openMandatoryActions: r.open_actions, currentEvidence: r.evidence, approvedEvidence: r.approved_evidence,
    evidenceRequired: c.evidence_required && rules.evidence, referenceRequired: rules.reference, crsRequired: rules.crs, crsCovers: r.crs_covers,
  };
}

// ---------- Workflow ----------

export type Op = { db: Db; ctx: Ctx; c: Comment; m: Member; i: Input };

/** The only place that writes comments.status. */
export async function transition(o: Op, action: WorkflowAction, reason: string | null = null) {
  const { db, ctx, c, m } = o;
  const r = rule(action);
  need(ctx.user, r.permission, m, `${label(action).toLowerCase()} on this comment`);
  const refused = refusal(action, c.status, await loadFacts(db, c), ctx.user.id);
  if (refused) throw new AppError(409, refused);
  if (c.status === r.to) return; // another draft, question or reclassification in the same stage
  const skipped = skippedStages(c.status, r.to);
  if (skipped.length && (reason ?? '').length < 5) {
    throw new AppError(400, `Say why these stages are skipped: ${skipped.map(label).join(', ')}.`);
  }
  const note = skipped.length ? `Skipped ${skipped.map(label).join(', ')}: ${reason}` : reason;
  await db.query('update comments set status = $2, updated_at = now() where id = $1', [c.id, r.to]);
  await db.query('insert into status_history (comment_id, from_status, to_status, action, reason, user_id) values ($1,$2,$3,$4,$5,$6)',
    [c.id, c.status, r.to, action, note, ctx.user.id]);
  await audit(db, ctx, { project: c.project_id, entity: 'comment', id: c.id, action, old: { status: c.status }, new: { status: r.to, reason: note } });
  c.status = r.to;
}

const log = (o: Op, entity: string, entityId: number, action: string, value?: unknown) =>
  audit(o.db, o.ctx, { project: o.c.project_id, entity, id: entityId, action, new: { comment_id: o.c.id, ...(value as object) } });

const allow = (o: Op, p: Permission, what: string, stages?: Status[]) => {
  need(o.ctx.user, p, o.m, what);
  if (stages && !stages.includes(o.c.status)) throw new AppError(409, `You can ${what} only while the comment is: ${stages.map(label).join(', ')}.`);
};

const WORKING: Status[] = ['RESPONSE_DRAFTED', 'CLARIFICATION_PENDING', 'DECISION_PENDING', 'ACTION_PENDING', 'EVIDENCE_PENDING'];

async function child(o: Op, table: string, columns: string, key: string, what: string): Promise<Row> {
  const row = await one(o.db, `select ${columns} from ${table} where id = $1 and comment_id = $2`, [id(o.i, key, what), o.c.id]);
  if (!row) throw notFound();
  return row;
}

async function projectMember(o: Op, key: string, what: string, roles: string[]): Promise<number> {
  const userId = id(o.i, key, what);
  const u = await one(o.db, `select 1 from project_members m join users u on u.id = m.user_id
    where m.project_id = $1 and u.id = $2 and u.active and u.role = any($3)`, [o.c.project_id, userId, roles]);
  if (!u) throw new AppError(400, `The ${what} must be an active member of this project.`);
  if (!(await one(o.db, 'select sees_document($1, $2) as yes', [userId, o.c.document_id]))!.yes) throw new AppError(409, `Access to this document is limited, and the ${what} is not on its list.`);
  return userId;
}

export async function setClassification(o: Op, v: Input) {
  const category = oneOf(v, 'category', CATEGORIES, 'Category');
  const severity = oneOf(v, 'severity', SEVERITIES, 'Severity');
  const priority = oneOf(v, 'priority', PRIORITIES, 'Priority');
  const old = { category: o.c.category, severity: o.c.severity, priority: o.c.priority };
  await transition(o, 'CLASSIFY');
  await o.db.query('update comments set category = $2, severity = $3, priority = $4, updated_at = now() where id = $1', [o.c.id, category, severity, priority]);
  await audit(o.db, o.ctx, { project: o.c.project_id, entity: 'comment', id: o.c.id, action: 'SET_CLASSIFICATION', old, new: { category, severity, priority } });
}

export async function saveResponse(o: Op, body: string, disposition: string | null, aiRecordId: number | null = null) {
  await transition(o, 'SAVE_RESPONSE');
  const r = (await one<{ id: number; version: number }>(o.db, `insert into responses (comment_id, version, body, disposition, ai_record_id, created_by)
    select $1::int, coalesce(max(version), 0) + 1, $2, $5, $3::int, $4::int from responses where comment_id = $1 returning id, version`,
    [o.c.id, body, aiRecordId, o.ctx.user.id, disposition]))!;
  await o.db.query(`update responses set state = 'SUPERSEDED' where comment_id = $1 and state = 'DRAFT' and id <> $2`, [o.c.id, r.id]);
  await log(o, 'response', r.id, 'CREATE', { version: r.version, disposition, ai_record_id: aiRecordId });
}

async function approval(o: Op, kind: string, outcome: string, responseId: number | null, remarks: string) {
  await o.db.query('insert into approvals (comment_id, kind, outcome, response_id, remarks, user_id) values ($1,$2,$3,$4,$5,$6)',
    [o.c.id, kind, outcome, responseId, remarks, o.ctx.user.id]);
}

/** Evidence approval belongs to one approval of the response: a return or a reopen takes it back. */
const unapproveEvidence = (o: Op) => o.db.query(`update evidence set approval_status = 'PENDING' where comment_id = $1 and approval_status = 'APPROVED'`, [o.c.id]);

/** Tells people about a change to this comment. */
const tell = (o: Op, to: Parameters<typeof notify>[3], message: string) =>
  notify(o.db, o.ctx, { project: o.c.project_id, comment: o.c.id, link: `/comments/${o.c.id}` }, to, `${refOf(o.c.id)}: ${message}`);

/** The end of a comment, or its reopening, is news for the customer, who raised it and who owns it. Never the reason: it may be internal. */
const tellAll = (o: Op, message: string) => tell(o, { users: [o.c.responsible_id, o.c.created_by], roles: ['CUSTOMER'] }, message);

export const disposition = (i: Input) => (i.disposition ? oneOf(i, 'disposition', DISPOSITIONS, 'Disposition') : null);

const reason = (o: Op, min = 5) => str(o.i, 'reason', { min, max: 1000, label: 'Reason' });

const HANDLERS: Record<string, (o: Op) => Promise<unknown>> = {
  START_REVIEW: (o) => transition(o, 'START_REVIEW'),

  ASSIGN: async (o) => {
    allow(o, 'comment.assign', 'assign comments');
    const responsible = await projectMember(o, 'responsibleId', 'responsible engineer', ['ENGINEER', 'REVIEWER']);
    const due = optDate(o.i, 'dueDate', 'Due date'), clear = !due && bool(o.i, 'setDue'); // the single form sends its date; empty there means none
    await o.db.query('update comments set responsible_id = $2, due_date = case when $4 then null else coalesce($3, due_date) end, updated_at = now() where id = $1', [o.c.id, responsible, due, clear]);
    await audit(o.db, o.ctx, { project: o.c.project_id, entity: 'comment', id: o.c.id, action: 'ASSIGN',
      old: { responsible_id: o.c.responsible_id, due_date: o.c.due_date }, new: { responsible_id: responsible, due_date: clear ? null : due ?? o.c.due_date } });
    if (responsible !== o.c.responsible_id) await tell(o, { users: [responsible] }, `assigned to you${due ? `, due ${due}` : ''}`);
  },

  SET_EVIDENCE_RULE: async (o) => {
    allow(o, 'comment.dispose', 'change the evidence rule');
    const required = bool(o.i, 'required');
    const why = reason(o);
    await o.db.query('update comments set evidence_required = $2, updated_at = now() where id = $1', [o.c.id, required]);
    await audit(o.db, o.ctx, { project: o.c.project_id, entity: 'comment', id: o.c.id, action: 'SET_EVIDENCE_RULE', old: { required: o.c.evidence_required }, new: { required, reason: why } });
  },

  CLASSIFY: (o) => setClassification(o, o.i),

  SAVE_RESPONSE: (o) => saveResponse(o, str(o.i, 'body', { min: 10, max: 10000, label: 'Response' }), disposition(o.i)),

  ASK_CLARIFICATION: async (o) => {
    const question = str(o.i, 'question', { min: 10, max: 2000, label: 'Question' });
    await transition(o, 'ASK_CLARIFICATION');
    const r = (await one(o.db, 'insert into clarifications (comment_id, question, asked_by) values ($1,$2,$3) returning id', [o.c.id, question, o.ctx.user.id]))!;
    await log(o, 'clarification', r.id, 'ASK', { question });
    await tell(o, { roles: ['CUSTOMER'] }, 'a question needs your answer');
  },
  ANSWER_CLARIFICATION: async (o) => {
    allow(o, 'clarification.answer', 'answer clarifications');
    const cl = await child(o, 'clarifications', 'id, state, asked_by', 'clarificationId', 'clarification');
    if (cl.state === 'RESOLVED') throw new AppError(409, 'This clarification is already resolved.');
    const answer = str(o.i, 'answer', { min: 2, max: 4000, label: 'Answer' });
    await o.db.query(`update clarifications set answer = $2, answered_by = $3, answered_at = now(), state = 'ANSWERED' where id = $1`, [cl.id, answer, o.ctx.user.id]);
    await log(o, 'clarification', cl.id, 'ANSWER', { answer });
    await tell(o, { users: [cl.asked_by, o.c.responsible_id] }, 'your question was answered');
  },
  RESOLVE_CLARIFICATION: async (o) => {
    allow(o, 'clarification.resolve', 'resolve clarifications');
    const cl = await child(o, 'clarifications', 'id, state', 'clarificationId', 'clarification');
    if (cl.state !== 'ANSWERED') throw new AppError(409, 'Only an answered clarification can be resolved.');
    await o.db.query(`update clarifications set state = 'RESOLVED' where id = $1`, [cl.id]);
    await log(o, 'clarification', cl.id, 'RESOLVE');
  },

  TO_DECISION: (o) => transition(o, 'TO_DECISION', optStr(o.i, 'reason')),
  ADD_DECISION: async (o) => {
    allow(o, 'decision.create', 'record decisions', ['DECISION_PENDING']);
    const body = str(o.i, 'body', { min: 5, label: 'Decision' }), rationale = str(o.i, 'rationale', { min: 5, label: 'Rationale' });
    const r = (await one(o.db, 'insert into decisions (comment_id, body, rationale, created_by) values ($1,$2,$3,$4) returning id', [o.c.id, body, rationale, o.ctx.user.id]))!;
    await log(o, 'decision', r.id, 'CREATE', { body, rationale });
    await tell(o, { roles: ['REVIEWER'] }, 'a decision needs your approval');
  },
  REVIEW_DECISION: async (o) => {
    allow(o, 'decision.approve', 'approve decisions', ['DECISION_PENDING']);
    const d = await child(o, 'decisions', 'id, state, created_by', 'decisionId', 'decision');
    if (d.state !== 'PENDING') throw new AppError(409, 'This decision has already been reviewed.');
    if (d.created_by === o.ctx.user.id) throw new AppError(409, 'You recorded this decision, so someone else must approve it.');
    const outcome = oneOf(o.i, 'outcome', ['APPROVED', 'REJECTED'] as const, 'Outcome');
    await o.db.query('update decisions set state = $2, approved_by = $3, approved_at = now() where id = $1', [d.id, outcome, o.ctx.user.id]);
    await approval(o, 'DECISION', outcome, null, optStr(o.i, 'remarks') ?? '');
    await log(o, 'decision', d.id, outcome);
    await tell(o, { users: [d.created_by, o.c.responsible_id] }, `the decision was ${outcome.toLowerCase()}`);
  },

  /** The author takes back a decision nobody has reviewed, for example when no one else can approve it. */
  WITHDRAW_DECISION: async (o) => {
    allow(o, 'decision.create', 'withdraw decisions', ['DECISION_PENDING']);
    const d = await child(o, 'decisions', 'id, state, created_by', 'decisionId', 'decision');
    if (d.created_by !== o.ctx.user.id) throw new AppError(403, 'Only the person who recorded this decision can withdraw it.');
    if (d.state !== 'PENDING') throw new AppError(409, 'Only a decision that is still waiting for review can be withdrawn.');
    await o.db.query(`update decisions set state = 'WITHDRAWN' where id = $1`, [d.id]);
    await log(o, 'decision', d.id, 'WITHDRAW', { reason: optStr(o.i, 'reason', 1000, 'Reason') });
  },

  TO_ACTION: (o) => transition(o, 'TO_ACTION', optStr(o.i, 'reason')),
  ADD_ACTION: async (o) => {
    allow(o, 'action.create', 'add actions', ['ACTION_PENDING']);
    const description = str(o.i, 'description', { min: 5, label: 'Action' });
    const assignee = await projectMember(o, 'assigneeId', 'assignee', ['ENGINEER', 'REVIEWER', 'PROJECT_MANAGER']);
    const due = optDate(o.i, 'dueDate', 'Due date'), mandatory = bool(o.i, 'mandatory');
    const r = (await one(o.db, 'insert into actions (comment_id, description, assignee_id, mandatory, due_date, created_by) values ($1,$2,$3,$4,$5,$6) returning id',
      [o.c.id, description, assignee, mandatory, due, o.ctx.user.id]))!;
    await log(o, 'action', r.id, 'CREATE', { description, assignee, mandatory, due });
    await tell(o, { users: [assignee] }, `an action was assigned to you${due ? `, due ${due}` : ''}`);
  },
  COMPLETE_ACTION: async (o) => {
    allow(o, 'action.complete', 'complete actions');
    const a = await child(o, 'actions', 'id, state, created_by', 'actionId', 'action');
    if (a.state === 'DONE') throw new AppError(409, 'This action is already complete.');
    const note = str(o.i, 'note', { min: 3, label: 'Completion note' });
    await o.db.query(`update actions set state = 'DONE', note = $2, done_by = $3, done_at = now() where id = $1`, [a.id, note, o.ctx.user.id]);
    await log(o, 'action', a.id, 'COMPLETE', { note });
    await tell(o, { users: [a.created_by, o.c.responsible_id] }, 'an action was completed');
  },

  TO_EVIDENCE: (o) => transition(o, 'TO_EVIDENCE', optStr(o.i, 'reason')),
  REVISE_RESPONSE: (o) => transition(o, 'REVISE_RESPONSE', reason(o)),
  SUBMIT_APPROVAL: async (o) => {
    await transition(o, 'SUBMIT_APPROVAL');
    // Otherwise it would wait for nobody: the author may not approve their own response.
    const author = (await one(o.db, 'select created_by from responses where comment_id = $1 order by version desc limit 1', [o.c.id]))!.created_by;
    if (!(await one(o.db, `select 1 from project_members m join users u on u.id = m.user_id where m.project_id = $1 and u.active and u.id <> $2
        and (u.role = 'REVIEWER' or (u.role = 'PROJECT_MANAGER' and m.can_approve)) and sees_document(u.id, $3) limit 1`, [o.c.project_id, author, o.c.document_id]))) {
      throw new AppError(409, 'Nobody else in this project may approve this response. Ask an administrator to add a reviewer, or to let a project manager approve.');
    }
    await tell(o, { approvers: true }, 'a response is waiting for approval');
  },

  APPROVE: async (o) => {
    const remarks = optStr(o.i, 'remarks', 1000, 'Remarks');
    await transition(o, 'APPROVE', remarks);
    const waiting = await one(o.db, `select series from evidence where comment_id = $1 and not superseded and upload_state = 'PENDING' limit 1`, [o.c.id]);
    if (waiting) throw new AppError(409, `Evidence E${waiting.series} is still waiting for the file store. Approve once it is stored.`);
    const r = (await one(o.db, `update responses set state = 'APPROVED' where id = (select id from responses where comment_id = $1 order by version desc limit 1) returning id, created_by`, [o.c.id]))!;
    await o.db.query(`update evidence set approval_status = 'APPROVED' where comment_id = $1 and not superseded and upload_state = 'STORED' and approval_status = 'PENDING'`, [o.c.id]);
    await approval(o, 'TECHNICAL', 'APPROVED', r.id, remarks ?? '');
    await log(o, 'response', r.id, 'APPROVED');
    await tell(o, { users: [r.created_by, o.c.responsible_id] }, 'the response was approved');
    await tell(o, { roles: ['CUSTOMER'] }, 'a response is ready for you to review');
  },
  /** One bad file does not have to send everything back. It stays on record, and counts for nothing until a new version replaces it. */
  REJECT_EVIDENCE: async (o) => {
    allow(o, 'comment.approve', 'reject evidence', ['EVIDENCE_PENDING', 'APPROVAL_PENDING', 'CRS_PENDING']);
    const e = await child(o, 'evidence', 'id, series, version, superseded, approval_status, uploaded_by', 'evidenceId', 'evidence item');
    if (e.superseded) throw new AppError(409, 'A newer version of this evidence exists.');
    if (e.approval_status === 'REJECTED') throw new AppError(409, 'This evidence is already rejected.');
    const why = reason(o);
    await o.db.query(`update evidence set approval_status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), review_remark = $3 where id = $1`, [e.id, o.ctx.user.id, why]);
    await log(o, 'evidence', e.id, 'REJECT', { series: e.series, version: e.version, reason: why });
    await tell(o, { users: [e.uploaded_by, o.c.responsible_id] }, `evidence E${e.series} was rejected: ${why}`);
  },
  RETURN: async (o) => {
    const why = reason(o);
    await transition(o, 'RETURN', why);
    const r = await one(o.db, `update responses set state = 'REJECTED' where id = (select id from responses where comment_id = $1 order by version desc limit 1) returning id, created_by`, [o.c.id]);
    await unapproveEvidence(o);
    await approval(o, 'TECHNICAL', 'REJECTED', r?.id ?? null, why);
    await tell(o, { users: [r?.created_by, o.c.responsible_id] }, `returned for rework: ${why}`);
  },

  CLOSE: async (o) => {
    need(o.ctx.user, 'comment.close', o.m, 'close comments in this project');
    const closeReason = str(o.i, 'reason', { min: 0, max: 1000, label: 'Closure reason' });
    const governingRef = str(o.i, 'governingRef', { min: 0, max: 300, label: 'Governing reference' });
    const f = await loadFacts(o.db, o.c);
    const checks = closureChecks(f, { authorized: true, reason: closeReason, governingRef });
    if (checks.some((x) => !x.ok)) throw new AppError(409, `Cannot close yet. Missing: ${checks.filter((x) => !x.ok).map((x) => x.label).join('; ')}.`, { checks });
    await transition(o, 'CLOSE', closeReason);
    const recorded = governingRef || 'Not required'; // only when the project's closure rules allow it
    if (governingRef) await o.db.query('update comments set governing_ref = $2 where id = $1', [o.c.id, governingRef]);
    await o.db.query('insert into closures (comment_id, reason, governing_ref, response_id, user_id) values ($1,$2,$3,$4,$5)',
      [o.c.id, closeReason, recorded, f.approvedResponseId, o.ctx.user.id]);
    // A closed case is only a candidate: it stays DRAFT until a reviewer promotes it (11.4).
    const k = (await one(o.db, `insert into knowledge (comment_id, project_id, revision_id, discipline, problem, resolution, governing_ref, embedding, embedding_model)
      select c.id, c.project_id, c.revision_id, c.discipline, c.raw_text, r.body, $2, c.embedding, c.embedding_model from comments c join responses r on r.id = $3 where c.id = $1 returning id, embedding_model`,
      [o.c.id, recorded, f.approvedResponseId]))!;
    if (!k.embedding_model) await enqueue(o.db, o.ctx, 'EMBED_KNOWLEDGE', k.id);
    await tellAll(o, 'closed');
  },

  REQUEST_REOPEN: async (o) => {
    allow(o, 'comment.requestReopen', 'request a reopen', ['CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN']);
    const why = reason(o);
    if (await one(o.db, `select 1 from reopen_requests x where x.comment_id = $1 and ${REOPEN_ASKED}`, [o.c.id])) throw new AppError(409, 'Reopening was already requested and is waiting for an answer.');
    await o.db.query('insert into reopen_requests (comment_id, reason, user_id) values ($1,$2,$3)', [o.c.id, why, o.ctx.user.id]);
    await log(o, 'comment', o.c.id, 'REQUEST_REOPEN', { reason: why });
    await tell(o, { roles: ['REVIEWER', 'PROJECT_MANAGER'] }, `reopening was requested: ${why}`);
  },
  DECLINE_REOPEN: async (o) => {
    allow(o, 'comment.reopen', 'answer reopen requests');
    const why = reason(o);
    const asked = await q(o.db, `update reopen_requests x set declined_by = $2, declined_at = now(), decline_reason = $3 where x.comment_id = $1 and ${REOPEN_ASKED} returning user_id`, [o.c.id, o.ctx.user.id, why]);
    if (!asked.length) throw new AppError(409, 'Nobody is waiting for an answer to a reopen request.');
    await log(o, 'comment', o.c.id, 'DECLINE_REOPEN', { reason: why });
    await tell(o, { users: asked.map((r) => r.user_id) }, `reopening was declined: ${why}`);
  },
  REOPEN: async (o) => {
    const why = reason(o);
    await transition(o, 'REOPEN', why);
    // The old approvals stay on record but no longer count toward closure.
    for (const r of await q(o.db, `update responses set state = 'SUPERSEDED' where comment_id = $1 and state in ('APPROVED','DRAFT') returning id, version`, [o.c.id])) {
      await log(o, 'response', r.id, 'SUPERSEDED', { version: r.version, reason: 'The comment was reopened' });
    }
    await unapproveEvidence(o);
    for (const k of await q(o.db, `update knowledge set state = 'RETIRED', reviewed_by = $2, reviewed_at = now() where comment_id = $1 and state <> 'RETIRED' returning id`, [o.c.id, o.ctx.user.id])) {
      await audit(o.db, o.ctx, { project: o.c.project_id, entity: 'knowledge', id: k.id, action: 'SET_STATE', new: { state: 'RETIRED', reason: `The comment was reopened: ${why}` } });
    }
    // The old due date was for the old work: escalating by it at once would be wrong. Whoever assigns it sets a new one.
    await o.db.query('update comments set duplicate_of = null, due_date = null where id = $1', [o.c.id]);
    if (o.c.due_date) await audit(o.db, o.ctx, { project: o.c.project_id, entity: 'comment', id: o.c.id, action: 'ASSIGN', old: { due_date: o.c.due_date }, new: { due_date: null, reason: 'The comment was reopened' } });
    await tellAll(o, 'reopened');
  },

  /** Table 2: the project manager manages escalations. Overdue work is escalated by itself (db escalate_overdue). */
  ESCALATE: async (o) => {
    allow(o, 'escalation.raise', 'escalate comments');
    const why = reason(o);
    if (await one(o.db, 'select 1 from escalations where comment_id = $1 and raised_by is not null and handled_by is null', [o.c.id])) throw new AppError(409, 'This comment is already escalated. The project manager has not answered yet.');
    if (!(await one(o.db, `select 1 from project_members m join users u on u.id = m.user_id where m.project_id = $1 and u.active and u.role = 'PROJECT_MANAGER'`, [o.c.project_id]))) {
      throw new AppError(409, 'This project has no project manager. Ask an administrator to add one.');
    }
    const e = (await one(o.db, 'insert into escalations (comment_id, reason, raised_by) values ($1,$2,$3) returning id', [o.c.id, why, o.ctx.user.id]))!;
    await log(o, 'escalation', e.id, 'RAISE', { reason: why });
    await tell(o, { roles: ['PROJECT_MANAGER'] }, `escalated to you. ${why}`);
  },
  HANDLE_ESCALATION: async (o) => {
    allow(o, 'escalation.handle', 'handle escalations');
    const e = await child(o, 'escalations', 'id, raised_by, handled_by', 'escalationId', 'escalation');
    if (e.handled_by) throw new AppError(409, 'This escalation is already handled.');
    const note = str(o.i, 'note', { min: 5, max: 1000, label: 'What was decided' });
    await o.db.query('update escalations set handled_by = $2, handled_at = now(), note = $3 where id = $1', [e.id, o.ctx.user.id, note]);
    await log(o, 'escalation', e.id, 'HANDLE', { note });
    await tell(o, { users: [e.raised_by, o.c.responsible_id] }, `the escalation was handled. ${note}`);
  },

  MARK_REJECTED: async (o) => { await transition(o, 'MARK_REJECTED', reason(o)); await tellAll(o, 'the comment was rejected'); },
  MARK_WITHDRAWN: async (o) => { await transition(o, 'MARK_WITHDRAWN', reason(o)); await tellAll(o, 'the comment was withdrawn'); },
  MARK_SUPERSEDED: async (o) => {
    allow(o, rule('MARK_SUPERSEDED').permission, 'mark comments as superseded'); // before saying anything about the revision
    if ((await one(o.db, 'select status from revisions where id = $1', [o.c.revision_id]))!.status === 'CURRENT') throw new AppError(409, 'This comment is on the current revision, so nothing supersedes it. Mark it withdrawn or a duplicate instead.');
    await transition(o, 'MARK_SUPERSEDED', reason(o));
    await tellAll(o, 'the comment was marked as superseded');
  },
  MARK_DUPLICATE: async (o) => {
    const why = reason(o);
    const n = Number(String(o.i.duplicateOf ?? '').replace(/\D/g, ''));
    const target = Number.isSafeInteger(n) && n > 0 && n < 2147483648 && n !== o.c.id
      ? await one(o.db, 'select id, status, duplicate_of, disposed_at from comments where id = $1 and project_id = $2', [n, o.c.project_id]) : undefined;
    if (!target) throw new AppError(400, 'Enter the reference of another comment in this project, for example CMT-00012.');
    if (target.status === 'DUPLICATE') throw new AppError(400, `${refOf(target.id)} is itself a duplicate${target.duplicate_of ? ` of ${refOf(target.duplicate_of)}` : ''}. Enter the original comment instead.`);
    if (target.disposed_at || target.status === 'WITHDRAWN' || target.status === 'SUPERSEDED') {
      throw new AppError(400, `${refOf(target.id)} ${target.disposed_at ? 'was removed under the retention policy' : `is ${label(target.status).toLowerCase()}`}, so it cannot be the original.`);
    }
    const mine = await one(o.db, `select id from comments where duplicate_of = $1 and status = 'DUPLICATE' limit 1`, [o.c.id]);
    if (mine) throw new AppError(409, `${refOf(mine.id)} is a duplicate of this comment, so this one cannot become a duplicate itself. Reopen ${refOf(mine.id)} and mark it a duplicate of ${refOf(target.id)} first.`);
    await transition(o, 'MARK_DUPLICATE', `${why} (duplicate of ${refOf(target.id)})`);
    await o.db.query('update comments set duplicate_of = $2 where id = $1', [o.c.id, target.id]);
    await tellAll(o, 'the comment was marked as a duplicate');
  },

  /** Section 8.4: a linked copy on the new revision; the old record is kept as it was. */
  CARRY_FORWARD: async (o) => {
    allow(o, 'comment.dispose', 'carry comments forward');
    const current = await one(o.db, `select id, rev from revisions where document_id = $1 and status = 'CURRENT' and id <> $2`, [o.c.document_id, o.c.revision_id]);
    if (!current) throw new AppError(409, 'This comment is already on the current revision.');
    const c = o.c;
    const newId = await insertComment(o.db, o.ctx, {
      revisionId: current.id, text: c.raw_text, discipline: c.discipline, externalId: c.external_id, packageSystem: c.package_system, commentType: c.comment_type,
      location: c.location, priority: c.priority, severity: c.severity, dueDate: c.due_date, source: 'CARRIED_FORWARD', carriedFrom: c.id, proposedResolution: c.proposed_resolution,
    }, null);
    // What was decided about the work comes along: its owner while they can still do it, its category, its evidence rule and its open actions.
    const owner = c.responsible_id && (await one(o.db, `select 1 from project_members m join users u on u.id = m.user_id where m.project_id = $1 and u.id = $2 and u.active
      and u.role in ('ENGINEER','REVIEWER') and sees_document(u.id, $3)`, [c.project_id, c.responsible_id, c.document_id])) ? c.responsible_id as number : null;
    await o.db.query('update comments set responsible_id = $2, category = $3, evidence_required = $4 where id = $1', [newId, owner, c.category, c.evidence_required]);
    const actions = await q(o.db, `insert into actions (comment_id, description, assignee_id, mandatory, due_date, created_by)
      select $2, description, assignee_id, mandatory, due_date, $3 from actions where comment_id = $1 and state = 'OPEN' order by id returning id`, [c.id, newId, o.ctx.user.id]);
    await audit(o.db, o.ctx, { project: c.project_id, entity: 'comment', id: newId, action: 'CARRY_FORWARD', new: { from: refOf(c.id), responsible_id: owner, category: c.category, evidence_required: c.evidence_required, actions: actions.map((a) => a.id) } });
    if (owner) await notify(o.db, o.ctx, { project: c.project_id, comment: newId, link: `/comments/${newId}` }, { users: [owner] }, `${refOf(newId)}: carried forward to revision ${current.rev} and still assigned to you`);
    await transition(o, 'MARK_SUPERSEDED', `Carried forward to revision ${current.rev} as ${refOf(newId)}`);
    await tellAll(o, `carried forward to revision ${current.rev} as ${refOf(newId)}`);
    return { redirect: `/comments/${newId}` };
  },

  FEEDBACK: async (o) => {
    allow(o, 'response.feedback', 'review responses');
    const r = await one(o.db, `select id from responses where comment_id = $1 and state = 'APPROVED'`, [o.c.id]);
    if (!r) throw new AppError(409, 'There is no approved response to review yet.');
    const verdict = oneOf(o.i, 'verdict', ['ACCEPTED', 'NOT_ACCEPTED'] as const, 'Verdict'), remarks = optStr(o.i, 'remarks', 1000, 'Remarks') ?? '';
    await o.db.query('insert into response_feedback (response_id, verdict, remarks, user_id) values ($1,$2,$3,$4)', [r.id, verdict, remarks, o.ctx.user.id]);
    await log(o, 'response', r.id, 'FEEDBACK', { verdict, remarks });
    await tell(o, { users: [o.c.responsible_id], roles: ['REVIEWER'] }, `the customer ${verdict === 'ACCEPTED' ? 'accepts' : 'does not accept'} the response`);
  },
};

/** All an ended comment accepts. Customer feedback on the approved response may come after closure. */
const AFTER_END = ['REOPEN', 'REQUEST_REOPEN', 'DECLINE_REOPEN', 'FEEDBACK'];

export async function act(ctx: Ctx, commentId: number, action: string, i: Input) {
  const h = Object.hasOwn(HANDLERS, action) ? HANDLERS[action] : undefined;
  if (!h) throw new AppError(400, 'Unknown action.');
  return tx(ctx.user, async (db) => {
    const { c, m } = await loadComment(db, ctx.user, commentId, true);
    if (c.disposed_at) throw new AppError(409, 'This comment was removed under the retention policy.');
    if (ENDED.includes(c.status) && !AFTER_END.includes(action)) throw new AppError(409, 'This comment has ended. Reopen it first.');
    return (await h({ db, ctx, c, m, i })) ?? { ok: true };
  });
}

/** Gives several comments the same owner. Each one is checked and recorded like a single assignment. */
export async function assignMany(ctx: Ctx, i: Input) {
  const ids = [...new Set(String(i.ids ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) throw new AppError(400, 'Select at least one comment.');
  if (ids.length > 100) throw new AppError(400, 'Select at most 100 comments at a time.');
  const refused: string[] = [];
  for (const n of ids) {
    try { await act(ctx, n, 'ASSIGN', i); } catch (e) {
      if (!(e instanceof AppError)) throw e;
      refused.push(`${refOf(n)}: ${e.message}`);
    }
  }
  if (refused.length) throw new AppError(409, `${ids.length - refused.length} assigned. Not assigned: ${refused.slice(0, 3).join(' ')}${refused.length > 3 ? ` and ${refused.length - 3} more.` : ''}`);
  return { assigned: ids.length };
}

// ---------- Evidence (14.1, 14.2) ----------

/** `waiting` holds the bytes when the file store could not take them yet: they wait in the database and a job stores them (Table 10). */
export async function addEvidence(ctx: Ctx, commentId: number, i: Input, file: { name: string; key: string; size: number; sha256: string; waiting?: Buffer }) {
  return tx(ctx.user, async (db) => {
    const { c, m } = await loadComment(db, ctx.user, commentId, true);
    const o: Op = { db, ctx, c, m, i };
    checkEvidenceAllowed(o);
    const type = str(i, 'evidenceType', { max: 100, label: 'Evidence type' });
    const replaces = optId(i, 'series', 'evidence item');
    if (replaces !== null && !(await one(db, 'select 1 from evidence where comment_id = $1 and series = $2', [c.id, replaces]))) throw notFound();
    const series = replaces ?? (await one(db, 'select coalesce(max(series), 0) + 1 as n from evidence where comment_id = $1', [c.id]))!.n;
    const version = (await one(db, 'select coalesce(max(version), 0) + 1 as n from evidence where comment_id = $1 and series = $2', [c.id, series]))!.n;
    await db.query('update evidence set superseded = true where comment_id = $1 and series = $2', [c.id, series]);
    const e = (await one(db, `insert into evidence (comment_id, series, version, revision_id, evidence_type, file_name, storage_key, size, sha256, uploaded_by, upload_state)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`, [c.id, series, version, c.revision_id, type, file.name, file.key, file.size, file.sha256, ctx.user.id, file.waiting ? 'PENDING' : 'STORED']))!;
    if (file.waiting) {
      await db.query('insert into pending_uploads (storage_key, bytes) values ($1, $2)', [file.key, file.waiting]);
      await enqueue(db, ctx, 'STORE_FILE', e.id);
    }
    await log(o, 'evidence', e.id, 'UPLOAD', { series, version, file_name: file.name, sha256: file.sha256, ...(file.waiting ? { upload: 'pending' } : {}) });
    return { ok: true };
  });
}

function checkEvidenceAllowed(o: Pick<Op, 'ctx' | 'm' | 'c'>) {
  allow(o as Op, 'evidence.write', 'upload evidence', WORKING);
}

/** Called before the file is written to disk, so a refused upload leaves nothing behind. */
export async function assertCanUpload(user: User, commentId: number) {
  const { c, m } = await loadComment(as(user), user, commentId);
  checkEvidenceAllowed({ ctx: { user, ip: '' }, m, c });
}

export async function getEvidence(user: User, evidenceId: number) {
  const e = await one(as(user), 'select * from evidence where id = $1', [evidenceId]);
  if (!e) throw notFound();
  const { c, m } = await loadComment(as(user), user, e.comment_id);
  need(user, 'internal.read', m, 'open evidence');
  if (e.disposed_at) throw new AppError(410, 'This file was removed under the retention policy. Its record stays.');
  return { ...e, project_id: c.project_id } as Row;
}

// ---------- Read ----------

export type Filters = { q?: string; project?: string; status?: string; discipline?: string; assignee?: string; overdue?: string; meaning?: string; sort?: string };

/** Measured: for short queries, relevant comments score about 0.25 and unrelated ones about 0. Depends on the embedding model. */
const SEARCH_FLOOR = 0.22;

const OVERDUE = `(c.due_date < current_date and c.status <> all(${ENDED_SQL}))`;

export async function listComments(user: User, f: Filters, limit = 200, onlyMine = false, before?: number) {
  const meaning = f.q?.trim() && f.meaning ? await embedOne(f.q.trim().slice(0, 300)) : null;
  const params: unknown[] = [user.id];
  const p = (v: unknown) => `$${params.push(v)}`;
  const where = [inMyProjects('c.project_id', 1)];
  if (onlyMine) where.push('c.responsible_id = $1');
  if (before) where.push(`c.id < ${p(before)}::int`); // the next part of a long list
  if (Number(f.project) > 0) where.push(`c.project_id = ${p(Number(f.project))}::int`);
  if (f.status === 'ACTIVE') where.push(`c.status <> all(${ENDED_SQL})`);
  else if (f.status) where.push(`c.status = ${p(f.status)}`);
  if (f.discipline) where.push(`c.discipline = ${p(f.discipline)}`);
  if (f.assignee === 'me') where.push('c.responsible_id = $1');
  if (f.assignee === 'none') where.push(OWNERLESS);
  if (f.overdue) where.push(OVERDUE);
  const hasSort = f.sort === 'overdue' || f.sort === 'due';
  let order = f.sort === 'overdue' ? `${OVERDUE} desc nulls last, c.due_date asc nulls last, c.id desc` : f.sort === 'due' ? `(c.status = any(${ENDED_SQL})) asc, c.due_date asc nulls last, c.id desc` : 'c.id desc', sim = 'null::float8';
  const text = (f.q ?? '').trim().slice(0, 300);
  const refNumber = text.match(/^cmt-0*(\d{1,9})$/i)?.[1];
  if (refNumber) where.push(`c.id = ${p(Number(refNumber))}::int`);
  else if (text && meaning) {
    sim = `1 - (c.embedding <=> ${p(vec(meaning))}::vector)`;
    const words = `to_tsvector('english', c.normalized_text) @@ websearch_to_tsquery('english', ${p(text)})`; // exact terms are never lost
    where.push(`(c.embedding_model = ${p(EMBEDDING_MODEL)} and ${sim} >= ${SEARCH_FLOOR} or ${words})`);
    const relevance = `${sim} + case when ${words} then 0.2 else 0 end desc nulls last`;
    order = hasSort ? `${order.replace(/, c\.id desc$/, '')}, ${relevance}, c.id desc` : relevance;
    limit = Math.min(limit, 50);
  } else if (text) {
    const t = p(text), like = p(`%${text.replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(to_tsvector('english', c.normalized_text) @@ websearch_to_tsquery('english', ${t}) or c.external_id ilike ${like} or d.number ilike ${like})`);
  }
  return q(as(user), `select c.id, c.external_id, c.raw_text, c.discipline, c.category, c.priority, c.severity, c.status, c.due_date, c.source, c.location, c.created_at, c.package_system, c.comment_type, d.security_class,
      ${OVERDUE} as overdue, ${sim} as similarity, d.number as doc_number, r.rev, r.status as rev_status, p.code as project_code, c.project_id, u.name as responsible
    from comments c join documents d on d.id = c.document_id join revisions r on r.id = c.revision_id join projects p on p.id = c.project_id
    left join users u on u.id = c.responsible_id where ${where.join(' and ')} order by ${order} limit ${limit}`, params);
}

export async function commentDetail(user: User, commentId: number) {
  const { c, m } = await loadComment(as(user), user, commentId);
  const internal = can(user.role, 'internal.read', m);
  const get = (sql: string) => q(as(user), sql, [c.id]);
  const none = Promise.resolve([] as Row[]);
  const [head, facts, responses, feedback, clarifications, decisions, actions, evidence, approvals, closures, history, ai, reopenRequests, crs, members, links, escalations] = await Promise.all([
    one(as(user), `select p.code as project_code, p.name as project_name, p.status as project_status, cu.name as customer, d.number as doc_number, d.title as doc_title, d.edms_url, d.security_class, d.limited,
      r.rev, r.status as rev_status, u.name as responsible, cb.name as creator,
      (c.due_date < current_date) as past_due from comments c join projects p on p.id = c.project_id join customers cu on cu.id = c.customer_id
      join documents d on d.id = c.document_id join revisions r on r.id = c.revision_id left join users u on u.id = c.responsible_id
      join users cb on cb.id = c.created_by where c.id = $1`, [c.id]),
    loadFacts(as(user), c),
    get(`select r.*, u.name as author from responses r join users u on u.id = r.created_by where r.comment_id = $1 ${internal ? '' : `and r.state = 'APPROVED'`} order by r.version desc`),
    get(`select f.*, u.name as author, r.version from response_feedback f join responses r on r.id = f.response_id join users u on u.id = f.user_id where r.comment_id = $1 order by f.id desc`),
    get(`select cl.*, a.name as asker, b.name as answerer from clarifications cl join users a on a.id = cl.asked_by left join users b on b.id = cl.answered_by where cl.comment_id = $1 order by cl.id`),
    internal ? get(`select d.*, u.name as author, a.name as approver from decisions d join users u on u.id = d.created_by left join users a on a.id = d.approved_by where d.comment_id = $1 order by d.id`) : none,
    internal ? get(`select a.*, u.name as assignee, d.name as doer from actions a join users u on u.id = a.assignee_id left join users d on d.id = a.done_by where a.comment_id = $1 order by a.id`) : none,
    internal ? get(`select e.*, u.name as uploader, rv.name as rejecter, r.rev from evidence e join users u on u.id = e.uploaded_by left join users rv on rv.id = e.reviewed_by join revisions r on r.id = e.revision_id where e.comment_id = $1 order by e.series, e.version desc`) : none,
    internal ? get(`select a.*, u.name as author from approvals a join users u on u.id = a.user_id where a.comment_id = $1 order by a.id desc`) : none,
    get(`select cl.reason, cl.governing_ref, cl.at, u.name as author from closures cl join users u on u.id = cl.user_id where cl.comment_id = $1 order by cl.id desc`),
    internal ? get(`select h.*, u.name as author from status_history h join users u on u.id = h.user_id where h.comment_id = $1 order by h.id`) : none,
    internal ? get(`select a.*, u.name as requester, d.name as decider from ai_records a join users u on u.id = a.requested_by left join users d on d.id = a.decided_by where a.comment_id = $1 order by a.id desc`) : none,
    internal ? get(`select r.*, u.name as author, d.name as decliner from reopen_requests r join users u on u.id = r.user_id left join users d on d.id = r.declined_by where r.comment_id = $1 order by r.id desc`) : none,
    internal ? get(`select crs.id, crs.version, crs.status from crs_items i join crs on crs.id = i.crs_id where i.comment_id = $1 order by crs.version desc`) : none,
    internal ? q(as(user), `select u.id, u.name, u.role from project_members pm join users u on u.id = pm.user_id where pm.project_id = $1 and u.active and u.role in ('ENGINEER','REVIEWER','PROJECT_MANAGER') and sees_document(u.id, $2) order by u.name`, [c.project_id, c.document_id]) : none,
    internal ? get(`select id, 'carried forward as' as rel, false as linked from comments where carried_from = $1 union all select id, 'has duplicate', false from comments where duplicate_of = $1
      union all select case when comment_a = $1 then comment_b else comment_a end, 'related to', true from comment_links where $1 in (comment_a, comment_b)`) : none,
    internal ? get(`select e.*, coalesce(u.name, 'System') as raiser, h.name as handler, ${ESCALATION_OPEN} as open, a.description as action
      from escalations e join comments c on c.id = e.comment_id left join users u on u.id = e.raised_by left join users h on h.id = e.handled_by left join actions a on a.id = e.action_id where e.comment_id = $1 order by e.id`) : none,
  ]);
  return { c: { ...c, ...head! } as Comment, m, facts, internal, responses, feedback, clarifications, decisions, actions, evidence, approvals, closures, history, ai: await stillQuotable(user, c, ai), reopenRequests, crs, members, links, escalations };
}

const NO_LONGER = 'Access to this document is limited now, so its text is not shown here.';

/** A source whose document was limited after the suggestion was made stays on record, but its text shows only where it may still be quoted (12.3). */
async function stillQuotable(user: User, c: Comment, ai: Row[]): Promise<Row[]> {
  const ids = (key: string) => ai.flatMap((a) => (a.sources as Row[]).map((s) => s[key]).filter(Number.isInteger));
  const [chunks, cases] = [ids('chunk_id'), ids('knowledge_id')];
  if (!chunks.length && !cases.length) return ai;
  const ok = new Set((await q(as(user), `select 'D' || x.id as tag from reference_chunks x join revisions r on r.id = x.revision_id join documents d on d.id = r.document_id where x.id = any($1::int[]) and ${mayBeQuoted(2)}
    union all select 'K' || x.id from knowledge x join revisions r on r.id = x.revision_id join documents d on d.id = r.document_id where x.id = any($3::int[]) and ${mayBeQuoted(2)}`, [chunks, c.document_id, cases])).map((r) => r.tag));
  return ai.map((a) => ({ ...a, sources: (a.sources as Row[]).map((s) => !s.tag || ok.has(s.tag) ? s : s.chunk_id ? { ...s, body: NO_LONGER } : { ...s, problem: NO_LONGER, resolution: '', governing_ref: '' }) }));
}
