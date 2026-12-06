// Reads scanned pages (11.1, 19.1). It all runs on this server, with English language data that is part of the installation:
// nothing is downloaded and nothing is sent out.
import path from 'node:path';
import { extractImages, type getDocumentProxy } from 'unpdf';
import { AppError } from './errors.ts';

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>;
export type ScannedPage = { page: number; text: string; confidence: number };

export const PIXELS = 40_000_000; // about A3 at 400 dpi; larger pictures are skipped, already when the file is opened (lib/pdf.ts)
const PER_PICTURE = 60_000; // ms

let queue: Promise<unknown> = Promise.resolve();

/**
 * The text of these pages, with the recognizer's own confidence (0 to 100). Only one document at a time is read per server:
 * the recognizer keeps a whole processor busy. It works in its own thread, so requests are still answered.
 * ponytail: one picture after another in file order, the usual case of one picture per page. Pages cut into
 * columns of pictures would need their positions.
 */
export function readScans(pdf: Pdf, pages: number[]): Promise<ScannedPage[]> {
  const mine = queue.then(() => recognize(pdf, pages));
  queue = mine.catch(() => {});
  return mine;
}

async function recognize(pdf: Pdf, pages: number[]): Promise<ScannedPage[]> {
  try {
    return await read(pdf, pages);
  } catch (e) {
    if (e instanceof AppError) throw e;
    console.error('[ocr]', e instanceof Error ? e.message : e);
    throw new AppError(503, 'Scanned pages cannot be read right now. Try again later.');
  }
}

async function read(pdf: Pdf, pages: number[]): Promise<ScannedPage[]> {
  const [{ createWorker }, { default: sharp }] = await Promise.all([import('tesseract.js'), import('sharp')]);
  const data = path.join(/* turbopackIgnore: true */ process.cwd(), 'node_modules', '@tesseract.js-data', 'eng', '4.0.0_best_int');
  const worker = await createWorker('eng', 1, { langPath: data, cacheMethod: 'none', gzip: true, errorHandler: (e: unknown) => console.warn('[ocr]', e) });
  try {
    const out: ScannedPage[] = [];
    for (const n of pages) {
      const { rotate } = await pdf.getPage(n);
      const texts: string[] = [];
      let sum = 0, weight = 0;
      for (const p of (await extractImages(pdf, n)).slice(0, 20)) {
        if (p.width < 100 || p.height < 30 || p.width * p.height > PIXELS) continue;
        const png = await sharp(Buffer.from(p.data.buffer, p.data.byteOffset, p.data.byteLength), { raw: { width: p.width, height: p.height, channels: 4 }, limitInputPixels: PIXELS })
          .rotate(rotate).flatten({ background: '#fff' }).grayscale().resize({ width: 4000, height: 4000, fit: 'inside', withoutEnlargement: true }).withMetadata({ density: 300 }).png().toBuffer();
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new AppError(400, `Page ${n} took too long to read.`)), PER_PICTURE); });
        const r = await Promise.race([worker.recognize(png), late]).finally(() => clearTimeout(timer));
        const text = r.data.text.trim();
        if (!text) continue;
        texts.push(text);
        sum += r.data.confidence * text.length;
        weight += text.length;
      }
      out.push({ page: n, text: texts.join('\n\n'), confidence: weight ? Math.round(sum / weight) : 0 });
    }
    return out;
  } finally {
    await worker.terminate().catch(() => {});
  }
}
