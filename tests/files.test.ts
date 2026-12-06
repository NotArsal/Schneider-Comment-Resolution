// Large evidence files (Table 14: 250 MB) pass through in pieces: stored, hashed, screened and scanned without being held in memory.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { after, before, test } from 'node:test';
import { as, at, dbo, fails, one, start, stop } from './harness.ts';

const F = await import('../lib/files.ts');
const C = await import('../lib/comments.ts');
before(start);
after(stop);

const MB = 1024 * 1024;
/** A body that arrives in pieces, as from a browser. `size` is what was announced. */
const body = (name: string, parts: () => Iterable<Uint8Array>, size: number) => ({ name, size, stream: () => (ReadableStream as unknown as { from: (i: Iterable<Uint8Array>) => ReadableStream<Uint8Array> }).from(parts()) });
function* text(mb: number) { const piece = Buffer.alloc(MB, 'a line of text\n'); for (let i = 0; i < mb; i++) yield piece; }
const staged = () => readdirSync(tmpdir()).filter((n) => n.startsWith('ecp-upload-')).length;
const all = Object.keys(F.FILE_TYPES);
const comment = async () => {
  const id = (await C.createComment(as.reviewer, { revisionId: at.revB, text: `Large file ${Math.random().toString(36).slice(2)}`, discipline: 'Electrical', confirmDuplicate: true })).id as number;
  await C.act(as.pm, id, 'ASSIGN', { responsibleId: as.engineer.user.id, dueDate: '2030-01-01' });
  await C.act(as.engineer, id, 'START_REVIEW', {});
  await C.act(as.engineer, id, 'CLASSIFY', { category: 'Electrical', severity: 'MAJOR', priority: 'HIGH' });
  await C.act(as.engineer, id, 'SAVE_RESPONSE', { body: 'The rating will be corrected as per the study.' });
  return id;
};

test('a 200 MB file is stored, hashed and read again, with little memory', async () => {
  const id = await comment(), sha = createHash('sha256');
  for (const p of text(200)) sha.update(p);
  const want = sha.digest('hex');
  global.gc?.();
  const before = process.memoryUsage().rss;
  let peak = before;
  const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
  try { await F.store(body('load-test.txt', () => text(200), 200 * MB), all, (f) => C.addEvidence(as.engineer, id, { evidenceType: 'Calculation' }, f), { canWait: true }); } finally { clearInterval(watch); }
  assert.ok(peak - before < 120 * MB, `memory grew by ${Math.round((peak - before) / MB)} MB`);
  const e = (await one(dbo, 'select id, size, sha256 from evidence where comment_id = $1', [id]))!;
  assert.deepEqual([Number(e.size), e.sha256], [200 * MB, want]);
  const f = await F.evidenceFile(as.engineer.user, await C.getEvidence(as.engineer.user, e.id));
  const back = createHash('sha256');
  for await (const p of f.stream as unknown as AsyncIterable<Uint8Array>) back.update(p);
  assert.deepEqual([f.size, back.digest('hex')], [200 * MB, want]);
  assert.equal(staged(), 0, 'nothing is left in the temporary folder');
});

test('more than was announced, more than is allowed, or an upload that breaks off: nothing is kept', async () => {
  const never = async () => assert.fail('nothing may be saved');
  await fails(413, F.store(body('a.txt', () => text(3), F.MAX_UPLOAD + 1), all, never), /limited to 250 MB/);
  await fails(400, F.store(body('a.txt', () => text(3), 2 * MB), all, never), /not arrive complete/); // longer than it says
  await fails(400, F.store(body('a.txt', () => text(1), 2 * MB), all, never), /not arrive complete/);
  await fails(413, F.store(body('a.txt', () => text(3), 3 * MB), all, never, { max: 2 * MB }), /limited to 2 MB/);
  const broken = { name: 'a.txt', size: 9, stream: () => new ReadableStream<Uint8Array>({ pull(c) { c.error(new Error('gone')); } }) };
  await fails(400, F.store(broken, all, never), /not arrive complete/);
  assert.equal(staged(), 0);
});

test('active content is found wherever the pieces are cut', async () => {
  const bad = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(70_000, ' '), Buffer.from('<< /S /JavaScript /JS (x) >>'), Buffer.alloc(1000, ' ')]);
  for (let cut = 70_005; cut < 70_040; cut++) await fails(400, F.store(body('a.pdf', () => [bad.subarray(0, cut), bad.subarray(cut)], bad.length), all, async () => assert.fail('saved')), /scripts/);
  const macro = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.alloc(500), Buffer.from('xl/vbaProject.bin')]);
  for (let cut = 1; cut < macro.length; cut += 7) await fails(400, F.store(body('a.xlsx', () => [macro.subarray(0, cut), macro.subarray(cut)], macro.length), all, async () => assert.fail('saved')), /macros/);
  await fails(400, F.store(body('a.pdf', () => [Buffer.from('MZ'), Buffer.alloc(5000)], 5002), all, async () => assert.fail('saved')), /does not match/);
  const tiny = Buffer.from('%PDF-1.7 fine');
  assert.equal(await F.store(body('a.pdf', () => [...tiny].map((b) => Uint8Array.of(b)), tiny.length), all, async (f) => f.size), tiny.length); // one byte at a time
});

test('a large file is scanned in pieces, and is never kept in the database while the file store is down', async () => {
  let got = 0;
  const scanner = createServer((s) => { s.on('data', (d: Buffer) => { got += d.length; if (d.subarray(-4).equals(Buffer.alloc(4))) s.end('stream: OK\0'); }); s.on('error', () => {}); }).listen(0, '127.0.0.1');
  await once(scanner, 'listening');
  const keep = process.env.STORAGE_DIR;
  try {
    Object.assign(process.env, { CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String((scanner.address() as AddressInfo).port) });
    await F.store(body('big.txt', () => text(40), 40 * MB), all, async () => {});
    assert.ok(got > 40 * MB);
    process.env.STORAGE_DIR = process.execPath; // not a folder
    await fails(503, F.store(body('big.txt', () => text(40), 40 * MB), all, async () => assert.fail('saved'), { canWait: true }), /could not be stored/);
    assert.equal(await F.store(body('small.txt', () => text(1), MB), all, async (f) => f.waiting?.length, { canWait: true }), MB);
  } finally {
    process.env.STORAGE_DIR = keep;
    process.env.CLAMAV_HOST = '';
    scanner.close();
  }
  assert.equal(staged(), 0);
});

test('only so many uploads at once', async () => {
  let open: () => void = () => {};
  const wait = new Promise<void>((done) => { open = done; });
  const slow = () => ({ name: 'a.txt', size: 4, stream: () => new ReadableStream<Uint8Array>({ async pull(c) { await wait; c.enqueue(Buffer.from('text')); c.close(); } }) });
  const first = Array.from({ length: F.MAX_AT_ONCE }, () => F.store(slow(), all, async (f) => f.size));
  await fails(503, F.store(slow(), all, async () => assert.fail('saved')), /many files/);
  open();
  assert.deepEqual(await Promise.all(first), Array(F.MAX_AT_ONCE).fill(4));
  assert.equal(await F.store(slow(), all, async (f) => f.size), 4);
});
