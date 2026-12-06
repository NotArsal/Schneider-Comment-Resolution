// Background jobs in their own process (15.3, ADR-003): npm run worker. Set WORKER=off for the web servers then.
// JOB_KINDS limits what this worker does, for example JOB_KINDS=INGEST_REFERENCE for a machine that only reads documents.
import { startRelay, startWorker } from '../lib/jobs.ts';
import { startMonitor } from '../lib/monitor.ts';

const worker = startWorker();
startRelay();
startMonitor(true, false);
console.log(`[worker] started${process.env.JOB_KINDS ? ` for ${process.env.JOB_KINDS}` : ''}`);
const alive = setInterval(() => {}, 60_000);
const stop = async () => {
  clearInterval(alive);
  await worker.stop(); // the job in progress is finished first
  process.exit(0);
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
