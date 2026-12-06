// Alerts (16.1, 22). Every server process checks itself once a minute; the one that runs background jobs also checks what they share.
// An alert opens once, stays open while the problem lasts, and closes by itself.
import { hostname } from 'node:os';
import { as, one, pool, q } from './db.ts';
import { need } from './access.ts';
import type { User } from './auth.ts';
import { AppError } from './errors.ts';
import { llmHealth } from './llm.ts';
import { apiFigures, cpuPercent } from './metrics.ts';

export type Firing = { kind: string; message: string };
type Counts = { jobs_dead: number; oldest_job_seconds: number; reference_files_failed: number; uploads_waiting: number; connections: number; max_connections: number; backup_hours: number | null; backup_proof_hours?: number | null; backup_proven?: boolean | null;
  audit_unarchived_hours?: number | null; audit_archives_bad?: number; edms_failing?: number };
const TEN_MINUTES = 600_000;
export const BACKUP_LATE = 3; // hours; scripts/backup.sh makes one every 10 minutes
export const PROOF_LATE = 26; // hours; and restores one of them once a day
const SOURCE = `${hostname()} ${process.pid}`;

export const workerCounts = async () => (await one<Counts>(pool, 'select * from worker_counts(), governance_counts(), edms_counts($1)', [process.env.EDMS_USER ?? '']))!;

/** The limits are the ones the proposal names (16.2: API p95 of 2 seconds) or plain signs that something waits or fails. */
export function processAlerts(api = apiFigures(TEN_MINUTES), cpu = cpuPercent(), paused = llmHealth().paused, waiting = pool.waitingCount): Firing[] {
  return [
    api.recent >= 20 && (api.p95 ?? 0) > 2000 && { kind: 'API_SLOW', message: `The API answers slowly: p95 is ${api.p95} ms over the last 10 minutes (target 2000 ms).` },
    api.recentErrors >= 3 && { kind: 'API_ERRORS', message: `${api.recentErrors} API calls failed on the server in the last 10 minutes.` },
    (cpu ?? 0) >= 85 && { kind: 'CPU_HIGH', message: `This server uses ${cpu}% of the processors.` },
    waiting >= 5 && { kind: 'POOL_FULL', message: `${waiting} requests are waiting for a database connection.` },
    paused && { kind: 'LLM_PAUSED', message: 'The language model keeps failing, so the offline assistant is used for now.' },
  ].filter((x): x is Firing => !!x);
}

export function sharedAlerts(c: Counts): Firing[] {
  return [
    c.jobs_dead > 0 && { kind: 'JOBS_FAILED', message: `${c.jobs_dead} background job${c.jobs_dead === 1 ? ' has' : 's have'} failed for good. Try again from the status page.` },
    c.oldest_job_seconds > 300 && { kind: 'JOBS_LATE', message: `The oldest background job is ${Math.round(c.oldest_job_seconds / 60)} minutes late. Check that a worker is running.` },
    c.reference_files_failed > 0 && { kind: 'REFERENCES_FAILED', message: `${c.reference_files_failed} reference document${c.reference_files_failed === 1 ? '' : 's'} could not be read.` },
    c.uploads_waiting > 0 && { kind: 'UPLOADS_WAITING', message: `${c.uploads_waiting} evidence file${c.uploads_waiting === 1 ? ' is' : 's are'} waiting for the file store.` },
    c.connections > 0.8 * c.max_connections && { kind: 'CONNECTIONS_HIGH', message: `${c.connections} of ${c.max_connections} database connections are in use.` },
    (c.backup_hours ?? 0) >= BACKUP_LATE && { kind: 'BACKUP_LATE', message: `The last good backup is ${c.backup_hours} hours old.` }, // silent until there is a first one
    (c.backup_proof_hours ?? 0) >= PROOF_LATE && { kind: 'BACKUP_UNPROVEN', message: `No backup was restored as a test for ${c.backup_proof_hours} hours, so the newer ones are not proven. Read the backup log (runbook 7).` },
    (c.audit_unarchived_hours ?? 0) >= 48 && { kind: 'AUDIT_ARCHIVE_LATE', message: `Audit entries of the last ${c.audit_unarchived_hours} hours are not archived yet. Check that a worker is running and can write the archive.` },
    (c.audit_archives_bad ?? 0) > 0 && { kind: 'AUDIT_ARCHIVE_BAD', message: `${c.audit_archives_bad} audit archive${c.audit_archives_bad === 1 ? ' does' : 's do'} not agree with the audit trail. Open Records and follow runbook 9.` },
    !!process.env.EDMS_URL && (c.edms_failing ?? 0) > 0 && { kind: 'EDMS_FAILING', message: `${c.edms_failing} project${c.edms_failing === 1 ? ' is' : 's are'} not synchronized with the EDMS. Their page says why; runbook 5.` },
  ].filter((x): x is Firing => !!x);
}

/** Opens, refreshes and closes the alerts of one source. Returns the ones that are new. */
export async function syncAlerts(source: string, firing: Firing[]): Promise<Firing[]> {
  const opened: Firing[] = [];
  for (const f of firing) {
    const r = await one(pool, `insert into alerts (source, kind, message) values ($1, $2, $3)
      on conflict (source, kind) where closed_at is null do update set message = excluded.message, last_at = now() returning opened_at = last_at as is_new`, [source, f.kind, f.message]);
    if (r!.is_new) opened.push(f);
  }
  // Also those of a process that is gone: nobody would ever close them.
  await pool.query(`update alerts set closed_at = now() where closed_at is null and ((source = $1 and kind <> all($2)) or last_at < now() - interval '10 minutes')`, [source, firing.map((f) => f.kind)]);
  return opened;
}

async function announce(list: Firing[]) {
  for (const f of list) console.error(`[alert] ${f.kind}: ${f.message}`);
  const url = process.env.ALERT_WEBHOOK_URL; // the operator's own endpoint; it gets these sentences and no engineering data
  if (url && list.length) {
    await fetch(url, { method: 'POST', signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: list.map((f) => f.message).join('\n') }) })
      .catch((e: unknown) => console.warn('[alert] the webhook could not be reached:', e instanceof Error ? e.message : e));
  }
}

const g = globalThis as typeof globalThis & { ecpMonitor?: boolean; ecpDbDown?: boolean };

export async function check(shared: boolean, web = false) {
  try {
    if (web) await beat();
    const opened = await syncAlerts(SOURCE, processAlerts());
    if (shared) opened.push(...(await syncAlerts('shared', sharedAlerts(await workerCounts()))));
    g.ecpDbDown = false;
    await announce(opened);
  } catch (e) {
    // Without the database an alert cannot be saved, only announced, and only once per outage.
    if (!g.ecpDbDown) await announce([{ kind: 'DATABASE', message: `The checks cannot use the database: ${e instanceof Error ? e.message : e}` }]);
    g.ecpDbDown = true;
  }
}

/** Started once per process, by instrumentation.ts or scripts/worker.ts. */
export function startMonitor(shared: boolean, web = true) {
  if (g.ecpMonitor) return;
  g.ecpMonitor = true;
  cpuPercent();
  void check(shared, web);
  setInterval(() => void check(shared, web), 60_000).unref();
}

// ---- The two measures of 17.6 that only the running platform can give

/** A web server is up and reaches the database. Several servers count one minute once. */
export const beat = () => pool.query(`insert into uptime (day) values ((now() at time zone 'utc')::date)
  on conflict (day) do update set minutes = uptime.minutes + 1, last_at = now() where date_trunc('minute', uptime.last_at) < date_trunc('minute', now())`);

/** The share of minutes of the last 30 days with a beat, from the first one. A minute nobody recorded was a minute without the platform. */
// ponytail: seen from inside, so a broken network in front of it goes unnoticed. Add an outside probe of /api/health where that matters.
export async function availability(user: User): Promise<{ percent: number; since: Date; minutes: number } | null> {
  need(user, 'system.view', undefined, 'view availability');
  const r = (await one(as(user), `select sum(minutes)::int as up, min(first_at) as since, (extract(epoch from
      greatest(date_trunc('minute', max(last_at)), date_trunc('minute', now()) - interval '1 minute') - date_trunc('minute', min(first_at))) / 60)::int + 1 as total
    from uptime where day > (now() at time zone 'utc')::date - 30`))!;
  return r.up ? { percent: Math.min(100, Math.floor((r.up / Math.max(1, r.total)) * 10000) / 100), since: r.since, minutes: r.total } : null;
}

export type Ingested = 'EXCEL' | 'PDF' | 'REGISTER' | 'REFERENCE';
export const recordIngestion = (kind: Ingested, outcome: 'READ' | 'REJECTED' | 'FAILED') => pool.query('insert into ingestions (kind, outcome) values ($1, $2)', [kind, outcome])
  .then(() => {}, (e: unknown) => console.warn('[ingestion] not counted:', e instanceof Error ? e.message : e)); // measuring must not break the import

/** A refusal means the file is not valid; anything else means the platform could not take a valid file in. */
export const isRefusal = (e: unknown) => e instanceof AppError && e.status < 500;

/** Counts one file. `last` is the step that takes it in: the check before it counts only what went wrong. */
export async function ingested<T>(kind: Ingested, last: boolean, work: () => Promise<T>): Promise<T> {
  try {
    const out = await work();
    if (last) await recordIngestion(kind, 'READ');
    return out;
  } catch (e) {
    if (!isRefusal(e)) await recordIngestion(kind, 'FAILED');
    else if (!last && (e as AppError).status === 400) await recordIngestion(kind, 'REJECTED');
    throw e;
  }
}

export async function ingestionFigures(user: User): Promise<{ read: number; rejected: number; failed: number; percent: number | null }> {
  need(user, 'system.view', undefined, 'view ingestion figures');
  const r = (await one(as(user), `select count(*) filter (where outcome = 'READ')::int as read, count(*) filter (where outcome = 'REJECTED')::int as rejected, count(*) filter (where outcome = 'FAILED')::int as failed
    from ingestions where at > now() - interval '30 days'`))!;
  return { read: r.read, rejected: r.rejected, failed: r.failed, percent: r.read + r.failed ? Math.floor((r.read / (r.read + r.failed)) * 1000) / 10 : null };
}

// ---- Status page

/** The language model over the last 30 days, of every server and across restarts (16.1). */
export async function llmFigures(user: User) {
  need(user, 'system.view', undefined, 'view the language model figures');
  return (await one<{ calls: number; failures: number; averageMs: number | null; p95Ms: number | null; lastError: string | null }>(as(user), `select count(*)::int as "calls", count(*) filter (where not ok)::int as "failures", round(avg(ms))::int as "averageMs",
    percentile_disc(0.95) within group (order by ms) as "p95Ms", (select error from llm_calls where not ok and at > now() - interval '30 days' order by id desc limit 1) as "lastError"
    from llm_calls where at > now() - interval '30 days'`))!;
}

export async function listAlerts(user: User) {
  need(user, 'system.view', undefined, 'view alerts');
  return q(as(user), `select id, source, kind, message, opened_at, closed_at from alerts where closed_at is null or closed_at > now() - interval '7 days' order by closed_at nulls first, id desc limit 50`);
}
export const openAlerts = async (user: User): Promise<number> => (await one(as(user), 'select count(*)::int as n from alerts where closed_at is null'))!.n;
