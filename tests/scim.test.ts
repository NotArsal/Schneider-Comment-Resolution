// Account provisioning by the identity provider (12.1), as Microsoft Entra ID and others call it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { as, dbo, one, pool, start, stop, tx } from './harness.ts';

const { scim } = await import('../lib/scim.ts');
const { login, openSession, userForToken } = await import('../lib/auth.ts');

const TOKEN = 'a-long-token-for-the-identity-provider-0001';
const call = (method: string, path: string, body?: unknown, token: string | null = TOKEN) => scim(method, new URL(`http://x/api/scim/v2${path}`), body, token && `Bearer ${token}`, '10.0.0.9');
const person = (userName: string, more = {}) => ({ schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName, displayName: 'New Person', externalId: `ext-${userName}`, active: true, ...more });
const entra = (...Operations: unknown[]) => ({ schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations });

before(async () => { await start(); process.env.SCIM_TOKEN = TOKEN; });
after(async () => { process.env.SCIM_TOKEN = ''; await stop(); });

test('nobody gets in without the token, and it is off until one is set', async () => {
  for (const t of [null, '', 'wrong', `${TOKEN}x`]) assert.equal((await call('GET', '/Users', undefined, t)).status, 401);
  process.env.SCIM_TOKEN = '';
  assert.equal((await call('GET', '/Users')).status, 404);
  process.env.SCIM_TOKEN = 'short';
  assert.equal((await call('GET', '/Users', undefined, 'short')).status, 404, 'a short token is no token');
  process.env.SCIM_TOKEN = `${TOKEN}, another-long-token-while-the-old-one-is-replaced`;
  assert.equal((await call('GET', '/Users', undefined, 'another-long-token-while-the-old-one-is-replaced')).status, 200);
  process.env.SCIM_TOKEN = TOKEN;
});

test('a joiner gets an account that sees nothing until given a project; a leaver is out at once', async () => {
  const made = await call('POST', '/Users', person('Joiner@Demo.test', { roles: [{ value: 'REVIEWER', primary: true }], name: { givenName: 'Jo', familyName: 'Iner' }, displayName: undefined, password: 'ignored-completely' }));
  assert.equal(made.status, 201);
  const u = made.body as Record<string, any>;
  assert.deepEqual([u.userName, u.displayName, u.active, u.roles[0].value, u.externalId], ['joiner@demo.test', 'Jo Iner', true, 'REVIEWER', 'ext-Joiner@Demo.test']);
  assert.equal(u.meta.location, `/api/scim/v2/Users/${u.id}`);
  await assert.rejects(login('joiner@demo.test', 'ignored-completely'), /incorrect/); // the provider signs them in, not a password
  assert.equal((await call('POST', '/Users', person('joiner@demo.test'))).status, 409);
  const id = Number(u.id);
  assert.deepEqual((await tx({ id }, (db) => db.query('select count(*)::int as n from comments'))).rows, [{ n: 0 }]);
  const token = await openSession(id, 'SSO_LOGIN');
  assert.equal((await userForToken(token))!.role, 'REVIEWER');
  // Entra sends "False" as text and capital letters.
  const off = await call('PATCH', `/Users/${id}`, entra({ op: 'Replace', path: 'active', value: 'False' }));
  assert.deepEqual([off.status, (off.body as any).active], [200, false]);
  assert.equal(await userForToken(token), undefined);
  assert.ok((await one(dbo, 'select disabled_at from users where id = $1', [id]))!.disabled_at);
  await call('PATCH', `/Users/${id}`, entra({ op: 'replace', value: { active: true, displayName: 'Jo Renamed' } }, { op: 'Add', path: 'roles[primary eq "True"].value', value: 'ENGINEER' }, { op: 'Replace', path: 'nickName', value: 'ignored' }));
  assert.deepEqual(await one(dbo, 'select name, role, active, disabled_at from users where id = $1', [id]), { name: 'Jo Renamed', role: 'ENGINEER', active: true, disabled_at: null });
  assert.equal((await call('DELETE', `/Users/${id}`)).status, 204);
  assert.equal((await one(dbo, 'select active from users where id = $1', [id]))!.active, false, 'kept, because records name them');
  assert.deepEqual((await dbo.query(`select action from audit_log where entity = 'user' and entity_id = $1 and action like 'SCIM%' order by id`, [id])).rows.map((r) => r.action), ['SCIM_CREATE', 'SCIM_DISABLE', 'SCIM_ENABLE', 'SCIM_DISABLE']);
});

test('people are found by name or by the provider\'s own id, page by page', async () => {
  const find = async (filter: string) => (await call('GET', `/Users?filter=${encodeURIComponent(filter)}`)).body as any;
  assert.equal((await find('userName eq "ENGINEER@demo.test"')).Resources[0].id, String(as.engineer.user.id));
  assert.equal((await find('userName eq "nobody@demo.test"')).totalResults, 0);
  assert.equal((await find('externalId eq "ext-Joiner@Demo.test"')).totalResults, 1);
  assert.equal((await call('GET', `/Users?filter=${encodeURIComponent('name co "x"')}`)).status, 400);
  assert.equal((await find(`userName eq "x' or 1=1 --"`)).totalResults, 0);
  const page = (await call('GET', '/Users?startIndex=2&count=3')).body as any;
  assert.deepEqual([page.startIndex, page.itemsPerPage, page.Resources.length], [2, 3, 3]);
  assert.ok(page.totalResults > 5);
  assert.equal(JSON.stringify(page).includes('password'), false);
  await dbo.query(`insert into users (email, name, role, password_hash, active, disabled_at, disposed_at) values ('former-0@removed.invalid', 'Former user 0', 'ENGINEER', 'x', false, now(), now())`);
  const counted = (await one(dbo, `select count(*)::int as n from users where disposed_at is null`))!.n;
  assert.equal(((await call('GET', '/Users?count=1')).body as any).totalResults, counted, 'a removed account is not counted (fault 23)');
  assert.equal((await call('GET', '/Users/999999')).status, 404);
  assert.equal((await call('GET', '/Users/abc')).status, 404);
  for (const p of ['/ServiceProviderConfig', '/ResourceTypes', '/Schemas']) assert.equal((await call('GET', p)).status, 200);
  assert.equal((await call('GET', '/Groups')).status, 404);
});

test('it makes no administrators, changes none, and never ends the last one', async () => {
  for (const role of ['ADMIN', 'PLATFORM_ADMIN', 'OWNER']) assert.equal((await call('POST', '/Users', person(`${role}@x.test`, { roles: [{ value: role }] }))).status, 400);
  const engineer = as.engineer.user.id, admin = as.admin.user.id;
  assert.equal((await call('PATCH', `/Users/${engineer}`, entra({ op: 'Replace', path: 'roles', value: [{ value: 'ADMIN' }] }))).status, 400);
  assert.equal((await call('PATCH', `/Users/${admin}`, entra({ op: 'Replace', path: 'userName', value: 'mine@x.test' }))).status, 403);
  assert.equal((await call('PATCH', `/Users/${admin}`, entra({ op: 'Replace', path: 'active', value: false }))).status, 403, 'the only administrator');
  const second = (await one(dbo, `insert into users (email, name, role, password_hash) values ('second@demo.test', 'Second', 'ADMIN', 'x') returning id`))!.id;
  assert.equal((await call('PATCH', `/Users/${second}`, entra({ op: 'Replace', path: 'active', value: false }))).status, 200);
  assert.equal((await call('PATCH', `/Users/${second}`, entra({ op: 'Replace', path: 'active', value: true }))).status, 403, 'an administrator is enabled by an administrator');
  // Not even past the application: the database refuses a signed-in person and an administrator role.
  await assert.rejects(tx(as.engineer.user, (db) => db.query(`select scim_save(null, null, 'e@x.test', 'E', 'ENGINEER', null, true, 'x', 'x')`)), /only the identity provider/);
  await assert.rejects(pool.query(`select scim_save(null, null, 'e@x.test', 'E', 'ADMIN', null, true, 'x', 'x')`), /not allowed/);
});

test('a customer login needs its customer, and bad input is refused with a reason', async () => {
  const org = (organization?: string) => ({ roles: [{ value: 'CUSTOMER' }], 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { organization } });
  assert.equal((await call('POST', '/Users', person('c1@x.test', org()))).status, 400);
  assert.equal((await call('POST', '/Users', person('c1@x.test', org('Unknown Ltd')))).status, 400);
  const made = await call('POST', '/Users', person('c1@x.test', org('northgrid utilities')));
  assert.equal(made.status, 201);
  assert.equal((await one(dbo, 'select customer_id from users where id = $1', [Number((made.body as any).id)]))!.customer_id, as.customer.user.customer_id);
  for (const bad of [null, [], {}, person('not an address'), person('')]) assert.equal((await call('POST', '/Users', bad)).status, 400);
  assert.equal((await call('PATCH', `/Users/${as.engineer.user.id}`, { Operations: 'x' })).status, 400);
  assert.equal((await call('PUT', `/Users/${as.engineer.user.id}`, person('engineer@demo.test', { displayName: 'Demo Engineer', roles: [{ value: 'ENGINEER' }] }))).status, 200);
  assert.equal((await one(dbo, 'select count(*)::int as n from project_members where user_id = $1', [as.engineer.user.id]))!.n > 0, true, 'project access stays with the administrators');
  assert.equal((await call('PUT', `/Users/${as.engineer.user.id}`, person('reviewer@demo.test', { roles: [{ value: 'ENGINEER' }] }))).status, 409);
});
