// Role x Project x Action (spec 4.3). Being a member of the project is checked separately, before this.
export const ROLES = ['ENGINEER', 'REVIEWER', 'PROJECT_MANAGER', 'CUSTOMER', 'AUDITOR', 'ADMIN', 'PLATFORM_ADMIN'] as const;
export type Role = (typeof ROLES)[number];
export type Member = { can_approve: boolean; can_close: boolean; closed?: boolean };

const E = 'ENGINEER', R = 'REVIEWER', PM = 'PROJECT_MANAGER', C = 'CUSTOMER', AU = 'AUDITOR', AD = 'ADMIN', PA = 'PLATFORM_ADMIN';

/** What administrators may do with engineering records is configured (4.3, "Per config."). Approving, closing and reopening never are. */
export const ADMIN_BUNDLES = {
  read: ['project.read', 'internal.read', 'export.full'],
  create: ['comment.create', 'document.create'],
  edit: ['comment.assign', 'project.manage'],
} as const;
export type AdminPermissions = Record<keyof typeof ADMIN_BUNDLES, boolean>;
const g = globalThis as typeof globalThis & { ecpAdmin?: AdminPermissions };
g.ecpAdmin ??= { read: true, create: false, edit: false };
/** Loaded from the settings table with every request (lib/auth.ts). Creating and editing need reading. */
export const setAdminPermissions = (p: AdminPermissions) => { g.ecpAdmin = { read: p.read, create: p.read && p.create, edit: p.read && p.edit }; };
const adminMay = (p: Permission) => (Object.keys(ADMIN_BUNDLES) as (keyof typeof ADMIN_BUNDLES)[]).some((k) => g.ecpAdmin![k] && (ADMIN_BUNDLES[k] as readonly string[]).includes(p));

const RULES = {
  // Project-independent
  'project.create': [PM],
  'project.manage': [PM], // edit, close, reopen
  'admin.access': [AD],
  'system.view': [AD, PA],
  'retention.manage': [AD], // rules and legal holds (21.2, 21.3)
  'retention.approve': [AD, PA], // a second person approves each removal
  'admin.permissions': [PA], // not the administrators themselves
  // Inside a project the user belongs to
  'project.read': [E, R, PM, C, AU], // and administrators, as configured
  'document.create': [E, R, PM],
  'document.limit': [PM], // who may see one document, and its security class
  'reference.manage': [R, PM], // approval status and AI reference copies
  'comment.create': [E, R, PM, C],
  'comment.import': [PM],
  'comment.assign': [PM, R],
  'comment.review': [E, R],
  'comment.classify': [E, R],
  'response.write': [E, R],
  'response.feedback': [C],
  'clarification.ask': [E, R],
  'clarification.answer': [C, E],
  'clarification.resolve': [E, R],
  'decision.create': [E, R],
  'decision.approve': [R],
  'action.create': [E, R, PM],
  'action.complete': [E, R, PM],
  'evidence.write': [E, R],
  'internal.read': [E, R, PM, AU], // everything a customer must not see
  'comment.approve': [R, PM], // PM also needs can_approve
  'comment.close': [R, PM], // both need can_close
  'comment.reopen': [R, PM],
  'comment.requestReopen': [E],
  'escalation.raise': [E, R],
  'escalation.handle': [PM], // Table 2
  'comment.reject': [R],
  'comment.dispose': [R, PM], // duplicate, withdrawn, superseded, carry forward
  'crs.generate': [R, PM],
  'crs.approve': [R, PM], // PM also needs can_approve
  'knowledge.review': [R],
  'ai.use': [E, R],
  'audit.read': [AU, PM, AD], // without project access, administrators see only user and settings entries
  'export.full': [R, PM, AU],
  'export.limited': [E], // own assigned comments only
} satisfies Record<string, Role[]>;

export type Permission = keyof typeof RULES;

/** What still works in a closed project. Old cases stay reviewable because they feed the knowledge base. */
const WHEN_CLOSED: Permission[] = ['project.read', 'project.manage', 'internal.read', 'audit.read', 'export.full', 'export.limited', 'knowledge.review'];

export function can(role: Role, permission: Permission, member?: Member): boolean {
  if (!(RULES[permission] as Role[]).includes(role) && !(role === AD && adminMay(permission))) return false;
  if (member?.closed && !WHEN_CLOSED.includes(permission)) return false;
  if (permission === 'comment.close') return !!member?.can_close;
  if ((permission === 'comment.approve' || permission === 'crs.approve') && role === PM) return !!member?.can_approve;
  return true;
}
