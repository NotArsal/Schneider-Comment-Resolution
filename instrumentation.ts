// Runs once when the server starts.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const [{ releaseOnStop, startRelay, startWorker }, { startMonitor }, { embeddingsReady }] = await Promise.all([import('./lib/jobs.ts'), import('./lib/monitor.ts'), import('./lib/embeddings.ts')]);
  const jobs = process.env.WORKER !== 'off'; // off when scripts/worker.ts runs them in their own process
  startRelay();
  if (jobs) releaseOnStop(startWorker());
  else void embeddingsReady(); // searching still needs the model here
  startMonitor(jobs);
}
