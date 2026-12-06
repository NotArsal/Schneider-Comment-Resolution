// Text generation behind one function. Providers: Amazon Bedrock, Groq, Claude, or none. Every failure is a value, never an
// exception, so callers always fall back to the offline assistant (13.3: AI failure is not platform failure).
import Anthropic from '@anthropic-ai/sdk';
import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { pool } from './db.ts';
import { redact } from './text.ts';

export type Reply<T> = { out: T; model: string; ms: number } | { error: string; ms: number };
type Stats = { calls: number; failures: number; totalMs: number; lastError: string | null; inARow: number; openUntil: number };

const g = globalThis as typeof globalThis & { ecpLlm?: Stats };
const stats: Stats = (g.ecpLlm ??= { calls: 0, failures: 0, totalMs: 0, lastError: null, inARow: 0, openUntil: 0 });

const TIMEOUT = 12_000; // drafts normally take 1 to 2 seconds; past this, the offline draft is the better answer
const BREAK_AFTER = 3; // failures in a row
const BREAK_FOR = 60_000;

type Provider = { name: 'bedrock' | 'groq' | 'claude'; model: string };
export const PROVIDER_NAMES: Record<Provider['name'], string> = { bedrock: 'Amazon Bedrock', groq: 'Groq', claude: 'Claude' };

/** Bedrock has no key here: the task's own AWS role opens it, and the model or inference profile is the one the organization approved. */
export function provider(): Provider | null {
  const want = process.env.AI_PROVIDER || (process.env.BEDROCK_MODEL ? 'bedrock' : process.env.GROQ_API_KEY ? 'groq' : 'claude');
  if (want === 'bedrock' && process.env.BEDROCK_MODEL) return { name: 'bedrock', model: process.env.BEDROCK_MODEL };
  if (want === 'groq' && process.env.GROQ_API_KEY) return { name: 'groq', model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b' };
  if (want === 'claude' && process.env.ANTHROPIC_API_KEY) return { name: 'claude', model: process.env.AI_MODEL || 'claude-opus-5-5' };
  return null;
}

/** Each call, in the database for 30 days, so that the figures of 16.1 are those of every server and survive a restart. Never stops the call. */
const record = (ms: number, error: string | null) => void pool.query('insert into llm_calls (ms, ok, error) values ($1, $2, $3)', [ms, error === null, error])
  .catch((e: unknown) => console.warn('[llm] not counted:', e instanceof Error ? e.message : e));

/** This server since it started: whether it pauses, for the alert. The status page shows the database figures (lib/monitor.ts). */
export const llmHealth = () => ({
  provider: provider(), calls: stats.calls, failures: stats.failures, averageMs: stats.calls ? Math.round(stats.totalMs / stats.calls) : null,
  lastError: stats.lastError, paused: stats.openUntil > Date.now(),
});

async function post(body: unknown, timeout: number): Promise<Response> {
  const send = () => fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST', signal: AbortSignal.timeout(timeout), body: JSON.stringify(body),
    headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
  });
  const r = await send();
  const wait = Number(r.headers.get('retry-after') ?? 1);
  if ((r.status === 429 || r.status >= 500) && wait * 1000 < timeout / 2) {
    await new Promise((done) => setTimeout(done, wait * 1000));
    return send();
  }
  return r;
}

async function groq<T>(model: string, system: string, data: string, schema: object, timeout: number): Promise<{ out: T; model: string }> {
  const r = await post({
    model, reasoning_effort: 'low', max_completion_tokens: 3000,
    messages: [{ role: 'system', content: system }, { role: 'user', content: data }],
    response_format: { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema } },
  }, timeout);
  if (!r.ok) throw new Error(r.status === 429 ? 'the rate limit was reached' : r.status === 401 ? 'the API key was refused' : `it returned an error (${r.status})`);
  const c = ((await r.json()) as { model: string; choices: { finish_reason: string; message: { content: string } }[] });
  if (c.choices[0]?.finish_reason !== 'stop') throw new Error(`it stopped early (${c.choices[0]?.finish_reason})`);
  return { out: JSON.parse(c.choices[0].message.content) as T, model: `groq ${c.model}` };
}

async function claude<T>(model: string, system: string, data: string, schema: Record<string, unknown>, timeout: number): Promise<{ out: T; model: string }> {
  const r = await new Anthropic({ timeout, maxRetries: 1 }).beta.messages.create({
    model, max_tokens: 16000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema } }, system, messages: [{ role: 'user', content: data }],
  });
  if (r.stop_reason !== 'end_turn') throw new Error(`it stopped early (${r.stop_reason})`);
  const text = r.content.find((b) => b.type === 'text');
  if (!text) throw new Error('it returned no text');
  return { out: JSON.parse(text.text) as T, model: r.model };
}

let runtime: Promise<BedrockRuntimeClient> | undefined;
async function bedrock<T>(model: string, system: string, data: string, schema: Record<string, unknown>, timeout: number): Promise<{ out: T; model: string }> {
  const { BedrockRuntimeClient, ConverseCommand } = await import('@aws-sdk/client-bedrock-runtime');
  runtime ??= Promise.resolve(new BedrockRuntimeClient({ region: process.env.BEDROCK_REGION || process.env.AWS_REGION || 'eu-west-1', maxAttempts: 2, ...(process.env.BEDROCK_ENDPOINT ? { endpoint: process.env.BEDROCK_ENDPOINT } : {}) }));
  const r = await (await runtime).send(new ConverseCommand({
    modelId: model, system: [{ text: system }], messages: [{ role: 'user', content: [{ text: data }] }], inferenceConfig: { maxTokens: 4000 },
    outputConfig: { textFormat: { type: 'json_schema', structure: { jsonSchema: { name: 'reply', schema: JSON.stringify(schema) } } } },
  }), { abortSignal: AbortSignal.timeout(timeout) });
  if (r.stopReason !== 'end_turn') throw new Error(`it stopped early (${r.stopReason})`);
  const text = r.output?.message?.content?.find((b) => b.text !== undefined)?.text;
  if (!text) throw new Error('it returned no text');
  return { out: JSON.parse(text) as T, model: `bedrock ${model}` };
}

const AWS_ERRORS: Record<string, string> = { ThrottlingException: 'the rate limit was reached', AccessDeniedException: 'access to the model was refused', ModelTimeoutException: 'it timed out', ResourceNotFoundException: 'the model does not exist in this region' };
const explain = (e: unknown) =>
  e instanceof Error && Object.hasOwn(AWS_ERRORS, e.name) ? AWS_ERRORS[e.name] :
  e instanceof Anthropic.RateLimitError ? 'the rate limit was reached'
  : e instanceof Anthropic.AuthenticationError ? 'the API key was refused'
  : e instanceof Anthropic.APIError ? 'it returned an error'
  : e instanceof SyntaxError ? 'its answer could not be read'
  : e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'it timed out'
  : e instanceof TypeError ? 'it could not be reached'
  : e instanceof Error ? e.message : 'it failed';

/** Asks the model for JSON matching `schema`. `data` is sent as data, with emails and phone numbers removed. */
export async function generate<T>(system: string, data: unknown, schema: Record<string, unknown>, opts: { groqModel?: string; timeout?: number } = {}): Promise<Reply<T>> {
  const p = provider();
  if (!p) return { error: 'no provider is configured', ms: 0 };
  if (stats.openUntil > Date.now()) return { error: 'it has been failing, so it is paused for a minute', ms: 0 };
  const started = Date.now();
  stats.calls++;
  try {
    const r = await (p.name === 'bedrock' ? bedrock<T> : p.name === 'groq' ? groq<T> : claude<T>)(p.name === 'groq' ? opts.groqModel ?? p.model : p.model, system, redact(JSON.stringify(data)), schema, opts.timeout ?? TIMEOUT);
    stats.inARow = 0;
    record(Date.now() - started, null);
    return { ...r, ms: Date.now() - started };
  } catch (e) {
    const error = explain(e);
    stats.failures++;
    stats.lastError = error;
    // A caller that chose a shorter wait than usual timing out says nothing about the provider's health.
    const impatient = error === 'it timed out' && (opts.timeout ?? TIMEOUT) < TIMEOUT;
    if (!impatient && ++stats.inARow >= BREAK_AFTER) { stats.openUntil = Date.now() + BREAK_FOR; stats.inARow = 0; }
    console.warn('[llm]', p.name, error);
    record(Date.now() - started, error);
    return { error, ms: Date.now() - started };
  } finally {
    stats.totalMs += Date.now() - started;
  }
}

/** Second opinion on prompt injection (10.4). Null when the detector cannot be asked: the local patterns still apply. */
export async function injectionScore(text: string): Promise<number | null> {
  if (provider()?.name !== 'groq' || stats.openUntil > Date.now()) return null;
  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(3000), headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'meta-llama/llama-prompt-guard-2-86m', messages: [{ role: 'user', content: redact(text).slice(0, 1500) }] }),
    });
    const score = r.ok ? Number(((await r.json()) as { choices: { message: { content: string } }[] }).choices[0].message.content) : NaN;
    return Number.isFinite(score) ? score : null;
  } catch {
    return null;
  }
}
