import { createHash, randomBytes } from 'node:crypto';
import { one, pool, tx } from './db.ts';
import { AppError } from './errors.ts';
import { checkPassword, hashPassword } from './passwords.ts';
import { setAdminPermissions, type AdminPermissions, type Role } from './permissions.ts';
import { str, type Input } from './validate.ts';

export type User = { id: number; email: string; name: string; role: Role; customer_id: number | null };
export type Ctx = { user: User; ip: string };

export const SESSION_COOKIE = 'ecp_session';
export const SESSION_HOURS = 8;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// ponytail: in-memory lockout, resets on restart and is per process. Enterprise SSO/MFA replaces this login.
const failures = new Map<string, { n: number; until: number }>();
let dummyHash: Promise<string> | undefined;

export async function login(email: string, password: string): Promise<string> {
  // Read here, not from oidc.ts, which imports this file.
  if (process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID && process.env.OIDC_REDIRECT_URL && process.env.LOCAL_LOGIN === 'off') throw new AppError(403, 'Use single sign-on.');
  const key = email.toLowerCase().trim();
  const f = failures.get(key);
  if (f && f.until < Date.now()) failures.delete(key);
  else if (f && f.n >= 5) throw new AppError(429, 'Too many attempts. Try again in 15 minutes.');

  const u = await one(pool, 'select id, password_hash from users where email = $1 and active', [key]);
  // Always run the hash so a missing account takes as long as a wrong password.
  const ok = await checkPassword(password, u?.password_hash ?? (await (dummyHash ??= hashPassword('no such user'))));
  if (!u || !ok) {
    // The reply never says which part was wrong; the server log does. Neither holds what was typed.
    console.warn(`[login] refused: ${u ? `wrong password for user ${u.id}` : 'no active account with that email'}`);
    if (u) await pool.query(`insert into audit_log (entity, entity_id, action) values ('user', $1, 'LOGIN_FAILED')`, [u.id]);
    failures.set(key, { n: (failures.get(key)?.n ?? 0) + 1, until: Date.now() + 15 * 60_000 });
    throw new AppError(401, 'Email or password is incorrect.');
  }
  failures.delete(key);
  return openSession(u.id, 'LOGIN');
}

/** Starts a session for someone who has just proved who they are. */
export async function openSession(userId: number, how: 'LOGIN' | 'SSO_LOGIN'): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await pool.query('delete from sessions where expires_at < now()');
  await pool.query('insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(hours => $3))', [sha(token), userId, SESSION_HOURS]);
  await pool.query(`insert into audit_log (user_id, entity, entity_id, action) values ($1, 'user', $1, $2)`, [userId, how]);
  return token;
}

export async function logout(token: string | undefined) {
  if (token) await pool.query('delete from sessions where token_hash = $1', [sha(token)]);
}

/** Changes your own password and signs you out everywhere. */
export async function changePassword(ctx: Ctx, i: Input) {
  const current = typeof i.current === 'string' ? i.current.slice(0, 200) : '';
  const next = str(i, 'next', { min: 12, max: 200, label: 'New password' });
  if (next !== i.repeat) throw new AppError(400, 'The two new passwords are not the same.');
  const u = await one(pool, 'select password_hash from users where id = $1 and active', [ctx.user.id]);
  if (!u || !(await checkPassword(current, u.password_hash))) throw new AppError(400, 'The current password is not correct.');
  const hash = await hashPassword(next);
  await tx(ctx.user, async (db) => {
    await db.query('select set_own_password($1)', [hash]);
    await db.query('delete from sessions where user_id = $1', [ctx.user.id]);
    await db.query(`insert into audit_log (user_id, entity, entity_id, action, ip) values ($1, 'user', $1, 'CHANGE_PASSWORD', $2)`, [ctx.user.id, ctx.ip]);
  });
  return { redirect: '/login' };
}

// Joins users every time, so disabling an account ends its sessions at once (12.1).
export async function userForToken(token: string | undefined): Promise<User | undefined> {
  if (!token) return undefined;
  return loadUser('from sessions s join users u on u.id = s.user_id where s.token_hash = $1 and s.expires_at > now() and u.active', sha(token));
}
/** For a background job: the person who queued it, with the rights they have now. */
export const userById = (id: number) => loadUser('from users u where u.id = $1 and u.active', id);
export const userByEmail = (email: string) => loadUser('from users u where lower(u.email) = lower($1) and u.active', email);

async function loadUser(from: string, param: string | number): Promise<User | undefined> {
  const u = await one<User & { admin?: AdminPermissions }>(pool, `select u.id, u.email, u.name, u.role, u.customer_id, (select value from settings where key = 'admin_permissions') as admin ${from}`, [param]);
  if (!u) return undefined;
  const { admin, ...user } = u;
  if (admin) setAdminPermissions(admin);
  return user;
}
