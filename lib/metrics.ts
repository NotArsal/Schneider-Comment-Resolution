// Figures about this server process for the status page and the alerts (16.1): the last 1000 calls, totals and CPU use.
import { availableParallelism } from 'node:os';

type Call = { at: number; ms: number; status: number };
const g = globalThis as typeof globalThis & { ecpMetrics?: { total: number; errors: number; refused: number; recent: Call[]; cpu: { at: number; used: number; percent: number | null } } };
const used = () => { const c = process.cpuUsage(); return (c.user + c.system) / 1000; };
const m = (g.ecpMetrics ??= { total: 0, errors: 0, refused: 0, recent: [], cpu: { at: performance.now(), used: used(), percent: null } });

export function recordCall(ms: number, status: number) {
  m.total++;
  if (status >= 500) m.errors++;
  else if (status >= 400) m.refused++;
  m.recent.push({ at: Date.now(), ms, status });
  if (m.recent.length > 1000) m.recent.shift();
}

/** `within` limits the percentiles and the error count to the last so many milliseconds. */
export function apiFigures(within = Infinity) {
  const calls = m.recent.filter((c) => c.at > Date.now() - within);
  const sorted = calls.map((c) => c.ms).sort((a, b) => a - b);
  const at = (p: number) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]) : null);
  return { total: m.total, errors: m.errors, refused: m.refused, p50: at(0.5), p95: at(0.95), recent: calls.length, recentErrors: calls.filter((c) => c.status >= 500).length };
}

/** Share of all processors this process used over the last half minute or more. */
export function cpuPercent(): number | null {
  const now = performance.now(), elapsed = now - m.cpu.at;
  if (elapsed >= 30_000) {
    const total = used();
    m.cpu = { at: now, used: total, percent: Math.round(((total - m.cpu.used) / elapsed / availableParallelism()) * 100) };
  }
  return m.cpu.percent;
}
