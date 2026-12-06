import { AppError } from './errors.ts';

const seen = new Map<string, number[]>();

// ponytail: per process and in memory. Behind several servers, move this to the gateway or a shared store.
/** Allows `max` calls per minute for each key. */
export function limit(key: string, max: number, now = Date.now()) {
  const recent = (seen.get(key) ?? []).filter((t) => t > now - 60_000);
  if (recent.length >= max) throw new AppError(429, 'Too many requests. Wait a minute and try again.');
  recent.push(now);
  seen.set(key, recent);
  if (seen.size > 5000) for (const [k, t] of seen) if (t[t.length - 1] < now - 60_000) seen.delete(k);
}
