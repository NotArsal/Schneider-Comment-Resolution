// Where files live: a folder on this computer, or an S3 bucket when S3_BUCKET is set (5.4, 14.1).
// Keys are random and never reused, so nothing is ever overwritten.
import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, link, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout } from 'node:timers/promises';
import type { S3Client } from '@aws-sdk/client-s3';

const folder = () => path.resolve(/* turbopackIgnore: true */ process.env.STORAGE_DIR ?? './storage');
const bucket = () => process.env.S3_BUCKET || null;

let client: Promise<S3Client> | undefined;
/** Credentials come from the usual AWS places: the environment, or the task's role on ECS. */
const s3 = () => (client ??= import('@aws-sdk/client-s3').then(({ S3Client }) => new S3Client({
  region: process.env.AWS_REGION || 'eu-west-1', maxAttempts: 4, // 13.2: an upload failure is retried
  ...(process.env.S3_ENDPOINT ? { endpoint: process.env.S3_ENDPOINT, forcePathStyle: true } : {}),
})));
const sdk = () => import('@aws-sdk/client-s3');

/** A file on this computer that is too large to hold. */
export type OnDisk = { path: string; size: number; sha256: string };
const kms = () => (process.env.S3_KMS_KEY ? { ServerSideEncryption: 'aws:kms' as const, SSEKMSKeyId: process.env.S3_KMS_KEY } : {});

export async function putFile(key: string, from: Buffer | OnDisk): Promise<void> {
  if (bucket()) {
    const { PutObjectCommand } = await sdk();
    // IfNoneMatch: the bucket itself refuses to replace a file.
    const put = { Bucket: bucket()!, Key: key, IfNoneMatch: '*', ...kms() };
    if (Buffer.isBuffer(from)) return void await (await s3()).send(new PutObjectCommand({ ...put, Body: from }));
    for (let attempt = 1; ; attempt++) { // the client cannot repeat a stream by itself (13.2)
      const Body = createReadStream(/* turbopackIgnore: true */ from.path);
      try {
        // S3 compares what arrived with this SHA-256 before it keeps it.
        return void await (await s3()).send(new PutObjectCommand({ ...put, Body, ContentLength: from.size, ChecksumSHA256: Buffer.from(from.sha256, 'hex').toString('base64') }));
      } catch (e) {
        Body.destroy();
        const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode ?? 500;
        if (attempt >= 4 || status < 500) throw e;
        await setTimeout(200 * 2 ** attempt);
      }
    }
  }
  await mkdir(folder(), { recursive: true });
  try {
    if (Buffer.isBuffer(from)) await writeFile(/* turbopackIgnore: true */ path.join(folder(), key), from, { flag: 'wx' });
    else await copyFile(/* turbopackIgnore: true */ from.path, path.join(folder(), key), constants.COPYFILE_EXCL);
  } catch (e) {
    if ((e as { code?: string }).code !== 'EEXIST') await unlink(/* turbopackIgnore: true */ path.join(folder(), key)).catch(() => {}); // half a file must not stay
    throw e;
  }
}

/** The audit archive (14.5): its own bucket, whose Object Lock refuses every change, or read-only files in a folder of their own. */
export const auditBucket = () => process.env.AUDIT_BUCKET || null;
export async function putArchive(key: string, bytes: Buffer): Promise<void> {
  if (auditBucket()) {
    await (await s3()).send(new (await sdk()).PutObjectCommand({ Bucket: auditBucket()!, Key: key, Body: bytes, IfNoneMatch: '*', ...kms() }));
    return;
  }
  const file = path.join(folder(), 'audit', key), part = `${file}.part`;
  await mkdir(path.dirname(file), { recursive: true });
  // Whole or not at all: a server that stops while writing leaves only the .part file, which the next try writes again.
  await writeFile(/* turbopackIgnore: true */ part, bytes);
  try { await link(part, file); } finally { await unlink(part).catch(() => {}); } // EEXIST when the file is there already
  await chmod(file, 0o444);
}
export async function getArchive(key: string): Promise<Buffer> {
  if (!auditBucket()) return readFile(/* turbopackIgnore: true */ path.join(folder(), 'audit', key));
  const r = await (await s3()).send(new (await sdk()).GetObjectCommand({ Bucket: auditBucket()!, Key: key }));
  return Buffer.from(await r.Body!.transformToByteArray());
}

export async function getFile(key: string): Promise<Buffer> {
  if (bucket()) {
    const r = await (await s3()).send(new (await sdk()).GetObjectCommand({ Bucket: bucket()!, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  return readFile(/* turbopackIgnore: true */ path.join(folder(), key));
}

/** The same in pieces. Fails here, before the first one, when the file is not there. */
export async function streamFile(key: string): Promise<{ stream: ReadableStream<Uint8Array>; size: number }> {
  if (bucket()) {
    const r = await (await s3()).send(new (await sdk()).GetObjectCommand({ Bucket: bucket()!, Key: key }));
    return { stream: r.Body!.transformToWebStream() as ReadableStream<Uint8Array>, size: r.ContentLength! };
  }
  const file = await open(/* turbopackIgnore: true */ path.join(folder(), key));
  return { stream: Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>, size: (await file.stat()).size };
}

/** For a file whose record could not be saved, and for one removed under the retention policy. Nothing else is ever removed. */
export async function removeFile(key: string): Promise<void> {
  if (bucket()) await (await s3()).send(new (await sdk()).DeleteObjectCommand({ Bucket: bucket()!, Key: key }));
  else await unlink(/* turbopackIgnore: true */ path.join(folder(), key)).catch((e: { code?: string }) => { if (e.code !== 'ENOENT') throw e; });
}
export const discardFile = (key: string) => removeFile(key).catch((e: unknown) => console.warn('[storage] could not discard', key, e instanceof Error ? e.message : e));
