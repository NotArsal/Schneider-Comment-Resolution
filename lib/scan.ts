// Virus scanning with ClamAV (10.4), used when CLAMAV_HOST is set. Files are streamed to the scanner, which runs as its own service.
import { createReadStream } from 'node:fs';
import net from 'node:net';
import { AppError } from './errors.ts';

const CHUNK = 64 * 1024;

/** The virus found in these bytes, or in the file at this path, or null. Throws when the scanner gives no clear answer. */
export function scanBytes(bytes: Buffer | string, host: string, port: number, timeout = 30_000): Promise<string | null> {
  return new Promise((yes, no) => {
    const s = net.connect({ host, port });
    let reply = '';
    s.setTimeout(timeout, () => s.destroy(new Error('it did not answer in time')));
    s.on('error', no);
    s.on('data', (d) => { reply += d.toString('latin1'); });
    s.on('close', () => {
      const text = reply.replace(/\0/g, '').trim();
      if (text === 'stream: OK') yes(null);
      else if (/^stream: .+ FOUND$/.test(text)) yes(text.slice(8, -6));
      else no(new Error(text.slice(0, 100) || 'it closed the connection'));
    });
    const parts = typeof bytes === 'string' ? createReadStream(/* turbopackIgnore: true */ bytes, { highWaterMark: CHUNK }) : Array.from({ length: Math.ceil(bytes.length / CHUNK) }, (_, i) => bytes.subarray(i * CHUNK, (i + 1) * CHUNK));
    const closed = new Promise<void>((done) => s.once('close', () => done()));
    s.on('connect', async () => {
      try {
        s.write('zINSTREAM\0');
        for await (const part of parts as AsyncIterable<Buffer>) {
          if (s.destroyed) return; // it has answered already, or failed
          const size = Buffer.alloc(4);
          size.writeUInt32BE(part.length);
          s.write(size);
          if (!s.write(part)) await Promise.race([new Promise<void>((done) => s.once('drain', done)), closed]); // not faster than it reads
        }
        s.write(Buffer.alloc(4)); // a part of length zero ends the file
      } catch (e) { s.destroy(e as Error); }
    });
  });
}

/** Refuses a file with a virus, and every file while the scanner cannot be asked. */
export async function refuseViruses(bytes: Buffer | string, size = bytes.length): Promise<void> {
  const host = process.env.CLAMAV_HOST;
  if (!host) return;
  let virus: string | null;
  try {
    virus = await scanBytes(bytes, host, Number(process.env.CLAMAV_PORT || 3310), 30_000 + size / 1000); // a second more for each megabyte
  } catch (e) {
    console.error('[scan] the virus scanner could not be used:', e instanceof Error ? e.message : e);
    throw new AppError(503, 'Files cannot be checked for viruses right now, so nothing was saved. Try again later.');
  }
  if (virus) {
    console.error(`[scan] refused a file: ${virus}`);
    throw new AppError(400, 'A virus was found in this file, so it was refused.');
  }
}
