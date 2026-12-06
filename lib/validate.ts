import { AppError } from './errors.ts';

export type Input = Record<string, unknown>;

export function str(i: Input, key: string, opts: { min?: number; max?: number; label?: string } = {}): string {
  const { min = 1, max = 5000, label = key } = opts;
  const v = typeof i[key] === 'string' ? (i[key] as string).trim() : '';
  if (v.length < min) throw new AppError(400, min <= 1 ? `${label} is required.` : `${label} needs at least ${min} characters.`);
  if (v.length > max) throw new AppError(400, `${label} is limited to ${max} characters.`);
  return v;
}

export function optStr(i: Input, key: string, max = 500, label = key): string | null {
  const v = typeof i[key] === 'string' ? (i[key] as string).trim() : '';
  if (v.length > max) throw new AppError(400, `${label} is limited to ${max} characters.`);
  return v || null;
}

export function id(i: Input, key: string, label = key): number {
  const n = Number(i[key]);
  if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw new AppError(400, `Choose a ${label}.`);
  return n;
}

export function optId(i: Input, key: string, label = key): number | null {
  return i[key] === undefined || i[key] === null || i[key] === '' ? null : id(i, key, label);
}

export function oneOf<T extends string>(i: Input, key: string, allowed: readonly T[], label = key): T {
  const v = i[key] as T;
  if (!allowed.includes(v)) throw new AppError(400, `${label} must be one of: ${allowed.join(', ')}.`);
  return v;
}

export function optDate(i: Input, key: string, label = key): string | null {
  const v = optStr(i, key, 10, label);
  if (!v) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(+d) || d.toISOString().slice(0, 10) !== v) {
    throw new AppError(400, `${label} must be a valid date (YYYY-MM-DD).`);
  }
  return v;
}

export const bool = (i: Input, key: string) => i[key] === true || i[key] === 'true' || i[key] === 'on';
