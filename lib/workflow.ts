// The controlled state machine (spec chapter 9, Appendix B). Pure: no database, no framework.
import type { Permission } from './permissions.ts';

export const PRIMARY = ['NEW', 'IN_REVIEW', 'CLASSIFIED', 'RESPONSE_DRAFTED', 'CLARIFICATION_PENDING', 'DECISION_PENDING',
  'ACTION_PENDING', 'EVIDENCE_PENDING', 'APPROVAL_PENDING', 'CRS_PENDING', 'CLOSED'] as const;
export const EXCEPTIONAL = ['REJECTED', 'DUPLICATE', 'WITHDRAWN', 'SUPERSEDED', 'REOPENED'] as const;
export type Status = (typeof PRIMARY)[number] | (typeof EXCEPTIONAL)[number];

export const ENDED: Status[] = ['CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN', 'SUPERSEDED'];
export const isActive = (s: Status) => !ENDED.includes(s);
/** For SQL: `c.status <> all(${ENDED_SQL})`. */
export const ENDED_SQL = `array[${ENDED.map((s) => `'${s}'`).join(',')}]`;
export const ACTIVE = [...PRIMARY, ...EXCEPTIONAL].filter(isActive) as Status[];

/** 'RESPONSE_DRAFTED' -> 'Response drafted' */
export const label = (s: string) =>
  (s.charAt(0) + s.slice(1).toLowerCase().replaceAll('_', ' ')).replace(/^Crs\b/, 'CRS');

export type Facts = {
  hasDraft: boolean;
  draftAuthorId: number | null;
  approvedResponseId: number | null;
  openClarifications: number;
  pendingDecisions: number;
  approvedDecisions: number;
  actions: number;
  openMandatoryActions: number;
  currentEvidence: number;
  approvedEvidence: number;
  evidenceRequired: boolean; // by this comment and by the project's closure rules
  referenceRequired: boolean;
  crsRequired: boolean;
  crsCovers: boolean; // an approved or published CRS contains the current approved response
};

type Rule = { from: Status[]; to: Status; permission: Permission; guard?: (f: Facts, userId: number) => string | null };

const noOpenClarifications = (f: Facts) => (f.openClarifications ? 'Resolve the open clarifications first.' : null);
const decisionsSettled = (f: Facts) =>
  noOpenClarifications(f) ?? (f.pendingDecisions ? 'A decision is still waiting for approval.' : null);
const actionsDone = (f: Facts) =>
  decisionsSettled(f) ?? (f.openMandatoryActions ? 'Complete the mandatory actions first.' : null);
const readyForApproval = (f: Facts) =>
  actionsDone(f) ??
  (f.hasDraft ? null : 'Write a response first.') ??
  (f.evidenceRequired && !f.currentEvidence ? 'Upload the required evidence first.' : null);

export const RULES = {
  START_REVIEW: { from: ['NEW', 'REOPENED'], to: 'IN_REVIEW', permission: 'comment.review' },
  CLASSIFY: { from: ['IN_REVIEW', 'CLASSIFIED'], to: 'CLASSIFIED', permission: 'comment.classify' },
  SAVE_RESPONSE: { from: ['CLASSIFIED', 'RESPONSE_DRAFTED'], to: 'RESPONSE_DRAFTED', permission: 'response.write' },
  ASK_CLARIFICATION: { from: ['RESPONSE_DRAFTED', 'CLARIFICATION_PENDING'], to: 'CLARIFICATION_PENDING', permission: 'clarification.ask' },
  TO_DECISION: { from: ['RESPONSE_DRAFTED', 'CLARIFICATION_PENDING'], to: 'DECISION_PENDING', permission: 'response.write', guard: noOpenClarifications },
  TO_ACTION: { from: ['RESPONSE_DRAFTED', 'CLARIFICATION_PENDING', 'DECISION_PENDING'], to: 'ACTION_PENDING', permission: 'response.write', guard: decisionsSettled },
  TO_EVIDENCE: { from: ['RESPONSE_DRAFTED', 'CLARIFICATION_PENDING', 'DECISION_PENDING', 'ACTION_PENDING'], to: 'EVIDENCE_PENDING', permission: 'response.write', guard: actionsDone },
  SUBMIT_APPROVAL: { from: ['EVIDENCE_PENDING'], to: 'APPROVAL_PENDING', permission: 'response.write', guard: readyForApproval },
  REVISE_RESPONSE: { from: ['CLARIFICATION_PENDING', 'DECISION_PENDING', 'ACTION_PENDING', 'EVIDENCE_PENDING'], to: 'RESPONSE_DRAFTED', permission: 'response.write' },
  APPROVE: {
    from: ['APPROVAL_PENDING'], to: 'CRS_PENDING', permission: 'comment.approve',
    guard: (f: Facts, userId: number) =>
      readyForApproval(f) ?? (f.draftAuthorId === userId ? 'You wrote this response, so someone else must approve it.' : null),
  },
  RETURN: { from: ['APPROVAL_PENDING', 'CRS_PENDING'], to: 'RESPONSE_DRAFTED', permission: 'comment.approve' },
  CLOSE: { from: ['CRS_PENDING'], to: 'CLOSED', permission: 'comment.close' }, // closureChecks() is the guard
  REOPEN: { from: ['CLOSED', 'REJECTED', 'DUPLICATE', 'WITHDRAWN'], to: 'REOPENED', permission: 'comment.reopen' },
  MARK_REJECTED: { from: ACTIVE, to: 'REJECTED', permission: 'comment.reject' },
  MARK_DUPLICATE: { from: ACTIVE, to: 'DUPLICATE', permission: 'comment.dispose' },
  MARK_WITHDRAWN: { from: ACTIVE, to: 'WITHDRAWN', permission: 'comment.dispose' },
  MARK_SUPERSEDED: { from: ACTIVE, to: 'SUPERSEDED', permission: 'comment.dispose' },
} satisfies Record<string, Rule>;

export type WorkflowAction = keyof typeof RULES;
export const rule = (a: WorkflowAction): Rule => RULES[a];

/** Why this action is refused, or null when it is allowed. The caller checks permission. */
export function refusal(action: WorkflowAction, status: Status, f: Facts, userId: number): string | null {
  const r = rule(action);
  if (!r.from.includes(status)) return `This is not possible while the comment is "${label(status)}".`;
  return emptyStage(action, status, f) ?? r.guard?.(f, userId) ?? null;
}

/** A stage that was entered must leave a record behind before moving on (Table 4). */
function emptyStage(action: WorkflowAction, status: Status, f: Facts): string | null {
  if (action !== 'TO_ACTION' && action !== 'TO_EVIDENCE') return null;
  if (status === 'DECISION_PENDING' && !f.approvedDecisions) return 'Record a decision and have it approved, or go back and skip this stage.';
  if (status === 'ACTION_PENDING' && !f.actions) return 'Record at least one action, or go back and skip this stage.';
  return null;
}

export const OPTIONAL: Status[] = ['CLARIFICATION_PENDING', 'DECISION_PENDING', 'ACTION_PENDING'];
const pos = (s: Status) => (PRIMARY as readonly string[]).indexOf(s);

/** Optional stages a forward move jumps over. They need a recorded reason. */
export function skippedStages(from: Status, to: Status): Status[] {
  return pos(from) < 0 || pos(to) < 0 ? [] : OPTIONAL.filter((s) => pos(s) > pos(from) && pos(s) < pos(to));
}

export type Drawn = 'live' | 'now' | 'ahead' | 'skipped';

/** How the lifecycle line draws each primary stage. Only the current run counts: from the last reopen,
 *  and for the optional stages, from the last return to drafting. Without history nothing is called skipped. */
export function stagesDrawn(status: Status, history: string[]): Drawn[] {
  const run = history.slice(history.lastIndexOf('REOPENED') + 1);
  const sinceDraft = run.slice(run.lastIndexOf('RESPONSE_DRAFTED') + 1);
  const at = status === 'REOPENED' ? -1 : pos(status) >= 0 ? pos(status) : Math.max(0, ...run.map((s) => pos(s as Status)));
  return PRIMARY.map((s, i) => (i === at ? 'now' : i > at ? 'ahead' : history.length && OPTIONAL.includes(s) && !sinceDraft.includes(s) ? 'skipped' : 'live'));
}

/** The conditions of 9.4 a customer or project may switch off. The other five always apply (docs/workflow-configuration.md). */
export const CLOSURE_RULES = { evidence: 'Evidence must be present and approved', reference: 'The governing document or specification must be recorded', crs: 'An approved or published CRS must contain the response' } as const;
export type ClosureRules = Record<keyof typeof CLOSURE_RULES, boolean>;

export type ClosureCheck = { label: string; ok: boolean };

/** The eight closure conditions of section 9.4. */
export function closureChecks(f: Facts, i: { authorized: boolean; reason: string; governingRef: string }): ClosureCheck[] {
  return [
    { label: 'You are authorized to close comments in this project', ok: i.authorized },
    { label: 'An approved response exists', ok: f.approvedResponseId !== null },
    { label: 'Mandatory evidence is present and approved', ok: !f.evidenceRequired || f.approvedEvidence > 0 },
    { label: 'Mandatory actions are complete', ok: f.openMandatoryActions === 0 },
    { label: 'Clarifications are resolved', ok: f.openClarifications === 0 },
    { label: 'The governing document or specification is recorded', ok: !f.referenceRequired || i.governingRef.trim().length > 0 },
    { label: 'A closure reason of at least 10 characters is given', ok: i.reason.trim().length >= 10 },
    { label: 'An approved or published CRS contains this response', ok: !f.crsRequired || f.crsCovers },
  ];
}
