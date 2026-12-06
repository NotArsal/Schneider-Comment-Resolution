// Account provisioning by the enterprise identity provider (12.1): SCIM 2.0 (RFC 7643, RFC 7644), users only.
// It says who has an account and with which role. Which projects they see stays with the administrators, and it makes no administrators.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { one, pool, q, type Row } from './db.ts';
import { AppError } from './errors.ts';
import { hashPassword } from './passwords.ts';
import { limit } from './ratelimit.ts';

const USER = 'urn:ietf:params:scim:schemas:core:2.0:User', ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const API = 'urn:ietf:params:scim:api:messages:2.0';
const BASE = '/api/scim/v2';
/** Who may be made. Administrators are appointed inside the platform. */
export const SCIM_ROLES = ['ENGINEER', 'REVIEWER', 'PROJECT_MANAGER', 'AUDITOR', 'CUSTOMER'];

type Reply = { status: number; body?: unknown };
type Person = { external: string | null; email: string; name: string; role: string; org: string | null; active: boolean };
type Json = Record<string, any>;

const sha = (s: string) => createHash('sha256').update(s).digest();
/** Two tokens may be set while one replaces the other. One that could be guessed counts as none. */
const tokens = () => (process.env.SCIM_TOKEN ?? '').split(',').map((t) => t.trim()).filter((t) => t.length >= 32);
export const scimEnabled = () => tokens().length > 0;

const COLUMNS = 'u.id, u.email, u.name, u.role, u.active, u.scim_id, u.created_at, c.name as org from users u left join customers c on c.id = u.customer_id';
const resource = (u: Row) => ({
  schemas: u.org ? [USER, ENTERPRISE] : [USER], id: String(u.id), ...(u.scim_id ? { externalId: u.scim_id } : {}), userName: u.email, displayName: u.name, name: { formatted: u.name }, active: u.active,
  emails: [{ value: u.email, type: 'work', primary: true }], roles: [{ value: u.role, primary: true }], ...(u.org ? { [ENTERPRISE]: { organization: u.org } } : {}),
  meta: { resourceType: 'User', created: u.created_at.toISOString(), location: `${BASE}/Users/${u.id}` },
});
const person = (u: Row): Person => ({ external: u.scim_id, email: u.email, name: u.name, role: u.role, org: u.org, active: u.active });

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
const truth = (v: unknown) => (typeof v === 'boolean' ? v : typeof v === 'string' && /^(true|false)$/i.test(v) ? v.toLowerCase() === 'true' : undefined); // Entra sends "False"
const roleIn = (v: unknown): string | undefined => {
  const list = Array.isArray(v) ? v : [v], first = list.find((x) => x?.primary === true || x?.primary === 'True') ?? list[0];
  return text(typeof first === 'object' ? first?.value : first)?.toUpperCase().replace(/[ -]/g, '_');
};

/** Takes over the attributes that are known here. Everything else is ignored, as the standard allows. */
function apply(p: Person, b: Json): Person {
  const full = text(b.displayName) ?? text(b.name?.formatted) ?? text([b.name?.givenName, b.name?.familyName].filter(Boolean).join(' '));
  return {
    external: text(b.externalId) ?? p.external, email: text(b.userName)?.toLowerCase() ?? p.email, name: full ?? p.name,
    role: (b.roles === undefined ? undefined : roleIn(b.roles)) ?? p.role, org: text(b[ENTERPRISE]?.organization) ?? p.org, active: truth(b.active) ?? p.active,
  };
}

/** One PATCH operation as if it were part of a whole record. */
function operation(o: Json): Json {
  const verb = String(o?.op).toLowerCase(), v = o?.value, at = text(o?.path);
  if (!['add', 'replace', 'remove'].includes(verb)) throw new AppError(400, 'Unknown operation.');
  if (verb === 'remove') return {}; // nothing that is kept here can be empty
  if (!at) return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  if (/^roles\b/i.test(at)) return { roles: v };
  if (/^name\.formatted$/i.test(at)) return { name: { formatted: v } };
  if (at.toLowerCase() === `${ENTERPRISE}:organization`.toLowerCase()) return { [ENTERPRISE]: { organization: v } };
  const known = ['active', 'userName', 'displayName', 'externalId'].find((k) => k.toLowerCase() === at.toLowerCase());
  return known ? { [known]: v } : {};
}

async function save(id: number | null, p: Person, ip: string): Promise<number> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email)) throw new AppError(400, 'userName must be an email address.');
  if (!p.name) throw new AppError(400, 'displayName or name is required.');
  const admin = p.role === 'ADMIN' || p.role === 'PLATFORM_ADMIN';
  if (!SCIM_ROLES.includes(p.role) && !(admin && id !== null && (await one(pool, 'select role from users where id = $1', [id]))?.role === p.role)) throw new AppError(400, `roles must be one of ${SCIM_ROLES.join(', ')}.`);
  let customer: number | null = null;
  if (p.role === 'CUSTOMER') {
    customer = (p.org && (await one(pool, 'select id from customers where lower(name) = lower($1)', [p.org]))?.id) || null;
    if (!customer) throw new AppError(400, 'A CUSTOMER needs the organization attribute of the enterprise extension, naming a customer that exists here.');
  }
  try {
    const r = await one(pool, 'select scim_save($1,$2,$3,$4,$5,$6,$7,$8,$9) as id', [id, p.external, p.email, p.name, p.role, customer, p.active, id === null ? await hashPassword(randomBytes(32).toString('hex')) : null, ip]);
    if (!r!.id) throw new AppError(404, 'Not found.');
    return r!.id;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === '23505') throw new AppError(409, 'This userName or externalId already exists.');
    if (code === '42501') throw new AppError(403, /last/.test(String(e)) ? 'This is the last administrator of its kind.' : 'Administrator accounts are managed inside the platform.');
    throw e;
  }
}

async function find(url: URL): Promise<Json> {
  const f = url.searchParams.get('filter');
  let where = 'true', params: unknown[] = [];
  if (f) {
    const m = f.match(/^\s*(userName|externalId|id)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i);
    if (!m) throw new AppError(400, 'Only userName, externalId and id can be filtered, with eq.');
    const field = m[1].toLowerCase();
    where = field === 'username' ? 'u.email = lower($1)' : field === 'id' ? 'u.id::text = $1' : 'u.scim_id = $1';
    params = [m[2].replace(/\\(.)/g, '$1')];
  }
  const whole = (k: string, fallback: number) => (Number.isInteger(Number(url.searchParams.get(k) ?? NaN)) ? Number(url.searchParams.get(k)) : fallback);
  const start = Math.max(1, Math.min(whole('startIndex', 1), 1e6)), count = Math.max(0, Math.min(whole('count', 100), 200));
  const total = (await one(pool, `select count(*)::int as n from users u where u.disposed_at is null and (${where})`, params))!.n;
  const rows = await q(pool, `select ${COLUMNS} where u.disposed_at is null and (${where}) order by u.id offset ${start - 1} limit ${count}`, params);
  return { schemas: [`${API}:ListResponse`], totalResults: total, startIndex: start, itemsPerPage: rows.length, Resources: rows.map(resource) };
}

const list = (Resources: Json[]) => ({ schemas: [`${API}:ListResponse`], totalResults: Resources.length, startIndex: 1, itemsPerPage: Resources.length, Resources });
const attribute = (name: string, type = 'string', more: Json = {}) => ({ name, type, multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'none', ...more });
const ABOUT: Record<string, Json> = {
  ServiceProviderConfig: { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'], patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false }, authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'A token made for the identity provider' }] },
  ResourceTypes: list([{ schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: USER, schemaExtensions: [{ schema: ENTERPRISE, required: false }] }]),
  Schemas: list([
    { id: USER, name: 'User', attributes: [attribute('userName', 'string', { required: true, uniqueness: 'server' }), attribute('displayName'), attribute('active', 'boolean'), attribute('roles', 'complex', { multiValued: true, subAttributes: [attribute('value', 'string', { canonicalValues: SCIM_ROLES }), attribute('primary', 'boolean')] })] },
    { id: ENTERPRISE, name: 'Enterprise user', attributes: [attribute('organization')] }]),
};

async function answer(method: string, url: URL, body: unknown, ip: string): Promise<Reply> {
  const [kind, id, more] = url.pathname.slice(BASE.length + 1).split('/');
  if (more !== undefined) throw new AppError(404, 'Not found.');
  if (method === 'GET' && Object.hasOwn(ABOUT, kind) && id === undefined) return { status: 200, body: ABOUT[kind] };
  if (kind !== 'Users') throw new AppError(404, 'Not found.');
  const input = (): Json => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError(400, 'The body must be a JSON object.');
    return body as Json;
  };
  const read = async (n: number) => {
    const u = await one(pool, `select ${COLUMNS} where u.id = $1 and u.disposed_at is null`, [n]);
    if (!u) throw new AppError(404, 'Not found.');
    return u;
  };
  if (id === undefined) {
    if (method === 'GET') return { status: 200, body: await find(url) };
    if (method !== 'POST') throw new AppError(405, 'Not supported.');
    // Without a role they are engineers, who see nothing before an administrator adds them to a project.
    const made = await save(null, apply({ external: null, email: '', name: '', role: 'ENGINEER', org: null, active: true }, input()), ip);
    return { status: 201, body: resource(await read(made)) };
  }
  if (!/^[1-9][0-9]{0,8}$/.test(id)) throw new AppError(404, 'Not found.');
  const n = Number(id), now = person(await read(n));
  if (method === 'GET') return { status: 200, body: resource(await read(n)) };
  if (method === 'DELETE') { await save(n, { ...now, active: false }, ip); return { status: 204 }; } // the record stays: others name it
  let next: Person;
  if (method === 'PUT') next = apply(now, input());
  else if (method === 'PATCH') {
    const ops = input().Operations;
    if (!Array.isArray(ops) || ops.length > 100) throw new AppError(400, 'Operations must be a list.');
    next = ops.map(operation).reduce<Person>(apply, now);
  } else throw new AppError(405, 'Not supported.');
  await save(n, next, ip);
  return { status: 200, body: resource(await read(n)) };
}

export async function scim(method: string, url: URL, body: unknown, authorization: string | null, ip: string): Promise<Reply> {
  const error = (status: number, detail: string): Reply => ({ status, body: { schemas: [`${API}:Error`], status: String(status), detail, ...(status === 409 ? { scimType: 'uniqueness' } : {}) } });
  try {
    if (!scimEnabled()) return error(404, 'Provisioning is not set up.');
    limit(`scim ${ip}`, 600);
    const given = sha(/^Bearer (.+)$/i.exec(authorization ?? '')?.[1] ?? '');
    if (!tokens().some((t) => timingSafeEqual(sha(t), given))) {
      console.warn('[scim] refused a call with a wrong token');
      return error(401, 'The token is missing or wrong.');
    }
    return await answer(method, url, body, ip);
  } catch (e) {
    if (e instanceof AppError) return error(e.status, e.message);
    console.error('[scim]', method, url.pathname, e);
    return error(500, 'Something failed on the server. Nothing was saved.');
  }
}
