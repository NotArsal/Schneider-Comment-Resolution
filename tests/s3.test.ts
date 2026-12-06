// Runs only when S3_ENDPOINT and S3_BUCKET point at an S3-compatible test server. See docs/runbooks.md, "Testing S3".
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const skip = !(process.env.S3_ENDPOINT && process.env.S3_BUCKET) && 'no S3 test server configured';
test('files go to S3, come back unchanged, and are never replaced', { skip }, async () => {
  const { CreateBucketCommand, S3Client } = await import('@aws-sdk/client-s3');
  await new S3Client({ region: 'eu-west-1', endpoint: process.env.S3_ENDPOINT, forcePathStyle: true }).send(new CreateBucketCommand({ Bucket: process.env.S3_BUCKET! })).catch(() => {});
  const { discardFile, getFile, putFile, streamFile } = await import('../lib/storage.ts');
  const key = randomUUID(), body = Buffer.from([0, 1, 2, 255, 254, 10, 13, 0]);
  await putFile(key, body);
  assert.deepEqual(await getFile(key), body);
  await assert.rejects(putFile(key, Buffer.from('replacement')), 'the bucket must refuse to overwrite');
  assert.deepEqual(await getFile(key), body);
  const big = Buffer.alloc(20 * 1024 * 1024, 7), other = randomUUID();
  await putFile(other, big);
  assert.equal((await getFile(other)).length, big.length);
  await discardFile(other);
  await assert.rejects(getFile(other));
  await assert.rejects(getFile('not-there'));
  await assert.rejects(streamFile('not-there'));
  // A large file from disk, in pieces, with the SHA-256 that S3 compares.
  const huge = Buffer.alloc(60 * 1024 * 1024, 'abc'), at = path.join(mkdtempSync(path.join(tmpdir(), 's3-')), 'f'), sha256 = createHash('sha256').update(huge).digest('hex'), third = randomUUID();
  writeFileSync(at, huge);
  await putFile(third, { path: at, size: huge.length, sha256 });
  const back = await streamFile(third), hash = createHash('sha256');
  for await (const p of back.stream as unknown as AsyncIterable<Uint8Array>) hash.update(p);
  assert.deepEqual([back.size, hash.digest('hex')], [huge.length, sha256]);
  await assert.rejects(putFile(third, { path: at, size: huge.length, sha256 }), 'the bucket must refuse to overwrite');
  await discardFile(third);
});
