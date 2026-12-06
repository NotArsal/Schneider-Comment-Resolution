// Next.js side of the session: cookies, current user, and turning service errors into pages.
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { SESSION_COOKIE, userForToken, type User } from './auth.ts';
import { AppError } from './errors.ts';

export const currentUser = cache(async (): Promise<User | undefined> => userForToken((await cookies()).get(SESSION_COOKIE)?.value));

export async function requireUser(): Promise<User> {
  return (await currentUser()) ?? redirect('/login');
}

/** Pages show "not found" for anything the user may not see, so a page never confirms that a record exists. */
export async function orNotFound<T>(work: Promise<T>): Promise<T> {
  try { return await work; } catch (e) {
    if (e instanceof AppError && (e.status === 404 || e.status === 403)) notFound();
    throw e;
  }
}

// ponytail: Next.js writes the caller's address into X-Forwarded-For only when the request brings none, so without a proxy of our own the
// header says what the caller chose. Then nobody's address is known, and all callers share one sign-in limit (the per-account lock stays).
/** Each trusted proxy adds one address at the end; what comes before them, the caller may have made up. No proxy: the header is not believed. */
export const clientIp = async () => {
  const proxies = Number(process.env.TRUSTED_PROXIES) || 0;
  if (!proxies) return 'direct';
  const list = (await headers()).get('x-forwarded-for')?.split(',') ?? [];
  return list.at(-proxies)?.trim().slice(0, 60) || 'direct';
};
