// Single sign-on against a mock identity provider on this computer, including forged and replayed tokens.
import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import { as, dbo, fails, one, start, stop } from './harness.ts';

const { checkIdToken, finishSso, passwordsAllowed, ssoEnabled, startSso } = await import('../lib/oidc.ts');
const { login, userForToken } = await import('../lib/auth.ts');
const P = await import('../lib/projects.ts');

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }), other = generateKeyPairSync('rsa', { modulusLength: 2048 }), ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
let server: Server, issuer = '', kid = 'k1';
const codes = new Map<string, { challenge: string; nonce: string; claims: Record<string, unknown>; key?: KeyObject; header?: Record<string, unknown>; raw?: string }>();
const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

function token(claims: Record<string, unknown>, key: KeyObject = rsa.privateKey, header: Record<string, unknown> = { alg: 'RS256', kid }) {
  const body = `${part(header)}.${part({ iss: issuer, aud: 'ecp', sub: 'subject-1', iat: now(), exp: now() + 300, ...claims })}`;
  return `${body}.${sign('sha256', Buffer.from(body), header.alg === 'ES256' ? { key, dsaEncoding: 'ieee-p1363' } : key).toString('base64url')}`;
}

before(async () => {
  await start();
  server = createServer((req, res) => {
    const json = (o: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/.well-known/openid-configuration') return json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys` });
    if (req.url === '/keys') return json({ keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid, use: 'sig' }, { ...ec.publicKey.export({ format: 'jwk' }), kid: 'e1', use: 'sig' }] });
    if (req.url === '/token') {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        const p = new URLSearchParams(body), c = codes.get(p.get('code') ?? '');
        codes.delete(p.get('code') ?? ''); // a code works once
        if (!c || createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url') !== c.challenge || p.get('client_secret') !== 'hush') return json({ error: 'invalid_grant' }, 400);
        json({ id_token: c.raw ?? token({ nonce: c.nonce, ...c.claims }, c.key, c.header) });
      });
      return;
    }
    json({}, 404);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Object.assign(process.env, { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'ecp', OIDC_CLIENT_SECRET: 'hush', OIDC_REDIRECT_URL: 'http://localhost:3000/api/sso/callback' });
});
after(async () => { server.close(); await stop(); });

/** Plays the browser and the provider's sign-in page. */
async function signIn(claims: Record<string, unknown>, change: Partial<{ key: KeyObject; header: Record<string, unknown>; raw: string; state: string; cookie: string; nonce: string }> = {}) {
  const s = await startSso(), u = new URL(s.url);
  const code = `code-${Math.random()}`;
  codes.set(code, { challenge: u.searchParams.get('code_challenge')!, nonce: change.nonce ?? u.searchParams.get('nonce')!, claims, key: change.key, header: change.header, raw: change.raw });
  return finishSso(new URLSearchParams({ code, state: change.state ?? u.searchParams.get('state')! }), change.cookie ?? s.cookie);
}
const refused = (p: Promise<unknown>) => fails(401, p, /did not succeed/);

test('signs in a known person, ties the account to the identity, and records it', async () => {
  assert.ok(ssoEnabled());
  const t = await signIn({ email: 'Engineer@demo.test' });
  assert.equal((await userForToken(t))!.id, as.engineer.user.id);
  assert.equal((await one(dbo, `select sso_subject from users where id = ${as.engineer.user.id}`))!.sso_subject, 'subject-1');
  assert.equal((await one(dbo, `select action from audit_log order by id desc limit 1`))!.action, 'SSO_LOGIN');
  // Same identity with a changed address: still the same person.
  assert.equal((await userForToken(await signIn({ email: 'renamed@demo.test' })))!.id, as.engineer.user.id);
  // ES256 works as well.
  assert.equal((await userForToken(await signIn({ email: 'engineer@demo.test' }, { key: ec.privateKey, header: { alg: 'ES256', kid: 'e1' } })))!.id, as.engineer.user.id);
});

test('another identity cannot take over an account by having its email address', async () => {
  await refused(signIn({ email: 'engineer@demo.test', sub: 'attacker' }));
  await refused(signIn({ email: 'auditor@demo.test', sub: '' })); // not linked yet, so only the check on the token stops it
  await refused(signIn({ email: 'reviewer@demo.test', sub: 'subject-r', email_verified: false }));
  await refused(signIn({ email: 'nobody@demo.test', sub: 'subject-n' }));
  assert.equal((await one(dbo, `select count(*)::int as n from users where email = 'nobody@demo.test'`))!.n, 0, 'accounts are not created by signing in');
});

test('two identities with the same email signing in at once: only the one that is linked gets in (fault 24)', async () => {
  const both = await Promise.allSettled(['race-1', 'race-2'].map((sub) => signIn({ email: 'engineer2@demo.test', sub })));
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  const linked = (await one(dbo, `select sso_subject from users where email = 'engineer2@demo.test'`))!.sso_subject;
  assert.equal(linked, ['race-1', 'race-2'][both.findIndex((x) => x.status === 'fulfilled')]);
});

test('forged, foreign, old and replayed tokens are refused', async () => {
  const email = 'reviewer@demo.test', sub = 'subject-2';
  await refused(signIn({ email, sub }, { key: other.privateKey }));
  await refused(signIn({ email, sub, aud: 'another-app' }));
  await refused(signIn({ email, sub, aud: ['ecp', 'another-app'] }));
  await refused(signIn({ email, sub, iss: 'https://evil.example' }));
  await refused(signIn({ email, sub, exp: now() - 3600 }));
  await refused(signIn({ email, sub, iat: now() + 3600 }));
  await refused(signIn({ email, sub }, { nonce: 'from-another-sign-in' }));
  await refused(signIn({ email, sub }, { state: 'guessed' }));
  await refused(signIn({ email, sub }, { cookie: '' }));
  await refused(signIn({ email, sub }, { header: { alg: 'RS256', kid: 'unknown' } }));
  await refused(signIn({ email, sub }, { raw: 'rubbish' }));
  // Unsigned, and signed with the public key as a shared secret: the two classic tricks.
  const claims = { iss: issuer, aud: 'ecp', sub, email, exp: now() + 300, nonce: 'n' };
  await assert.rejects(checkIdToken(`${part({ alg: 'none' })}.${part(claims)}.x`, 'n'), /not accepted/);
  const body = `${part({ alg: 'HS256', kid })}.${part(claims)}`;
  await assert.rejects(checkIdToken(`${body}.${createHmac('sha256', rsa.publicKey.export({ type: 'spki', format: 'pem' })).update(body).digest('base64url')}`, 'n'), /not accepted/);
  // Changed after signing.
  const good = token({ email, sub, nonce: 'n' }).split('.');
  await assert.rejects(checkIdToken([good[0], part({ ...claims, email: 'admin@demo.test' }), good[2]].join('.'), 'n'), /signature is wrong/);
  // A code can be used once, and only with its own verifier.
  const s = await startSso(), u = new URL(s.url);
  codes.set('once', { challenge: u.searchParams.get('code_challenge')!, nonce: u.searchParams.get('nonce')!, claims: { email, sub } });
  const q = new URLSearchParams({ code: 'once', state: u.searchParams.get('state')! });
  assert.equal((await userForToken(await finishSso(q, s.cookie)))!.id, as.reviewer.user.id);
  await refused(finishSso(q, s.cookie));
});

test('MFA can be required, keys may rotate, disabled accounts stay out, passwords can be switched off', async () => {
  process.env.OIDC_REQUIRE_MFA = 'true';
  await refused(signIn({ email: 'pm@demo.test', sub: 'subject-3' }));
  await signIn({ email: 'pm@demo.test', sub: 'subject-3', amr: ['pwd', 'mfa'] });
  delete process.env.OIDC_REQUIRE_MFA;
  kid = 'k2'; // the provider rotates its key
  await signIn({ email: 'pm@demo.test', sub: 'subject-3' });
  await P.saveUser(as.admin, { id: as.pm.user.id, active: false });
  await refused(signIn({ email: 'pm@demo.test', sub: 'subject-3' }));
  assert.equal(passwordsAllowed(), true);
  process.env.LOCAL_LOGIN = 'off';
  assert.equal(passwordsAllowed(), false);
  await fails(403, login('engineer@demo.test', process.env.DEMO_PASSWORD!), /single sign-on/);
  delete process.env.LOCAL_LOGIN;
});

test('the provider must use https, except on this computer', async () => {
  process.env.OIDC_ISSUER = 'http://login.example.com';
  await assert.rejects(startSso(), /must use https/);
  process.env.OIDC_ISSUER = issuer;
});
