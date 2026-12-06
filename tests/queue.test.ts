// Jobs over EventBridge and SQS (13.1), and Bedrock (5.3), against a pretend AWS on this computer.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as http2 } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { as, at, dbo, one, start, stop } from './harness.ts';

const C = await import('../lib/comments.ts');
const A = await import('../lib/ai.ts');
const J = await import('../lib/jobs.ts');
const Q = await import('../lib/queue.ts');
const L = await import('../lib/llm.ts');

type Message = { id: string; body: string; hidden: boolean };
const aws = { queue: [] as Message[], dlq: [] as string[], events: [] as any[], down: false, refuse: false, bedrock: [] as any[], answer: null as null | (() => [number, unknown, string?]) };
const read = async (r: IncomingMessage) => { let s = ''; for await (const c of r) s += c; return s; };
const answer = async (req: IncomingMessage, res: ServerResponse) => {
  const body = await read(req), target = String(req.headers['x-amz-target'] ?? ''), b = body ? JSON.parse(body) : {};
  const reply = (status: number, v: unknown, type?: string) => { res.writeHead(status, { 'Content-Type': 'application/x-amz-json-1.0', ...(type ? { 'x-amzn-errortype': type } : {}) }); res.end(JSON.stringify(v)); };
  if (aws.down) return reply(503, { __type: 'ServiceUnavailable' });
  if (req.url!.startsWith('/model/')) { aws.bedrock.push({ url: decodeURIComponent(req.url!), ...b }); const [s, v, t] = aws.answer!(); return reply(s, v, t); }
  if (target.endsWith('PutEvents')) {
    if (aws.refuse) return reply(200, { FailedEntryCount: b.Entries.length, Entries: b.Entries.map(() => ({ ErrorCode: 'InternalFailure' })) });
    for (const e of b.Entries) { aws.events.push(e); aws.queue.push({ id: randomUUID(), hidden: false, body: JSON.stringify({ source: e.Source, 'detail-type': e.DetailType, detail: JSON.parse(e.Detail) }) }); }
    return reply(200, { FailedEntryCount: 0, Entries: b.Entries.map(() => ({ EventId: randomUUID() })) });
  }
  if (target.endsWith('ReceiveMessage')) {
    const m = aws.queue.find((x) => !x.hidden);
    if (m) m.hidden = true;
    return reply(200, m ? { Messages: [{ MessageId: m.id, ReceiptHandle: m.id, Body: m.body, MD5OfBody: createHash('md5').update(m.body).digest('hex') }] } : {});
  }
  if (target.endsWith('DeleteMessage')) { aws.queue = aws.queue.filter((x) => x.id !== b.ReceiptHandle); return reply(200, {}); }
  if (target.endsWith('SendMessage')) { aws.dlq.push(b.MessageBody); return reply(200, { MessageId: '1', MD5OfMessageBody: createHash('md5').update(b.MessageBody).digest('hex') }); }
  reply(400, { __type: 'Unknown' });
};
const server = createServer(answer), server2 = http2(answer as never); // the Bedrock client speaks HTTP/2

before(async () => {
  await start();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  await new Promise<void>((done) => server2.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, url2 = `http://127.0.0.1:${(server2.address() as AddressInfo).port}`;
  Object.assign(process.env, { AWS_TEST_ENDPOINT: url, BEDROCK_ENDPOINT: url2, AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', EVENT_BUS: 'ecp', JOB_QUEUE_URL: `${url}/1/jobs`, JOB_DLQ_URL: `${url}/1/dlq` });
});
after(async () => { for (const k of ['EVENT_BUS', 'JOB_QUEUE_URL', 'JOB_DLQ_URL', 'BEDROCK_MODEL']) process.env[k] = ''; server.close(); server.closeAllConnections(); server2.close(); await stop(); });

const create = async () => (await C.createComment(as.reviewer, { revisionId: at.revB, text: `The relay setting is missing ${Math.random().toString(36).slice(2)}`, discipline: 'Electrical', confirmDuplicate: true })).id as number;
const job = (target: number) => one(dbo, `select * from jobs where kind = 'AI_REQUEST' and target_id = $1`, [target]);
const take = () => Q.receive((id) => J.runNextJob(null, id), 0);

test('a job travels by event and queue, once, and its message says only which row to look at', async () => {
  const r = await A.requestAi(as.engineer, await create(), { kind: 'SIMILAR' });
  assert.equal(await Q.relay(), 1);
  assert.equal(await Q.relay(), 0, 'not twice');
  const e = aws.events.at(-1);
  assert.deepEqual([e.EventBusName, e.Source, e.DetailType, e.Detail], ['ecp', 'ecp.jobs', 'AI_REQUEST', JSON.stringify({ job: (await job(r))!.id })]);
  aws.queue.push({ ...aws.queue[0], id: 'again' }); // delivered twice
  assert.equal(await take(), true);
  assert.equal(await take(), true);
  assert.equal(await take(), false);
  assert.deepEqual([(await job(r))!.status, (await job(r))!.attempts], ['DONE', 1]);
  assert.equal(aws.queue.length, 0);
});

test('AWS down or refusing: the work waits, the platform works on, and nothing is lost', async () => {
  const ids: number[] = [];
  for (let i = 0; i < 12; i++) ids.push(await A.requestAi(as.engineer, await create(), { kind: 'SIMILAR' }));
  aws.down = true;
  assert.equal(await Q.relay(), 0);
  await assert.rejects(take());
  aws.down = false;
  aws.refuse = true;
  assert.equal(await Q.relay(), 0);
  aws.refuse = false;
  assert.equal(await Q.relay(), 12);
  aws.queue = []; // the queue is lost
  assert.equal(await Q.relay(), 0);
  await dbo.query(`update jobs set sent_at = now() - interval '16 minutes' where status = 'QUEUED'`);
  assert.equal(await Q.relay(), 12, 'sent again after a quarter of an hour');
  while (await take());
  for (const r of ids) assert.equal((await job(r))!.status, 'DONE');
});

test('a failing job is tried again by the table, then goes to the dead letters', async () => {
  const r = await A.requestAi(as.engineer, await create(), { kind: 'SIMILAR' });
  await dbo.query('alter table ai_records rename to ai_records_away');
  try {
    for (let n = 1; n <= 3; n++) {
      assert.equal(await Q.relay(), 1, `try ${n}`);
      await take();
      assert.equal(await Q.relay(), 0, 'not before its time');
      await dbo.query(`update jobs set run_at = now() where status = 'QUEUED'`);
    }
  } finally { await dbo.query('alter table ai_records_away rename to ai_records'); }
  const j = (await job(r))!;
  assert.deepEqual([j.status, j.attempts], ['DEAD', 3]);
  assert.deepEqual(aws.dlq.map((x) => JSON.parse(x)), [{ job: j.id, kind: 'AI_REQUEST' }]);
  assert.equal(await Q.relay(), 0);
  await J.retryJob(as.admin, { id: j.id });
  assert.equal(await Q.relay(), 1);
  await take();
});

test('a worker that died halfway: its job is sent again, and strange messages run nothing', async () => {
  const r = await A.requestAi(as.engineer, await create(), { kind: 'SIMILAR' });
  await Q.relay();
  await dbo.query(`update jobs set status = 'RUNNING', attempts = 1, started_at = now() where kind = 'AI_REQUEST' and target_id = $1`, [r]);
  await take(); // somebody else has it: nothing happens, the message goes
  assert.equal((await job(r))!.status, 'RUNNING');
  await dbo.query(`update jobs set started_at = now() - interval '11 minutes', sent_at = now() - interval '16 minutes' where id = $1`, [(await job(r))!.id]);
  assert.equal(await Q.relay(), 1);
  await take();
  assert.equal((await job(r))!.status, 'DONE');
  for (const body of ['', 'null', '{}', '{"detail":{"job":"1; drop table jobs"}}', '{"detail":{"job":-1}}', '{"detail":{"job":1.5}}']) assert.equal(Q.jobId(body), null, body);
  aws.queue.push({ id: 'odd', hidden: false, body: 'hello' });
  assert.equal(await take(), true);
  assert.equal(aws.queue.length, 1, 'left for the dead letters');
  aws.queue = [];
});

test('Bedrock: the approved model answers in the asked form; what it gets is redacted; failures fall back', async () => {
  process.env.BEDROCK_MODEL = 'eu.example.approved-model-v1:0';
  assert.deepEqual(L.provider(), { name: 'bedrock', model: 'eu.example.approved-model-v1:0' });
  const schema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false };
  const say = (text: string, stopReason = 'end_turn') => () => [200, { output: { message: { role: 'assistant', content: [{ text }] } }, stopReason, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, metrics: { latencyMs: 1 } }] as [number, unknown];
  aws.answer = say('{"text":"Use 40 kA"}');
  const ok = await L.generate<{ text: string }>('You are careful.', { body: 'Ask jane@example.com about it' }, schema);
  assert.ok('out' in ok);
  assert.deepEqual([ok.out.text, ok.model], ['Use 40 kA', 'bedrock eu.example.approved-model-v1:0']);
  const sent = aws.bedrock.at(-1);
  assert.match(sent.url, /eu\.example\.approved-model-v1:0\/converse$/);
  assert.equal(sent.system[0].text, 'You are careful.');
  assert.ok(!JSON.stringify(sent).includes('jane@example.com'));
  assert.deepEqual(JSON.parse(sent.outputConfig.textFormat.structure.jsonSchema.schema), schema);
  for (const [answer, why] of [[say('not json'), /could not be read/], [say('{}', 'max_tokens'), /stopped early/]] as const) {
    aws.answer = answer;
    const bad = await L.generate('s', {}, schema);
    assert.ok('error' in bad && why.test(bad.error), JSON.stringify(bad));
  }
  aws.answer = say('{"text":"x"}');
  await L.generate('s', {}, schema); // a good answer in between, so that the model is not paused
  aws.answer = () => [403, { message: 'no' }, 'AccessDeniedException'];
  const denied = await L.generate('s', {}, schema);
  assert.ok('error' in denied && denied.error === 'access to the model was refused');
  // With the model failing, a person still gets a draft.
  const id = await create();
  await C.act(as.reviewer, id, 'ASSIGN', { responsibleId: as.engineer.user.id });
  const out = await A.runAi(as.engineer, id, { kind: 'SUMMARIZE' });
  assert.match((await one(dbo, 'select model from ai_records where id = $1', [out.id]))!.model, /offline|local|extract/i);
  process.env.BEDROCK_MODEL = '';
});

test('on AWS every kind of work has a worker', async () => {
  const { readFileSync } = await import('node:fs');
  const workers = readFileSync('infra/variables.tf', 'utf8').split('variable "').find((v) => v.startsWith('workers"'))!;
  assert.deepEqual([...workers.matchAll(/kinds = \[([^\]]+)\]/g)].flatMap((m) => m[1].match(/[A-Z_]+/g)!).sort(), [...J.WORK].sort());
});
