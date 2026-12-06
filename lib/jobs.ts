// Background jobs (13.1): queued in the same transaction as the change that needs them, retried with growing delays,
// and moved to a dead-letter state after the last try. With EVENT_BUS and JOB_QUEUE_URL the rows travel by EventBridge and SQS (lib/queue.ts).
import { aiFailed, answerAi } from './ai.ts';
import { one, pool, q, tx, vec, type Db, type Row } from './db.ts';
import { AppError } from './errors.ts';
import { audit, need } from './access.ts';
import type { Ctx, User } from './auth.ts';
import { EMBEDDING_MODEL, embedOne, embeddingsReady } from './embeddings.ts';
import { edmsOn, runEdms } from './edms.ts';
import { exportFailed, expireExports, makeExport } from './exports.ts';
import { storePending } from './files.ts';
import { escalateOverdue, sendReminders } from './notify.ts';
import { governanceTasks } from './governance.ts';
import { consumes, deadLetter, publishes, receive, relay } from './queue.ts';
import { ingest, ingestFailed } from './references.ts';
import { id, type Input } from './validate.ts';

export type JobKind = 'EMBED_COMMENT' | 'EMBED_KNOWLEDGE' | 'INGEST_REFERENCE' | 'STORE_FILE' | 'AI_REQUEST' | 'EXPORT';
export const MAX_ATTEMPTS = 8; // with doubling delays, about 40 minutes

export async function enqueue(db: Db, ctx: Ctx, kind: JobKind, targetId: number) {
  await db.query('insert into jobs (kind, target_id, created_by) values ($1, $2, $3)', [kind, targetId, ctx.user.id]);
}

/** As the platform: search by meaning must not depend on whether the person who wrote the text still has access. */
async function embedRow(kind: 'EMBED_COMMENT' | 'EMBED_KNOWLEDGE', rowId: number) {
  const body = (await one(pool, 'select text_to_embed($1, $2) as body', [kind, rowId]))!.body;
  if (body == null) return; // done already, or removed or retired since
  const v = await embedOne(body);
  if (!v) throw new Error('the embedding model is not available');
  await pool.query('select save_embedding($1, $2, $3::vector, $4)', [kind, rowId, vec(v), EMBEDDING_MODEL]);
}

const HANDLERS: Record<JobKind, (user: { id: number }, target: number) => Promise<void>> = {
  EMBED_COMMENT: (_user, target) => embedRow('EMBED_COMMENT', target),
  EMBED_KNOWLEDGE: (_user, target) => embedRow('EMBED_KNOWLEDGE', target),
  INGEST_REFERENCE: ingest,
  STORE_FILE: storePending,
  AI_REQUEST: answerAi,
  EXPORT: makeExport,
};

/** Tells whoever waits for it that a job will not be done. */
async function givenUp(job: Row, why: string, refused = false) {
  if (!refused) await deadLetter(job as { id: number; kind: string });
  if (job.kind === 'INGEST_REFERENCE') await ingestFailed(job.target_id, why, refused);
  else if (job.kind === 'AI_REQUEST') await aiFailed(job.target_id, 'The assistant could not answer. Try again.');
  else if (job.kind === 'EXPORT') await exportFailed(job.target_id, refused ? why : 'The file could not be made. Try again.');
}

/** Runs one due job, of these kinds only when given, or the one with this number. Several servers can call this at once: each job is claimed by exactly one of them. */
let settled = 0;
export async function runNextJob(kinds: string[] | null = null, only: number | null = null): Promise<Row | null> {
  // A server that stopped between giving a job up and saying so left its request waiting: said here, once a minute.
  if (Date.now() - settled > 60_000) { settled = Date.now(); await pool.query('select settle_dead_jobs()'); }
  // A job whose server stopped on its last try is not tried again.
  for (const j of await q(pool, `update jobs set status = 'DEAD', last_error = coalesce(last_error, 'it stopped before finishing') where status = 'RUNNING'
      and started_at < now() - interval '10 minutes' and attempts >= $1 returning id, kind, target_id, created_by`, [MAX_ATTEMPTS])) await givenUp(j, 'it stopped before finishing');
  const job = await one(pool, `update jobs set status = 'RUNNING', attempts = attempts + 1, started_at = now() where id = (
      select id from jobs where ((status = 'QUEUED' and run_at <= now()) or (status = 'RUNNING' and started_at < now() - interval '10 minutes')) and ($1::text[] is null or kind = any($1)) and ($2::int is null or id = $2)
      order by run_at limit 1 for update skip locked) returning *`, [kinds, only]);
  if (!job) return null;
  const user = { id: job.created_by as number }; // with this person's access, never more
  held.set(job.id, job.attempts);
  // started_at says the job is alive: renewed each minute, so a job that runs long is not taken for lost and started again elsewhere.
  const beat = setInterval(() => void pool.query(`update jobs set started_at = now() where id = $1 and status = 'RUNNING' and attempts = $2`, [job.id, job.attempts])
    .catch((e: unknown) => console.warn('[jobs] heartbeat:', e instanceof Error ? e.message : e)), 60_000);
  try {
    await HANDLERS[job.kind as JobKind](user, job.target_id);
    // Only if no other server took the job over in the meantime.
    await pool.query(`update jobs set status = 'DONE', last_error = null where id = $1 and status = 'RUNNING' and attempts = $2`, [job.id, job.attempts]);
    return { ...job, status: 'DONE' };
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    // A refusal (bad file, no access) will not get better by trying again: it is the job's answer, so the job is done and no alert opens.
    if (e instanceof AppError && e.status < 500) {
      await givenUp(job, why, true);
      await pool.query(`update jobs set status = 'DONE', last_error = $2 where id = $1 and status = 'RUNNING' and attempts = $3`, [job.id, why, job.attempts]);
      console.warn(`[jobs] ${job.kind} ${job.target_id} refused: ${why}`);
      return { ...job, status: 'DONE', last_error: why };
    }
    // A service that is down may come back.
    const dead = job.attempts >= (job.kind === 'AI_REQUEST' ? 3 : MAX_ATTEMPTS); // somebody is waiting for an answer, not for forty minutes
    const mine = await pool.query(`update jobs set status = $2, last_error = $3, sent_at = null, run_at = now() + make_interval(secs => $4) where id = $1 and status = 'RUNNING' and attempts = $5`, [job.id, dead ? 'DEAD' : 'QUEUED', why, 5 * 2 ** job.attempts, job.attempts]);
    if (dead && mine.rowCount) await givenUp(job, why);
    console.warn(`[jobs] ${job.kind} ${job.target_id} ${dead ? 'failed for good' : 'will be retried'}: ${why}`);
    return { ...job, status: dead ? 'DEAD' : 'QUEUED', last_error: why };
  } finally {
    clearInterval(beat);
    held.delete(job.id);
  }
}

/** The jobs this process is running, with the try each is on. */
const held = new Map<number, number>();

/** Hands back what this process is running, for another server to take at once instead of after ten minutes. The try is kept:
 *  the next server's claim counts on from it, so an answer that still comes from here changes nothing. */
export async function releaseJobs() {
  if (!held.size) return;
  await pool.query(`update jobs j set status = 'QUEUED', run_at = now(), sent_at = null from unnest($1::int[], $2::int[]) h(id, attempts)
    where j.id = h.id and j.status = 'RUNNING' and j.attempts = h.attempts`, [[...held.keys()], [...held.values()]]);
}

/** Work by the clock instead of by a job; a worker with JOB_KINDS does only what is named there. */
const TASKS = ['AUDIT', 'EDMS'] as const;
export const WORK: string[] = [...Object.keys(HANDLERS), ...TASKS];

const LANES: { kinds: JobKind[]; size: number }[] = [
  { kinds: ['AI_REQUEST'], size: Math.max(1, Math.min(20, Number(process.env.AI_WORKERS) || 4)) },
  { kinds: ['EMBED_COMMENT', 'EMBED_KNOWLEDGE', 'STORE_FILE'], size: 1 },
  { kinds: ['INGEST_REFERENCE', 'EXPORT'], size: 1 },
];

type Worker = { stop: () => Promise<void>; release: () => Promise<void> };
const g = globalThis as typeof globalThis & { ecpWorker?: Worker };

/** Started once per process: by instrumentation.ts in a web server, or by scripts/worker.ts on its own. */
export function startWorker(): Worker {
  if (g.ecpWorker) return g.ecpWorker;
  void embeddingsReady(); // load the model now, so the first job is not slow
  const kinds = process.env.JOB_KINDS ? process.env.JOB_KINDS.split(',').map((k) => k.trim()) : null;
  const odd = kinds?.filter((k) => !WORK.includes(k));
  if (odd?.length) throw new Error(`JOB_KINDS has unknown kinds: ${odd.join(', ')}. Known: ${WORK.join(', ')}.`);
  const does = (task: (typeof TASKS)[number]) => !kinds || kinds.includes(task);
  let stopped = false;
  const running: (() => Promise<unknown>)[] = [];
  // In lanes, so that a long document never holds up someone who waits for an answer.
  // With a queue, the queue decides what arrives here and the same number of hands take it.
  LANES.forEach(({ kinds: lane, size }, n) => {
    const mine = lane.filter((k) => !kinds || kinds.includes(k));
    if (!mine.length) return;
    for (let i = 0; i < size; i++) {
      let current: Promise<unknown> = Promise.resolve();
      const loop = async () => {
        if (stopped) return;
        const job = (consumes() ? receive((jobId) => runNextJob(null, jobId)) : runNextJob(mine)).catch((e: unknown) => { console.warn('[jobs] worker:', e instanceof Error ? e.message : e); return null; });
        current = job;
        const done = await job;
        setTimeout(loop, done ? 50 : done === false ? 0 : n === 0 ? 1000 : 2000).unref(); // false: it already waited at the queue
      };
      running.push(() => current);
      setTimeout(loop, 1000 + i * 250).unref(); // apart from each other: the next free one looks soon
    }
  });
  // Every worker may try: what was sent or escalated once is never sent again.
  const remind = () => void sendReminders().then(escalateOverdue).catch((e: unknown) => console.warn('[reminders]', e instanceof Error ? e.message : e));
  setTimeout(remind, 5000).unref();
  setInterval(remind, 3_600_000).unref();
  if (does('AUDIT')) {
    const govern = () => void governanceTasks().then(expireExports).catch((e: unknown) => console.warn('[governance]', e instanceof Error ? e.message : e));
    setTimeout(govern, 15_000).unref();
    setInterval(govern, 3_600_000).unref();
  }
  if (does('EDMS') && edmsOn()) {
    let busy = false;
    const sync = () => { if (busy || stopped) return; busy = true; void runEdms().catch((e: unknown) => console.warn('[edms]', e instanceof Error ? e.message : e)).finally(() => { busy = false; }); };
    setTimeout(sync, 10_000).unref();
    setInterval(sync, 60_000).unref();
  }
  return (g.ecpWorker = {
    stop: async () => { stopped = true; await Promise.all(running.map((r) => r())); }, // finishes the jobs in hand
    release: async () => { stopped = true; await releaseJobs(); }, // hands them back
  });
}

/** In a web server, whose stop Next.js handles: told to stop, Next.js finishes the open requests and exits, and the jobs in hand go back
 *  at once for another server to take. scripts/worker.ts finishes them instead.
 *  ponytail: Next.js offers no hook to wait for this. Should the process end first, those jobs are taken again after ten minutes. */
export function releaseOnStop(worker: Worker) {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void worker.release().catch((e: unknown) => console.warn('[jobs] release:', e instanceof Error ? e.message : e)));
}

const r = globalThis as typeof globalThis & { ecpRelay?: boolean };
/** Every process that writes jobs or runs them hands them over; each row is sent by one of them. */
export function startRelay() {
  if (!publishes() || r.ecpRelay) return;
  r.ecpRelay = true;
  const loop = async () => {
    const n = await relay().catch((e: unknown) => { console.warn('[queue] relay:', e instanceof Error ? e.message : e); return 0; });
    setTimeout(loop, n ? 100 : 1000).unref();
  };
  setTimeout(loop, 1000).unref();
}

// ---- Status page

export async function deadJobs(user: User) {
  need(user, 'system.view', undefined, 'view background jobs');
  return q(pool, `select id, kind, target_id, attempts, last_error, created_at from jobs where status = 'DEAD' order by id desc limit 50`);
}

export async function retryJob(ctx: Ctx, i: Input) {
  need(ctx.user, 'system.view', undefined, 'retry background jobs');
  const jobId = id(i, 'id', 'job');
  // What waits for the job was told it failed: it waits again, or the job would find nothing to do. Only while the job is still given up.
  await pool.query(`update ai_requests r set status = 'QUEUED', error = null, error_status = null, finished_at = null from jobs j
    where j.id = $1 and j.status = 'DEAD' and j.kind = 'AI_REQUEST' and r.id = j.target_id and r.status = 'FAILED'`, [jobId])
    .catch((e: { code?: string }) => { if (e.code !== '23505') throw e; }); // the same question was asked again meanwhile
  await pool.query(`update exports x set status = 'QUEUED', error = null from jobs j where j.id = $1 and j.status = 'DEAD' and j.kind = 'EXPORT' and x.id = j.target_id and x.status = 'FAILED'`, [jobId]);
  return tx(ctx.user, async (db) => {
    const j = await one(db, `update jobs set status = 'QUEUED', attempts = 0, run_at = now(), last_error = null, sent_at = null where id = $1 and status = 'DEAD' returning kind, target_id`, [jobId]);
    if (!j) throw new AppError(409, 'This job is not waiting for a retry.');
    await audit(db, ctx, { project: null, entity: 'job', id: jobId, action: 'RETRY', new: j });
    return { ok: true };
  });
}
