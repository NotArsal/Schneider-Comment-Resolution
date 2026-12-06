// Finds review comments in a PDF (Table 13). Scans are read with OCR; encrypted and damaged files are refused.
import { createHash } from 'node:crypto';
import { getDocumentProxy } from 'unpdf';
import { AppError } from './errors.ts';
import { PIXELS, readScans, type ScannedPage } from './ocr.ts';

export type Found = { kind: 'NOTE' | 'TEXT' | 'SCAN'; text: string; page: number; author: string | null; label: string | null };

const MAX_PAGES = 300;
const MAX_FOUND = 2000;
const SCANNED = 20; // a page with fewer letters than this is a picture of a page
const MAX_SCANNED_PAGES = { import: 5, reference: 100 }; // an import is read while the person waits
const READABLE = 50; // below this the recognizer itself does not trust what it read
// Review markup. Links, form fields, popups and attachments are not comments.
const MARKUP = new Set(['Text', 'FreeText', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Line', 'Ink', 'Stamp', 'Caret']);
// "C-01 ...", "12. ...", "3) ...": a label, then the comment.
const NUMBERED = /^\s*(?:comment\s+)?(?:no\.?\s*)?(?:([A-Z]{1,5}-?\d{1,5})[.):]?\s+(?:[-–]\s+)?|(\d{1,3})[.)]\s+)(\S.*)$/i;

const clean = (s: unknown) => (typeof s === 'string' ? s : '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim();

/** Numbered paragraphs in plain text: a label starts one, and lines continue it until a blank line or the next label. */
export function numberedParagraphs(lines: string[]): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [];
  let open = false;
  for (const line of lines) {
    const m = line.match(NUMBERED);
    if (m) { out.push({ label: m[1] ?? m[2], text: m[3].trim() }); open = true; }
    else if (!line.trim()) open = false;
    else if (open) out[out.length - 1].text += ` ${line.trim()}`;
  }
  return out.filter((x) => x.text.length >= 10 && x.text.includes(' '));
}

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>;

// ponytail: the import preview parses on the request thread, so one hostile file can keep a CPU busy. The page and size
// limits bound it; preview as a background job if that becomes a problem. Reference documents already are one.
async function open<T>(bytes: Buffer, fn: (pdf: Pdf) => Promise<T>): Promise<T> {
  if (bytes.subarray(0, 1024).indexOf('%PDF-') < 0) throw new AppError(400, 'This is not a valid PDF file.');
  let pdf: Pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0, stopAtErrors: false, maxImageSize: PIXELS });
  } catch (e) {
    throw new AppError(400, (e as Error).name === 'PasswordException' ? 'This PDF is password protected. Save it without a password and try again.' : 'This PDF is damaged and could not be read.');
  }
  try {
    if (pdf.numPages > MAX_PAGES) throw new AppError(400, `A PDF can have at most ${MAX_PAGES} pages. Split it into smaller files.`);
    return await fn(pdf);
  } catch (e) {
    if (e instanceof AppError) throw e;
    console.error('[pdf]', e instanceof Error ? e.message : e);
    throw new AppError(400, 'This PDF is damaged and could not be read.');
  } finally {
    await pdf.loadingTask.destroy().catch(() => {});
  }
}

async function pageLines(page: Awaited<ReturnType<Pdf['getPage']>>): Promise<string[]> {
  const lines = [''];
  let lastY: number | null = null; // a wide gap between lines ends a paragraph
  for (const item of (await page.getTextContent()).items) {
    if (!('str' in item)) continue;
    const y = item.transform[5] as number;
    if (item.str.trim()) {
      if (lastY !== null && lastY - y > 1.9 * (item.height || 10)) lines.push('', '');
      lastY = y;
    }
    lines[lines.length - 1] += item.str;
    if (item.hasEOL) lines.push('');
  }
  return lines.map(clean);
}

/** The text of each page, for reference documents, and which pages were scans. */
export const readPages = (bytes: Buffer) => open(bytes, async (pdf) => {
  const pages: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) pages.push((await pageLines(await pdf.getPage(n))).join('\n'));
  const scans = pages.flatMap((text, i) => (text.trim().length < SCANNED ? [i + 1] : []));
  if (scans.length > MAX_SCANNED_PAGES.reference) throw new AppError(400, `${scans.length} pages are scans; at most ${MAX_SCANNED_PAGES.reference} can be read. Split the file.`);
  const read = scans.length ? await readScans(pdf, scans) : [];
  const good = read.filter((s) => s.confidence >= READABLE);
  for (const s of good) pages[s.page - 1] = s.text;
  return { pages, scanned: good.map((s) => s.page), unread: read.filter((s) => s.text && s.confidence < READABLE).map((s) => s.page) };
});

// The preview and the import read the same file, so the last few results are kept.
const recent = new Map<string, ScannedPage[]>();
async function scansOf(bytes: Buffer, pdf: Pdf): Promise<ScannedPage[]> {
  if (pdf.numPages > MAX_SCANNED_PAGES.import) throw new AppError(400, `This PDF is a scan of ${pdf.numPages} pages. At most ${MAX_SCANNED_PAGES.import} scanned pages can be read at a time: split it, or run text recognition on it first.`);
  const key = createHash('sha256').update(bytes).digest('hex');
  const scans = recent.get(key) ?? (await readScans(pdf, Array.from({ length: pdf.numPages }, (_, i) => i + 1)));
  recent.set(key, scans);
  if (recent.size > 5) recent.delete(recent.keys().next().value!);
  return scans;
}

export const readPdf = (bytes: Buffer) => open(bytes, async (pdf): Promise<{ found: Found[]; notes: string[] }> => {
    const found: Found[] = [], notes: string[] = [];
    let letters = 0, replies = 0, empty = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      for (const a of await page.getAnnotations({ intent: 'display' })) {
        if (!MARKUP.has(a.subtype)) continue;
        const text = clean(a.contentsObj?.str);
        if (a.inReplyTo) replies++;
        else if (!text) empty++;
        else found.push({ kind: 'NOTE', text, page: n, author: clean(a.titleObj?.str) || null, label: null });
      }
      const lines = await pageLines(page);
      letters += lines.join('').length;
      for (const p of numberedParagraphs(lines)) found.push({ kind: 'TEXT', text: p.text, page: n, author: null, label: /\D/.test(p.label) ? p.label : null });
      page.cleanup();
      if (found.length > MAX_FOUND) throw new AppError(400, `More than ${MAX_FOUND} possible comments were found. Split the file.`);
    }
    if (!found.length && letters < SCANNED * pdf.numPages) {
      const scans = await scansOf(bytes, pdf);
      for (const s of scans) {
        if (s.confidence >= READABLE) for (const p of numberedParagraphs(s.text.split('\n').map(clean))) found.push({ kind: 'SCAN', text: p.text, page: s.page, author: null, label: /\D/.test(p.label) ? p.label : null });
      }
      if (!found.length) throw new AppError(400, 'This PDF looks scanned. It was read with text recognition, but no numbered comments were found.');
      notes.push(`Read with text recognition (confidence ${Math.round(scans.reduce((n, s) => n + s.confidence, 0) / scans.length)}%). Compare every row with the scan: letters and numbers can be wrong. Rows are left unticked.`);
      for (const s of scans) if (s.text && s.confidence < READABLE) notes.push(`Page ${s.page} could not be read well enough and was left out.`);
    }
    if (!found.length) throw new AppError(400, 'No review notes or numbered comments were found in this PDF.');
    if (replies) notes.push(`${replies} repl${replies === 1 ? 'y' : 'ies'} to other notes ignored.`);
    if (empty) notes.push(`${empty} mark${empty === 1 ? '' : 's'} without any text ignored.`);
    if (found.some((f) => f.kind === 'TEXT')) notes.push('Numbered text is a guess and is left unticked. Tick only the rows that are comments.');
    return { found, notes };
});
