// Handing jobs to AWS (13.1): EventBridge routes each one to the SQS queue of the worker that does its kind.
// The jobs table stays the transactional outbox and the record: a message only says which row to look at. So a message that comes twice,
// late or never does no harm, and without these settings the workers read the table themselves.
//   EVENT_BUS       the bus this process publishes to
//   JOB_QUEUE_URL   the queue this worker reads
//   JOB_DLQ_URL     where jobs go that failed for good, for the operators
import type { EventBridgeClient } from '@aws-sdk/client-eventbridge';
import type { SQSClient } from '@aws-sdk/client-sqs';
import { pool, q } from './db.ts';

const config = () => ({ region: process.env.AWS_REGION || 'eu-west-1', maxAttempts: 3, ...(process.env.AWS_TEST_ENDPOINT ? { endpoint: process.env.AWS_TEST_ENDPOINT } : {}) });
let events: Promise<EventBridgeClient> | undefined, sqs: Promise<SQSClient> | undefined;
const bus = () => (events ??= import('@aws-sdk/client-eventbridge').then((m) => new m.EventBridgeClient(config())));
const queue = () => (sqs ??= import('@aws-sdk/client-sqs').then((m) => new m.SQSClient(config())));

export const publishes = () => !!process.env.EVENT_BUS;
export const consumes = () => !!process.env.JOB_QUEUE_URL;
export const JOB_SOURCE = 'ecp.jobs';

/** Publishes what is due. A row is marked first, so that two processes never send it at once; when sending fails, the mark is taken back.
 *  A row that was sent and is still waiting after a quarter of an hour is sent again: its message was lost. */
export async function relay(limit = 100): Promise<number> {
  const due = await q<{ id: number; kind: string }>(pool, `update jobs set sent_at = now() where id in (select id from jobs
      where (status = 'QUEUED' and run_at <= now() and (sent_at is null or sent_at < greatest(run_at, now() - interval '15 minutes')))
         or (status = 'RUNNING' and started_at < now() - interval '10 minutes' and (sent_at is null or sent_at < now() - interval '15 minutes'))
      order by run_at limit $1 for update skip locked) returning id, kind`, [limit]);
  const { PutEventsCommand } = await import('@aws-sdk/client-eventbridge');
  let sent = 0;
  for (let i = 0; i < due.length; i += 10) { // the most that one call takes
    const part = due.slice(i, i + 10);
    let failed = part.map((j) => j.id), why = '';
    try {
      const r = await (await bus()).send(new PutEventsCommand({ Entries: part.map((j) => ({ EventBusName: process.env.EVENT_BUS, Source: JOB_SOURCE, DetailType: j.kind, Detail: JSON.stringify({ job: j.id }) })) }));
      failed = part.filter((_, n) => r.Entries?.[n]?.ErrorCode).map((j) => j.id);
      why = r.Entries?.find((e) => e.ErrorCode)?.ErrorCode ?? '';
    } catch (e) { why = e instanceof Error ? e.message : String(e); }
    sent += part.length - failed.length;
    if (failed.length) {
      console.warn(`[queue] ${failed.length} jobs could not be published, they will be tried again: ${why}`);
      await pool.query('update jobs set sent_at = null where id = any($1)', [failed]);
      if (failed.length === part.length) { // nothing gets through, so do not try the rest now
        await pool.query('update jobs set sent_at = null where id = any($1)', [due.slice(i + 10).map((j) => j.id)]);
        break;
      }
    }
  }
  return sent;
}

/** Waits up to `seconds` for one message and runs it. The message is deleted afterwards, also when the job failed: the table knows when to try
 *  again. Only when this process dies halfway does the message come back, and after a few times goes to the queue's own dead letters. */
export async function receive(run: (jobId: number) => Promise<unknown>, seconds = 20): Promise<boolean> {
  const { ReceiveMessageCommand, DeleteMessageCommand } = await import('@aws-sdk/client-sqs');
  const url = process.env.JOB_QUEUE_URL!;
  const m = (await (await queue()).send(new ReceiveMessageCommand({ QueueUrl: url, MaxNumberOfMessages: 1, WaitTimeSeconds: seconds }))).Messages?.[0];
  if (!m) return false;
  const id = jobId(m.Body);
  if (id === null) { console.warn('[queue] a message that is not a job was left for the dead letters'); return true; }
  await run(id);
  await (await queue()).send(new DeleteMessageCommand({ QueueUrl: url, ReceiptHandle: m.ReceiptHandle }));
  return true;
}

/** Anyone who may write to the queue can say "look at job 5", and nothing else. */
export function jobId(body: string | undefined): number | null {
  try {
    const n = (JSON.parse(body ?? '') as { detail?: { job?: unknown } }).detail?.job;
    return Number.isInteger(n) && (n as number) > 0 ? n as number : null;
  } catch { return null; }
}

/** Table 10 and 13.1: failed jobs are routed to a dead-letter queue. Only its number and kind; the reason is on the status page. */
export async function deadLetter(job: { id: number; kind: string }) {
  if (!process.env.JOB_DLQ_URL) return;
  const { SendMessageCommand } = await import('@aws-sdk/client-sqs');
  await (await queue()).send(new SendMessageCommand({ QueueUrl: process.env.JOB_DLQ_URL, MessageBody: JSON.stringify({ job: job.id, kind: job.kind }) }))
    .catch((e: unknown) => console.warn('[queue] the dead-letter queue could not be reached:', e instanceof Error ? e.message : e));
}
