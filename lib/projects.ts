// Projects, document and revision references, members, users, knowledge, dashboard figures.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { as, one, pool, q, tx } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { OWNERLESS, audit, inMyProjects, member, need } from './access.ts';
import type { Ctx, User } from './auth.ts';
import { DISCIPLINES, PRIORITIES } from './comments.ts';
import { weights } from './classifier.ts';
import { embeddingsReady } from './embeddings.ts';
import { llmHealth } from './llm.ts';
import { apiFigures, cpuPercent } from './metrics.ts';
import { edmsSetup } from './edms.ts';
import { availability, ingestionFigures, listAlerts, llmFigures, workerCounts } from './monitor.ts';
import { notify } from './notify.ts';
import { hashPassword } from './passwords.ts';
import { ADMIN_BUNDLES, ROLES, setAdminPermissions, type AdminPermissions } from './permissions.ts';
import { GENERAL_CRITERIA, badPhrase, type Criteria } from './text.ts';
import { bool, id, oneOf, optDate, optId, optStr, str, type Input } from './validate.ts';
import { CLOSURE_RULES, ENDED_SQL, type ClosureRules } from './workflow.ts';

export const SECURITY_CLASSES = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'] as const;

const unique = async <T>(what: string, fn: () => Promise<T>) => {
  try { return await fn(); } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new AppError(409, `${what} already exists.`);
    throw e;
  }
};

export const listProjects = (user: User) => q(as(user), `select p.*, cu.name as customer,
    (select count(*)::int from comments c where c.project_id = p.id) as comments,
    (select count(*)::int from comments c where c.project_id = p.id and c.status <> all(${ENDED_SQL})) as open
  from projects p join customers cu on cu.id = p.customer_id where ${inMyProjects('p.id', 1)} order by p.code`, [user.id]);

export const listProjectScopes = (user: User) => q<{ id: number; code: string; name: string }>(as(user),
  `select p.id, p.code, p.name from projects p where ${inMyProjects('p.id', 1)} order by p.code`, [user.id]);

export async function projectDetail(user: User, projectId: number) {
  const m = await member(as(user), user, projectId);
  const [project, documents, revisions, members, affected] = await Promise.all([
    one(as(user), 'select p.*, c.name as customer, c.closure_rules as customer_rules from projects p join customers c on c.id = p.customer_id where p.id = $1', [projectId]),
    q(as(user), `select d.*, (select coalesce(json_agg(a.user_id), '[]') from document_access a where a.document_id = d.id) as people from documents d where d.project_id = $1 order by d.number`, [projectId]),
    q(as(user), `select r.*, (select count(*)::int from comments c where c.revision_id = r.id) as comments,
        (select json_build_object('id', f.id, 'name', f.file_name, 'status', f.status, 'message', f.message, 'pages', f.pages) from reference_files f where f.revision_id = r.id and f.status <> 'REMOVED' order by f.id desc limit 1) as reference from revisions r
      join documents d on d.id = r.document_id where d.project_id = $1 order by r.document_id, r.id desc`, [projectId]),
    user.role === 'CUSTOMER' ? [] : q(as(user), `select u.id, u.name, u.role, m.can_approve, m.can_close from project_members m join users u on u.id = m.user_id where m.project_id = $1 and u.active order by u.role, u.name`, [projectId]),
    // 8.4: open comments still sitting on a revision that has been superseded
    user.role === 'CUSTOMER' ? [] : q(as(user), `select c.id, c.raw_text, c.status, d.number, r.rev from comments c join revisions r on r.id = c.revision_id join documents d on d.id = r.document_id
      where c.project_id = $1 and r.status = 'SUPERSEDED' and c.status <> all(${ENDED_SQL}) order by c.id`, [projectId]),
  ]);
  return { project: project!, criteria: (project!.criteria ?? GENERAL_CRITERIA) as Criteria, documents, revisions, members, affected, m };
}

export const customers = (user: User) => q(as(user), 'select id, name from customers order by name');

export async function createProject(ctx: Ctx, i: Input) {
  need(ctx.user, 'project.create', undefined, 'create projects');
  const code = str(i, 'code', { max: 40, label: 'Project code' }), name = str(i, 'name', { max: 200, label: 'Project name' });
  const customerId = id(i, 'customerId', 'customer');
  return unique('A project with this code', () => tx(ctx.user, async (db) => {
    if (!(await one(db, 'select 1 from customers where id = $1', [customerId]))) throw new AppError(400, 'Choose a customer.');
    const p = (await one(db, 'select create_project($1, $2, $3, $4) as id', [customerId, code, name, optStr(i, 'description', 1000) ?? '']))!;
    await audit(db, ctx, { project: p.id, entity: 'project', id: p.id, action: 'CREATE', new: { code, name } });
    return { redirect: `/projects/${p.id}` };
  }));
}

export async function changeProject(ctx: Ctx, projectId: number, i: Input) {
  const action = oneOf(i, 'action', ['EDIT', 'CLOSE', 'REOPEN'] as const, 'Action');
  return tx(ctx.user, async (db) => {
    // Waits for writes in progress (they hold a share lock), so nothing slips in while closing.
    const p = await one(db, 'select id, name, description, status from projects where id = $1 for update', [projectId]);
    if (!p) throw notFound();
    const m = await member(db, ctx.user, projectId);
    need(ctx.user, 'project.manage', m, 'change this project');
    if (action === 'EDIT') {
      // The code and customer never change: comments, documents and access hang on them.
      if (p.status === 'CLOSED') throw new AppError(409, 'This project is closed. Reopen it before editing.');
      const name = str(i, 'name', { max: 200, label: 'Project name' }), description = optStr(i, 'description', 1000, 'Description') ?? '';
      await db.query('update projects set name = $2, description = $3 where id = $1', [projectId, name, description]);
      await audit(db, ctx, { project: projectId, entity: 'project', id: projectId, action, old: { name: p.name, description: p.description }, new: { name, description } });
      return { ok: true };
    }
    const reason = str(i, 'reason', { min: 5, max: 1000, label: 'Reason' });
    const to = action === 'CLOSE' ? 'CLOSED' : 'ACTIVE';
    if (p.status === to) throw new AppError(409, `This project is already ${to === 'CLOSED' ? 'closed' : 'open'}.`);
    if (to === 'CLOSED') {
      const { n } = (await one(db, `select count(*)::int as n from comments where project_id = $1 and status <> all(${ENDED_SQL})`, [projectId]))!;
      if (n) throw new AppError(409, `${n} comment${n === 1 ? ' is' : 's are'} still open. Finish or withdraw ${n === 1 ? 'it' : 'them'} before closing the project.`);
      const { s: sheets } = (await one(db, `select count(*)::int as s from crs where project_id = $1 and status in ('DRAFT','REVIEW','APPROVED')`, [projectId]))!;
      if (sheets) throw new AppError(409, `${sheets} resolution sheet${sheets === 1 ? ' is' : 's are'} not published yet. Publish or withdraw ${sheets === 1 ? 'it' : 'them'} before closing the project.`);
    }
    await db.query('update projects set status = $2 where id = $1', [projectId, to]);
    await audit(db, ctx, { project: projectId, entity: 'project', id: projectId, action, old: { status: p.status }, new: { status: to, reason } });
    return { ok: true };
  });
}

export async function createDocument(ctx: Ctx, projectId: number, i: Input) {
  return unique('A document with this number', () => tx(ctx.user, async (db) => {
    const m = await member(db, ctx.user, projectId, true);
    need(ctx.user, 'document.create', m, 'add documents');
    const number = str(i, 'number', { max: 100, label: 'Document number' }), rev = str(i, 'rev', { max: 20, label: 'Revision' });
    const securityClass = i.securityClass ? oneOf(i, 'securityClass', SECURITY_CLASSES, 'Security class') : 'INTERNAL';
    const d = (await one(db, 'insert into documents (project_id, number, title, doc_type, discipline, edms_url, created_by, security_class) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
      [projectId, number, str(i, 'title', { max: 300, label: 'Title' }), str(i, 'docType', { max: 60, label: 'Document type' }),
        oneOf(i, 'discipline', DISCIPLINES, 'Discipline'), optStr(i, 'edmsUrl', 500, 'EDMS reference'), ctx.user.id, securityClass]))!;
    await db.query('insert into revisions (document_id, rev, effective_date, change_summary, created_by) values ($1,$2,$3,$4,$5)',
      [d.id, rev, optDate(i, 'effectiveDate', 'Effective date'), 'First registered revision', ctx.user.id]);
    await audit(db, ctx, { project: projectId, entity: 'document', id: d.id, action: 'CREATE', new: { number, rev, security_class: securityClass } });
    return { ok: true };
  }));
}

/** Security class, and who may see one document (8.2, 12.3). Project managers and auditors always see it. */
export async function setDocumentAccess(ctx: Ctx, documentId: number, i: Input) {
  const securityClass = oneOf(i, 'securityClass', SECURITY_CLASSES, 'Security class'), limited = bool(i, 'limited');
  return tx(ctx.user, async (db) => {
    const d = await one(db, 'select id, project_id, security_class, limited from documents where id = $1 for update', [documentId]);
    if (!d) throw notFound();
    need(ctx.user, 'document.limit', await member(db, ctx.user, d.project_id, true), 'change access to a document');
    const people = await q(db, `select u.id from project_members m join users u on u.id = m.user_id where m.project_id = $1 and u.role not in ('PROJECT_MANAGER', 'AUDITOR')`, [d.project_id]);
    const chosen = limited ? people.map((p) => p.id as number).filter((n) => bool(i, `user-${n}`)) : [];
    if (limited) {
      const busy = await q(db, `select distinct u.name from comments c left join actions a on a.comment_id = c.id and a.state = 'OPEN' join users u on u.id in (c.responsible_id, a.assignee_id)
        where c.document_id = $1 and c.status <> all(${ENDED_SQL}) and u.id <> all($2::int[]) and u.role not in ('PROJECT_MANAGER', 'AUDITOR') order by 1`, [documentId, chosen]);
      if (busy.length) throw new AppError(409, `${busy.map((b) => b.name).join(', ')} ${busy.length === 1 ? 'has' : 'have'} open work on this document. Reassign it first, or tick ${busy.length === 1 ? 'this person' : 'them'} too.`);
    }
    const before = (await q(db, 'select user_id from document_access where document_id = $1 order by 1', [documentId])).map((r) => r.user_id);
    await db.query('update documents set security_class = $2, limited = $3 where id = $1', [documentId, securityClass, limited]);
    await db.query('delete from document_access where document_id = $1', [documentId]);
    await db.query('insert into document_access (document_id, project_id, user_id, granted_by) select $1, $2, unnest($3::int[]), $4', [documentId, d.project_id, chosen, ctx.user.id]);
    // An export made before may hold its text: it can no longer be downloaded.
    if ((limited && !d.limited) || (securityClass === 'RESTRICTED' && d.security_class !== 'RESTRICTED')) await db.query('select expire_exports_of($1)', [d.project_id]);
    await audit(db, ctx, { project: d.project_id, entity: 'document', id: documentId, action: 'SET_ACCESS',
      old: { security_class: d.security_class, limited: d.limited, people: before }, new: { security_class: securityClass, limited, people: chosen } });
    return { ok: true };
  });
}

export async function createRevision(ctx: Ctx, documentId: number, i: Input) {
  return unique('This revision', () => tx(ctx.user, async (db) => {
    // Locked, so that two people adding a revision at once take turns: the second gets the real answer, not a false "already exists".
    const d = await one(db, 'select id, project_id, number from documents where id = $1 for update', [documentId]);
    if (!d) throw notFound();
    const m = await member(db, ctx.user, d.project_id, true);
    need(ctx.user, 'document.create', m, 'add revisions');
    const rev = str(i, 'rev', { max: 20, label: 'Revision' });
    // Comments on the old revision stay attached to it (8.4); the people working on them are told, as with the register (edms-interface rule 1).
    const open = (await one(db, `select count(*)::int as n from comments c join revisions r on r.id = c.revision_id
      where r.document_id = $1 and r.status = 'CURRENT' and c.status <> all(${ENDED_SQL})`, [documentId]))!.n;
    await db.query(`update revisions set status = 'SUPERSEDED' where document_id = $1 and status = 'CURRENT'`, [documentId]);
    const r = (await one(db, 'insert into revisions (document_id, rev, effective_date, change_summary, created_by) values ($1,$2,$3,$4,$5) returning id',
      [documentId, rev, optDate(i, 'effectiveDate', 'Effective date'), optStr(i, 'changeSummary', 1000) ?? '', ctx.user.id]))!;
    await audit(db, ctx, { project: d.project_id, entity: 'revision', id: r.id, action: 'CREATE', new: { document: d.number, rev } });
    if (open) await notify(db, ctx, { project: d.project_id, link: `/projects/${d.project_id}` }, { roles: ['REVIEWER', 'PROJECT_MANAGER', 'ENGINEER'] }, `${open} open comment${open === 1 ? ' is' : 's are'} on a revision that was just superseded`);
    return { ok: true };
  }));
}

/** Revisions the user can comment on, for the create form. */
export const commentableRevisions = (user: User) => q(as(user), `select r.id, r.rev, r.status, d.number, d.title, d.project_id, p.code from revisions r
  join documents d on d.id = r.document_id join projects p on p.id = d.project_id where ${inMyProjects('p.id', 1)} and p.status = 'ACTIVE'
  order by p.code, d.number, (r.status = 'CURRENT') desc, r.id desc`, [user.id]);

// ---------- Administration ----------

export async function adminData(user: User) {
  const [users, projects, members, customerRules] = await Promise.all([
    q(as(user), 'select u.id, u.email, u.name, u.role, u.active, u.sso_subject is not null as sso, c.name as customer from users u left join customers c on c.id = u.customer_id where u.disposed_at is null order by u.name'),
    q(as(user), 'select id, code, customer_id, closure_rules from projects order by code'),
    q(as(user), 'select m.project_id, m.user_id, m.can_approve, m.can_close, u.name, u.role, p.code from project_members m join users u on u.id = m.user_id join projects p on p.id = m.project_id order by p.code, u.name'),
    q(as(user), 'select id, name, closure_rules from customers order by name'),
  ]);
  return { users, projects, members, customerRules };
}

/** Which closure conditions apply, for a customer or for one project (9.4). The others can never be switched off. */
export async function addCustomer(ctx: Ctx, i: Input) {
  need(ctx.user, 'admin.access', undefined, 'add customers');
  const name = str(i, 'name', { max: 200, label: 'Name' });
  return unique('A customer with this name', () => tx(ctx.user, async (db) => {
    const c = (await one(db, 'select create_customer($1) as id', [name]))!;
    await audit(db, ctx, { project: null, entity: 'customer', id: c.id, action: 'CREATE', new: { name } });
    return { ok: true };
  }));
}

export async function setClosureRules(ctx: Ctx, i: Input) {
  need(ctx.user, 'admin.access', undefined, 'change the closure rules');
  const projectId = optId(i, 'projectId', 'project'), customerId = projectId === null ? id(i, 'customerId', 'customer') : null;
  const rules = projectId !== null && bool(i, 'inherit') ? null : Object.fromEntries(Object.keys(CLOSURE_RULES).map((k) => [k, bool(i, k)])) as ClosureRules;
  const why = str(i, 'reason', { min: 5, max: 1000, label: 'Reason' });
  return tx(ctx.user, async (db) => {
    const old = await one(db, projectId !== null ? 'select closure_rules from projects where id = $1' : 'select closure_rules from customers where id = $1', [projectId ?? customerId]);
    if (!old) throw notFound();
    await db.query('select set_closure_rules($1, $2, $3)', [customerId, projectId, rules && JSON.stringify(rules)]);
    await audit(db, ctx, { project: projectId, entity: projectId !== null ? 'project' : 'customer', id: projectId ?? customerId, action: 'SET_CLOSURE_RULES', old: old.closure_rules, new: { rules, reason: why } });
    return { ok: true };
  });
}

/** The project's own rules for the suggested severity and priority, or none to use the general ones (Table 7). */
export async function setCriteria(ctx: Ctx, projectId: number, i: Input) {
  const phrases = (key: 'critical' | 'major', name: string) => {
    const list = [...new Set((optStr(i, key, 8000, name) ?? '').split(/\r?\n/).map((p) => p.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean))];
    if (list.length > 100) throw new AppError(400, `${name} are limited to 100.`);
    for (const p of list) { const bad = badPhrase(p); if (bad) throw new AppError(400, `"${p.slice(0, 60)}" ${bad}.`); }
    return list;
  };
  const days = (key: 'urgent' | 'high' | 'medium') => {
    const n = Number(str(i, key, { label: `Days for ${key}` }));
    if (!Number.isInteger(n) || n < 0 || n > 365) throw new AppError(400, `Days for ${key} must be a whole number from 0 to 365.`);
    return n;
  };
  let rules: Criteria | null = null;
  if (!bool(i, 'general')) {
    rules = { critical: phrases('critical', 'Critical words'), major: phrases('major', 'Major words'), days: { urgent: days('urgent'), high: days('high'), medium: days('medium') },
      atLeast: { critical: oneOf(i, 'atLeastCritical', PRIORITIES, 'Priority of critical comments'), major: oneOf(i, 'atLeastMajor', PRIORITIES, 'Priority of major comments') } };
    if (rules.days.urgent > rules.days.high || rules.days.high > rules.days.medium) throw new AppError(400, 'The days must grow from urgent to high to medium.');
    if (!rules.critical.length && !rules.major.length) throw new AppError(400, 'Enter at least one word, or use the general rules.');
  }
  const why = str(i, 'reason', { min: 5, max: 1000, label: 'Reason' });
  return tx(ctx.user, async (db) => {
    const p = await one(db, 'select criteria from projects where id = $1 for update', [projectId]);
    if (!p) throw notFound();
    const m = await member(db, ctx.user, projectId);
    need(ctx.user, 'project.manage', m, 'change the rules of this project');
    if (m.closed) throw new AppError(409, 'This project is closed. Reopen it before changing its rules.');
    await db.query('update projects set criteria = $2 where id = $1', [projectId, rules && JSON.stringify(rules)]);
    await audit(db, ctx, { project: projectId, entity: 'project', id: projectId, action: 'SET_CRITERIA', old: p.criteria, new: { rules, reason: why } });
    return { ok: true };
  });
}

export const adminPermissions = async (user: User) => (await one<{ value: AdminPermissions }>(as(user), `select value from settings where key = 'admin_permissions'`))!.value;

/** What administrators may do with engineering records (4.3). Approving, closing and reopening are not on the list. */
export async function saveAdminPermissions(ctx: Ctx, i: Input) {
  need(ctx.user, 'admin.permissions', undefined, 'change what administrators may do');
  const value = Object.fromEntries(Object.keys(ADMIN_BUNDLES).map((k) => [k, bool(i, k)])) as AdminPermissions;
  if (!value.read && (value.create || value.edit)) throw new AppError(400, 'Creating and editing need reading.');
  return tx(ctx.user, async (db) => {
    const old = (await one(db, `select value from settings where key = 'admin_permissions' for update`))!;
    await db.query(`update settings set value = $1, updated_by = $2, updated_at = now() where key = 'admin_permissions'`, [JSON.stringify(value), ctx.user.id]);
    await audit(db, ctx, { project: null, entity: 'settings', id: null, action: 'SET_ADMIN_PERMISSIONS', old: old.value, new: value });
    setAdminPermissions(value);
    return { ok: true };
  });
}

export async function saveUser(ctx: Ctx, i: Input) {
  need(ctx.user, 'admin.access', undefined, 'manage users');
  const userId = optId(i, 'id', 'user');
  if (userId === ctx.user.id) throw new AppError(409, 'You cannot change your own account. Ask another administrator.');
  const target = userId === null ? null : await one(as(ctx.user), 'select role, disposed_at from users where id = $1', [userId]);
  if (target?.disposed_at) throw new AppError(409, 'This account was removed under the retention policy.');
  // Platform administrators approve what administrators do (4.3, 21.3), so no administrator may make one or know their password.
  if ((target?.role ?? i.role) === 'PLATFORM_ADMIN' && (userId === null || i.password !== undefined || bool(i, 'unlinkSso'))) {
    throw new AppError(403, 'Platform administrators are created, and their passwords set, on the server with "npm run platform-admin", not by an administrator.');
  }
  if (userId !== null && i.password !== undefined) {
    // A forgotten password: the administrator sets a new one and every session of that person ends.
    const hash = await hashPassword(str(i, 'password', { min: 12, max: 200, label: 'New password' }));
    return tx(ctx.user, async (db) => {
      if (!(await one(db, 'update users set password_hash = $2 where id = $1 returning id', [userId, hash]))) throw notFound();
      await db.query('delete from sessions where user_id = $1', [userId]);
      await audit(db, ctx, { project: null, entity: 'user', id: userId, action: 'RESET_PASSWORD' });
      return { ok: true };
    });
  }
  if (userId !== null && bool(i, 'unlinkSso')) {
    // A replaced or wrongly linked identity: the next single sign-on links the account again.
    return tx(ctx.user, async (db) => {
      const u = await one(db, 'select sso_subject from users where id = $1', [userId]);
      if (!u) throw notFound();
      if (!u.sso_subject) throw new AppError(409, 'This account is not linked to single sign-on.');
      await db.query('select unlink_sso($1)', [userId]);
      await db.query('delete from sessions where user_id = $1', [userId]);
      await audit(db, ctx, { project: null, entity: 'user', id: userId, action: 'UNLINK_SSO', old: { sso_subject: u.sso_subject } });
      return { ok: true };
    });
  }
  if (userId !== null) {
    const active = bool(i, 'active');
    return tx(ctx.user, async (db) => {
      if (!target) throw notFound();
      if (!active && (target.role === 'ADMIN' || target.role === 'PLATFORM_ADMIN')) {
        // Locking all of them makes two administrators disabling each other at once wait for one another.
        const left = await q(db, 'select id from users where role = $1 and active order by id for update', [target.role]);
        if (!left.some((x) => x.id !== userId)) throw new AppError(409, `This is the last active ${target.role === 'ADMIN' ? 'administrator' : 'platform administrator'}. Create or enable another first.`);
      }
      await db.query('update users set active = $2 where id = $1', [userId, active]);
      if (!active) {
        await db.query('delete from sessions where user_id = $1', [userId]);
        // Enabling the account again gives back no project: an administrator adds it again (12.1). Its open work shows as without an owner.
        for (const x of await q(db, 'delete from project_members where user_id = $1 returning project_id', [userId])) {
          await audit(db, ctx, { project: x.project_id, entity: 'member', id: userId, action: 'REMOVE', new: { reason: 'The account was disabled' } });
        }
      }
      await audit(db, ctx, { project: null, entity: 'user', id: userId, action: active ? 'ENABLE' : 'DISABLE' });
      return { ok: true };
    });
  }
  const role = oneOf(i, 'role', ROLES, 'Role');
  const customerId = role === 'CUSTOMER' ? id(i, 'customerId', 'customer for this login') : null;
  const email = str(i, 'email', { max: 200, label: 'Email' }).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError(400, 'Enter a valid email address.');
  const name = str(i, 'name', { max: 200, label: 'Name' });
  const hash = await hashPassword(str(i, 'password', { min: 12, max: 200, label: 'Password' }));
  return unique('A user with this email', () => tx(ctx.user, async (db) => {
    const u = (await one(db, 'insert into users (email, name, role, customer_id, password_hash) values ($1,$2,$3,$4,$5) returning id', [email, name, role, customerId, hash]))!;
    await audit(db, ctx, { project: null, entity: 'user', id: u.id, action: 'CREATE', new: { email, name, role } });
    return { ok: true };
  }));
}

export async function saveMember(ctx: Ctx, i: Input) {
  need(ctx.user, 'admin.access', undefined, 'manage project members');
  const projectId = id(i, 'projectId', 'project'), userId = id(i, 'userId', 'user');
  if (userId === ctx.user.id) throw new AppError(409, 'You cannot change your own access. Ask another administrator.');
  return tx(ctx.user, async (db) => {
    await db.query('select pg_advisory_xact_lock(72, $1)', [projectId]); // one change of members per project at a time, so the last manager stays
    const u = await one(db, `select u.name, u.role, u.active, u.customer_id, u.disposed_at, p.customer_id as project_customer, p.status as project_status
      from users u, projects p where u.id = $1 and p.id = $2`, [userId, projectId]);
    if (!u) throw notFound();
    if (bool(i, 'remove')) {
      // Open work needs someone who can do it, and an active project someone who runs it.
      const work = (await one(db, `select count(distinct c.id)::int as n from comments c left join actions a on a.comment_id = c.id and a.state = 'OPEN'
        where c.project_id = $1 and c.status <> all(${ENDED_SQL}) and $2 in (c.responsible_id, a.assignee_id)`, [projectId, userId]))!.n;
      if (work) throw new AppError(409, `${u.name} has open work on ${work} comment${work === 1 ? '' : 's'} in this project. Reassign it first.`);
      if (u.role === 'PROJECT_MANAGER' && u.active && u.project_status === 'ACTIVE' && !(await one(db, `select 1 from project_members m join users x on x.id = m.user_id
        where m.project_id = $1 and m.user_id <> $2 and x.role = 'PROJECT_MANAGER' and x.active`, [projectId, userId]))) {
        throw new AppError(409, `${u.name} is the last project manager of this project. Add another first.`);
      }
      await db.query('delete from project_members where project_id = $1 and user_id = $2', [projectId, userId]);
      await audit(db, ctx, { project: projectId, entity: 'member', id: userId, action: 'REMOVE' });
      return { ok: true };
    }
    if (u.disposed_at) throw new AppError(409, 'This account was removed under the retention policy.');
    if (u.role === 'PLATFORM_ADMIN') throw new AppError(400, 'Platform administrators have no access to engineering records.');
    if (u.customer_id !== null && u.customer_id !== u.project_customer) throw new AppError(400, 'A customer login can only join projects of its own customer.');
    const approve = bool(i, 'canApprove') && u.role === 'PROJECT_MANAGER';
    const close = bool(i, 'canClose') && ['PROJECT_MANAGER', 'REVIEWER'].includes(u.role);
    await db.query(`insert into project_members (project_id, user_id, can_approve, can_close) values ($1,$2,$3,$4)
      on conflict (project_id, user_id) do update set can_approve = $3, can_close = $4`, [projectId, userId, approve, close]);
    await audit(db, ctx, { project: projectId, entity: 'member', id: userId, action: 'SAVE', new: { can_approve: approve, can_close: close } });
    return { ok: true };
  });
}

// ---------- Knowledge (11.4) ----------

export const listKnowledge = (user: User, state?: string) => {
  const params: unknown[] = [user.id];
  const stateSql = state ? `and k.state = $${params.push(state)}` : '';
  return q(as(user), `select k.id, k.comment_id, k.discipline, k.problem, k.resolution, k.governing_ref, k.state, k.reviewed_at, p.code, u.name as reviewer,
      (select count(*)::int from ai_records a where a.sources @> jsonb_build_array(jsonb_build_object('knowledge_id', k.id)) and a.decision in ('ACCEPTED','MODIFIED')) as reuse
    from knowledge k join projects p on p.id = k.project_id left join users u on u.id = k.reviewed_by
    where ${inMyProjects('k.project_id', 1)} ${stateSql} order by (k.state = 'DRAFT') desc, k.id desc limit 200`, params);
};

export const knowledgeCounts = (user: User) => q<{ state: string; n: number }>(as(user),
  `select k.state, count(*)::int as n from knowledge k where ${inMyProjects('k.project_id', 1)} group by k.state`, [user.id]);

const NEXT: Record<string, string[]> = { DRAFT: ['REVIEWED', 'RETIRED'], REVIEWED: ['APPROVED', 'RETIRED'], APPROVED: ['RETIRED'], RETIRED: [] };

export async function setKnowledgeState(ctx: Ctx, knowledgeId: number, i: Input) {
  return tx(ctx.user, async (db) => {
    const k = await one(db, 'select id, project_id, state from knowledge where id = $1 for update', [knowledgeId]);
    if (!k) throw notFound();
    const m = await member(db, ctx.user, k.project_id);
    need(ctx.user, 'knowledge.review', m, 'review knowledge');
    const state = oneOf(i, 'state', ['REVIEWED', 'APPROVED', 'RETIRED'] as const, 'State');
    if (!NEXT[k.state].includes(state)) throw new AppError(409, `Knowledge cannot go from ${k.state.toLowerCase()} to ${state.toLowerCase()}.`);
    await db.query('update knowledge set state = $2, reviewed_by = $3, reviewed_at = now() where id = $1', [k.id, state, ctx.user.id]);
    await audit(db, ctx, { project: k.project_id, entity: 'knowledge', id: k.id, action: 'SET_STATE', old: { state: k.state }, new: { state } });
    return { ok: true };
  });
}

// ---------- Dashboard (16.2) and audit ----------

const ACTIVE_SQL = `c.status <> all(${ENDED_SQL})`;

export async function dashboard(user: User) {
  const mine = inMyProjects('c.project_id', 1);
  const [totals, byStatus, byProject, ai, clar, drafts] = await Promise.all([
    one(as(user), `select count(*) filter (where ${ACTIVE_SQL})::int as open, count(*) filter (where ${ACTIVE_SQL} and c.due_date < current_date)::int as overdue,
      count(*) filter (where ${ACTIVE_SQL} and ${OWNERLESS})::int as unassigned, count(*) filter (where c.status = 'APPROVAL_PENDING')::int as approval,
      count(*) filter (where c.status = 'CLOSED')::int as closed,
      (select round(avg(extract(epoch from x.at - c2.created_at) / 86400)::numeric, 1)::float8 from closures x join comments c2 on c2.id = x.comment_id where ${inMyProjects('c2.project_id', 1)}) as avg_days
      from comments c where ${mine}`, [user.id]),
    q(as(user), `select c.status, count(*)::int as n from comments c where ${mine} group by 1`, [user.id]),
    q(as(user), `select p.id, p.code, p.name, count(*) filter (where ${ACTIVE_SQL})::int as open, count(*) filter (where ${ACTIVE_SQL} and c.due_date < current_date)::int as overdue,
      count(*) filter (where c.status = 'CLOSED')::int as closed from comments c join projects p on p.id = c.project_id where ${mine} group by 1, 2, 3 order by 2`, [user.id]),
    // A suggestion nobody decided on is outdated once it can no longer be accepted: a newer one of the same kind exists, it was removed,
    // or the comment has moved past the step it was for. A summary can be decided on after the comment ended.
    user.role === 'CUSTOMER' ? [] : q(as(user), `select coalesce(a.decision, case when a.disposed_at is null and not exists (select 1 from ai_records b where b.comment_id = a.comment_id and b.kind = a.kind and b.id > a.id)
      and case a.kind when 'CLASSIFY' then c.status in ('IN_REVIEW','CLASSIFIED') when 'DRAFT' then c.status in ('CLASSIFIED','RESPONSE_DRAFTED') when 'SUMMARIZE' then true else ${ACTIVE_SQL} end
      then 'WAITING' else 'OUTDATED' end) as decision, a.reject_code, count(*)::int as n from ai_records a join comments c on c.id = a.comment_id where ${mine} group by 1, 2 order by 1`, [user.id]),
    one(as(user), `select count(*)::int as n from clarifications cl join comments c on c.id = cl.comment_id where cl.state <> 'RESOLVED' and ${ACTIVE_SQL} and ${mine}`, [user.id]),
    // Grounding results of every draft, to be read beside the acceptance rate (16.2).
    user.role === 'CUSTOMER' ? undefined : one(as(user), `select count(*)::int as drafts, count(*) filter (where insufficient)::int as insufficient, count(*) filter (where not insufficient)::int as written,
      count(*) filter (where not insufficient and warnings like '%Values not found in the comment or the sources%')::int as unsupported, count(*) filter (where warnings like '%discarded because it did not cite%')::int as discarded,
      count(*) filter (where decision in ('ACCEPTED','MODIFIED'))::int as accepted, count(*) filter (where decision is not null)::int as decided, count(*) filter (where reject_code = 'FACTUAL_ERROR')::int as factual
      from (select a.decision, a.reject_code, coalesce((a.output->>'insufficient')::boolean, false) as insufficient, coalesce(a.output->>'warnings', '') as warnings
        from ai_records a join comments c on c.id = a.comment_id where a.kind = 'DRAFT' and a.disposed_at is null and ${mine}) x`, [user.id]),
  ]);
  return { totals: totals!, byStatus, byProject, ai, openClarifications: clar!.n as number, drafts };
}

export const listAudit = (user: User, limit = 300, before?: number) => {
  need(user, 'audit.read', undefined, 'read the audit trail');
  return q(as(user), `select a.id, a.at, a.entity, a.entity_id, a.action, a.old_value, a.new_value, a.ip, a.project_id, u.name as user_name, p.code
    from audit_log a left join users u on u.id = a.user_id left join projects p on p.id = a.project_id
    where (${inMyProjects('a.project_id', 1)} ${user.role === 'ADMIN' ? 'or a.project_id is null' : ''}) and ($3::int is null or a.id < $3) order by a.id desc limit $2`, [user.id, limit, before ?? null]);
};

/** The last AI evaluation, if one was run. */
async function readEvaluation(name: 'evaluation.json' | 'evaluation-drafts.json') {
  try { return JSON.parse(await readFile(path.join(/* turbopackIgnore: true */ process.cwd(), 'data', name), 'utf8')); } catch { return null; }
}

export async function systemStatus(user: User) {
  need(user, 'system.view', undefined, 'view system status');
  const started = Date.now();
  const r = (await one(as(user), `select version() as db, s.* from system_counts() s`))!;
  const dbMs = Date.now() - started;
  const m = process.memoryUsage(), llm = { ...llmHealth(), ...(await llmFigures(user)) };
  return { counts: r, api: apiFigures(), dbMs, memoryMb: Math.round(m.rss / 1048576), uptimeHours: +(process.uptime() / 3600).toFixed(1), llm, embeddings: await embeddingsReady(), classifier: weights()?.version ?? null, evaluation: await readEvaluation('evaluation.json'), drafts: await readEvaluation('evaluation-drafts.json'),
    cpu: cpuPercent(), pool: { open: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount, max: pool.options.max }, shared: await workerCounts(), availability: await availability(user), ingestion: await ingestionFigures(user), edms: await edmsSetup(user), alerts: await listAlerts(user) };
}
