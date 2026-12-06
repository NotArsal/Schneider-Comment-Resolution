// Uploaded files: what is accepted, and screening for content that does not belong (10.4).
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, type WriteStream } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { as, one, pool, type Row } from './db.ts';
import { AppError } from './errors.ts';
import type { User } from './auth.ts';
import { refuseViruses } from './scan.ts';
import { discardFile, getFile, putFile, streamFile, type OnDisk } from './storage.ts';

/** Evidence, in pieces. Table 14 proposes 250 MB; Appendix D confirms it. The address in front (WAF, load balancer, proxy) must allow it too. */
export const MAX_UPLOAD = Math.min(2048, Math.max(1, Number(process.env.MAX_UPLOAD_MB) || 250)) * 1024 * 1024;
/** Files that are held in memory: references, and evidence that waits in the database for the file store. */
export const MAX_BUFFERED = Math.min(MAX_UPLOAD, 25 * 1024 * 1024);
export const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', txt: 'text/plain', csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
export const extension = (name: string) => name.split('.').pop()!.toLowerCase();

const starts = (b: Buffer, hex: string) => b.subarray(0, hex.length / 2).toString('hex') === hex;

/** Why this file is refused, or null: its type and active content. Viruses are lib/scan.ts. Takes the file in pieces of any size. */
function screener(name: string) {
  const ext = extension(name), allowed = !!FILE_TYPES[ext];
  let head = Buffer.alloc(0), carry: Buffer = Buffer.alloc(0), zero = false, active: string | null = null;
  return {
    push(b: Buffer) {
      if (!allowed) return;
      if (head.length < 1024) head = Buffer.concat([head, b.subarray(0, 1024 - head.length)]);
      if (ext === 'txt' || ext === 'csv') zero ||= b.includes(0); // text has no zero bytes
      const t = Buffer.concat([carry, b]); // with the end of the piece before, so that a cut hides nothing
      if (ext === 'pdf' && /\/(?:JavaScript|Launch|RichMedia|EmbeddedFile)\b|\/JS\s*[(<\d]/.test(t.toString('latin1'))) active = 'This PDF contains scripts or embedded files. Print it to a new PDF and upload that.';
      if ((ext === 'xlsx' || ext === 'docx') && t.includes('vbaProject.bin')) active = 'This file contains macros. Save it without macros and upload that.';
      carry = Buffer.from(t.subarray(-64));
    },
    end(): string | null {
      if (!allowed) return `Allowed file types: ${Object.keys(FILE_TYPES).join(', ')}.`;
      if (!head.length) return 'The file is empty.';
      const real = ext === 'pdf' ? head.includes('%PDF-')
        : ext === 'png' ? starts(head, '89504e470d0a1a0a')
        : ext === 'jpg' || ext === 'jpeg' ? starts(head, 'ffd8ff')
        : ext === 'xlsx' || ext === 'docx' ? starts(head, '504b0304')
        : !zero;
      return real ? active : `This is not a valid ${ext.toUpperCase()} file. Its content does not match its name.`;
    },
  };
}
export function screen(name: string, b: Buffer): string | null {
  const s = screener(name);
  s.push(b);
  return s.end();
}

/** A file from a form, or a request body that is the file. */
export type Incoming = Pick<File, 'name' | 'size'> & { stream: () => ReadableStream<Uint8Array> };
export type Stored = { name: string; key: string; size: number; sha256: string; waiting?: Buffer };

// ponytail: counted per server process. Each may use MAX_UPLOAD of temporary space, so this bounds the disk that uploads can fill.
export const MAX_AT_ONCE = 8;
let arriving = 0;

/** Reads the file into the temporary folder in pieces, hashing and screening it on the way, then hands it to `use`. The copy is always removed. */
async function staged<T>(file: Incoming, use: (f: OnDisk) => Promise<T>): Promise<T> {
  if (arriving >= MAX_AT_ONCE) throw new AppError(503, 'Too many files are being uploaded at the same time. Try again in a minute.');
  arriving++;
  const at = path.join(/* turbopackIgnore: true */ tmpdir(), `ecp-upload-${randomUUID()}`);
  let out: WriteStream | undefined;
  try {
    const hash = createHash('sha256'), look = screener(file.name), incomplete = () => new AppError(400, 'The file did not arrive complete, so nothing was saved. Try again.');
    let size = 0;
    try {
      await pipeline(Readable.fromWeb(file.stream() as import('node:stream/web').ReadableStream<Uint8Array>), async function* (parts: AsyncIterable<Uint8Array>) {
        for await (const p of parts) {
          const b = Buffer.from(p.buffer, p.byteOffset, p.byteLength);
          if ((size += b.length) > file.size) throw incomplete(); // never more than was announced
          hash.update(b);
          look.push(b);
          yield b;
        }
      }, (out = createWriteStream(/* turbopackIgnore: true */ at, { flags: 'wx', mode: 0o600 })));
    } catch (e) {
      if (e instanceof AppError) throw e;
      if (['ENOSPC', 'EACCES', 'EROFS', 'ENOENT'].includes((e as { code?: string }).code ?? '')) { console.error('[files] no temporary space:', e); throw new AppError(503, 'The file could not be stored, so nothing was saved. Try again later.'); }
      throw incomplete();
    }
    if (size !== file.size) throw incomplete();
    const refused = look.end();
    if (refused) throw new AppError(400, refused);
    return await use({ path: at, size, sha256: hash.digest('hex') });
  } finally {
    arriving--;
    // An upload that broke off at once can leave the file still being opened: removed before that, it would be made afterwards.
    if (out && !out.closed) await new Promise((done) => out!.once('close', done).destroy());
    await unlink(at).catch(() => {});
  }
}

/** Screens and stores a file under a random name, then hands it to `save`. If that fails, the file is removed again.
 *  When the file store itself fails, `canWait` hands the bytes of a small file to `save` as `waiting` instead of refusing the upload. */
export async function store<T>(file: Incoming | null, allowed: string[], save: (f: Stored) => Promise<T>, { canWait = false, max = MAX_UPLOAD } = {}): Promise<T> {
  if (!file) throw new AppError(400, 'Choose a file.');
  if (file.size > max) throw new AppError(413, `Files are limited to ${max / 1048576} MB.`);
  if (!allowed.includes(extension(file.name))) throw new AppError(400, `Allowed file types: ${allowed.join(', ')}.`);
  return staged(file, async (disk) => {
    await refuseViruses(disk.path, disk.size);
    const key = randomUUID(); // never the user's file name
    const f: Stored = { name: path.basename(file.name).slice(0, 200), key, size: disk.size, sha256: disk.sha256 };
    try {
      await putFile(key, disk);
    } catch (e) {
      console.error('[storage] could not store', key, e instanceof Error ? e.message : e);
      if (!canWait || disk.size > MAX_BUFFERED) throw new AppError(503, 'The file could not be stored, so nothing was saved. Try again later.');
      return save({ ...f, waiting: await readFile(/* turbopackIgnore: true */ disk.path) });
    }
    try {
      return await save(f);
    } catch (e) {
      // Only when nothing was saved for certain: a refusal, or an error the database answered. A lost answer may hide a saved record.
      if (savedNothing(e)) await discardFile(key);
      throw e;
    }
  });
}

/** A refusal of ours, or an error with a SQLSTATE from the database: the transaction was rolled back. */
export const savedNothing = (e: unknown) => e instanceof AppError || /^[0-9A-Z]{5}$/.test(String((e as { code?: unknown })?.code ?? ''));

/** An evidence file in pieces, also while it waits for the file store. */
export async function evidenceFile(user: User, e: Row): Promise<{ stream: ReadableStream<Uint8Array>; size: number }> {
  const waiting = e.upload_state === 'PENDING' && (await one<{ bytes: Buffer }>(as(user), 'select bytes from pending_uploads where storage_key = $1', [e.storage_key]));
  return waiting ? { stream: new Blob([new Uint8Array(waiting.bytes)]).stream(), size: waiting.bytes.length } : streamFile(e.storage_key);
}

/** Background job: stores a file that could not be stored when it was uploaded (Table 10). */
// As the platform, not as the person who uploaded it: the file was accepted while they had access, whatever they have now.
export async function storePending(_user: { id: number }, evidenceId: number) {
  const e = await one(pool, 'select * from pending_upload($1)', [evidenceId]);
  if (!e) return; // already stored, or removed under the retention policy
  try {
    await putFile(e.storage_key, e.bytes);
  } catch (error) {
    // An earlier try may have worked although its answer was lost.
    const there = await getFile(e.storage_key).catch(() => null);
    if (!there?.equals(e.bytes)) throw error;
  }
  await pool.query('select upload_stored($1)', [evidenceId]);
}
