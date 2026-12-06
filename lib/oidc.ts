// Enterprise single sign-on (12.1): OpenID Connect, authorization code flow with PKCE. MFA is the identity provider's job;
// OIDC_REQUIRE_MFA=true also refuses tokens that do not say it was used.
// Accounts are not created here: an administrator adds the person first, and removing the account ends access at once.
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { one, pool } from './db.ts';
import { AppError } from './errors.ts';
import { openSession } from './auth.ts';

export const SSO_COOKIE = 'ecp_sso';
const b64 = (b: Buffer) => b.toString('base64url');
const sha = (s: string) => b64(createHash('sha256').update(s).digest());
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export const ssoEnabled = () => !!(process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID && process.env.OIDC_REDIRECT_URL);
/** Passwords can be switched off once single sign-on works. */
export const passwordsAllowed = () => !(ssoEnabled() && process.env.LOCAL_LOGIN === 'off');

type Discovery = { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string };
type Jwk = { kty: string; kid?: string; use?: string; [part: string]: unknown };
let cache: { issuer: string; at: number; discovery: Discovery; keys: Jwk[] } | undefined;

async function getJson<T>(url: string): Promise<T> {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') throw new Error('The identity provider must use https.');
  const r = await fetch(u, { signal: AbortSignal.timeout(8000), redirect: 'error' });
  if (!r.ok) throw new Error(`The identity provider answered ${r.status}.`);
  return (await r.json()) as T;
}

async function provider(refresh = false) {
  const issuer = process.env.OIDC_ISSUER!.replace(/\/$/, '');
  if (!refresh && cache && cache.issuer === issuer && Date.now() - cache.at < 3600_000) return cache;
  const discovery = await getJson<Discovery>(`${issuer}/.well-known/openid-configuration`);
  if (discovery.issuer.replace(/\/$/, '') !== issuer) throw new Error('The identity provider names a different issuer.');
  const { keys } = await getJson<{ keys: Jwk[] }>(discovery.jwks_uri);
  return (cache = { issuer, at: Date.now(), discovery, keys });
}

/** Where to send the browser, and what to remember until it comes back. */
export async function startSso(): Promise<{ url: string; cookie: string }> {
  if (!ssoEnabled()) throw new AppError(404, 'Single sign-on is not set up.');
  const { discovery } = await provider();
  const state = b64(randomBytes(24)), nonce = b64(randomBytes(24)), verifier = b64(randomBytes(48));
  const url = new URL(discovery.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: process.env.OIDC_CLIENT_ID!, redirect_uri: process.env.OIDC_REDIRECT_URL!, scope: 'openid email profile', state, nonce, code_challenge: sha(verifier), code_challenge_method: 'S256' })) url.searchParams.set(k, v);
  return { url: url.href, cookie: [state, nonce, verifier].join('.') };
}

export type Claims = { iss: string; aud: string | string[]; azp?: string; sub: string; exp: number; iat?: number; nonce?: string; email?: string; email_verified?: boolean; preferred_username?: string; amr?: string[] };

/** Checks the signature and every claim that matters. Throws on the first thing that is wrong. */
export async function checkIdToken(token: string, nonce: string, now = Date.now() / 1000): Promise<Claims> {
  const [h, p, s, extra] = token.split('.');
  if (!h || !p || !s || extra !== undefined) throw new Error('The token is malformed.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString()) as { alg?: string; kid?: string };
  // The algorithm is fixed here, never taken on trust from the token: no "none", no shared-secret variants.
  if (header.alg !== 'RS256' && header.alg !== 'ES256') throw new Error(`Signature type ${header.alg} is not accepted.`);
  const find = (keys: Jwk[]) => keys.find((k) => k.kid === header.kid && k.kty === (header.alg === 'RS256' ? 'RSA' : 'EC') && (k.use ?? 'sig') === 'sig');
  const key = find((await provider()).keys) ?? find((await provider(true)).keys); // keys rotate
  if (!key) throw new Error('The signing key is unknown.');
  const ok = verify('sha256', Buffer.from(`${h}.${p}`), { key: createPublicKey({ key: key as never, format: 'jwk' }), ...(header.alg === 'ES256' ? { dsaEncoding: 'ieee-p1363' as const } : {}) }, Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('The signature is wrong.');
  const c = JSON.parse(Buffer.from(p, 'base64url').toString()) as Claims;
  const client = process.env.OIDC_CLIENT_ID!, aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (typeof c.iss !== 'string' || c.iss.replace(/\/$/, '') !== process.env.OIDC_ISSUER!.replace(/\/$/, '')) throw new Error('The issuer is wrong.');
  if (!aud.includes(client) || (aud.length > 1 && c.azp !== client)) throw new Error('The token is for another application.');
  if (!(c.exp > now - 60)) throw new Error('The token has expired.');
  if (c.iat !== undefined && c.iat > now + 60) throw new Error('The token is from the future.');
  if (!c.nonce || !same(c.nonce, nonce)) throw new Error('The token does not belong to this sign-in.');
  if (!c.sub || typeof c.sub !== 'string') throw new Error('The token names nobody.');
  if (c.email_verified === false) throw new Error('The email address is not verified.');
  if (process.env.OIDC_REQUIRE_MFA === 'true' && !c.amr?.some((x) => ['mfa', 'otp', 'hwk', 'fido', 'swk'].includes(x))) throw new Error('Multi-factor authentication was not used.');
  return c;
}

/** Finishes the sign-in and returns a session token. */
export async function finishSso(query: URLSearchParams, cookie: string | undefined): Promise<string> {
  const refuse = (why: string) => { console.warn(`[sso] refused: ${why}`); return new AppError(401, 'Single sign-on did not succeed. Start again from the sign-in page.'); };
  if (!ssoEnabled()) throw new AppError(404, 'Single sign-on is not set up.');
  const [state, nonce, verifier] = (cookie ?? '').split('.');
  if (!state || !nonce || !verifier || !same(query.get('state') ?? '', state)) throw refuse('state does not match');
  const code = query.get('code');
  if (!code) throw refuse(`no code (${(query.get('error') ?? 'unknown').slice(0, 60)})`);
  let claims: Claims;
  try {
    const { discovery } = await provider();
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: process.env.OIDC_REDIRECT_URL!, client_id: process.env.OIDC_CLIENT_ID!, code_verifier: verifier });
    if (process.env.OIDC_CLIENT_SECRET) body.set('client_secret', process.env.OIDC_CLIENT_SECRET);
    const r = await fetch(discovery.token_endpoint, { method: 'POST', body, signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!r.ok) throw new Error(`The token request was refused (${r.status}).`);
    claims = await checkIdToken(((await r.json()) as { id_token?: string }).id_token ?? '', nonce);
  } catch (e) {
    throw refuse(e instanceof Error ? e.message : String(e));
  }
  // The first sign-in ties the account to the provider's permanent identifier. Afterwards the email alone is not enough,
  // so a reused or changed address cannot take over somebody's account.
  const email = (claims.email ?? claims.preferred_username ?? '').toLowerCase();
  const u = await one(pool, `select id, sso_subject from users where active and (sso_subject = $1 or (sso_subject is null and email = $2)) order by sso_subject nulls last limit 1`, [claims.sub, email]);
  if (!u) throw refuse('no active account for this identity');
  if (!u.sso_subject) {
    await pool.query('select link_sso($1, $2)', [u.id, claims.sub]);
    // Two identities with this email signing in at once: only the one that was linked gets in.
    if ((await one(pool, 'select sso_subject from users where id = $1', [u.id]))?.sso_subject !== claims.sub) throw refuse('this account was just linked to another identity');
  }
  return openSession(u.id, 'SSO_LOGIN');
}
