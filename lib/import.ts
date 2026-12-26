// Comment import from Excel and PDF (19.1): preview first, then the person chooses which rows to register.
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { as, one, q, tx, type Db } from './db.ts';
import { AppError } from './errors.ts';
import { audit, member, need } from './access.ts';
import type { Ctx } from './auth.ts';
import { DISCIPLINES, PRIORITIES, SEVERITIES, findDuplicates, insertComment, type Duplicate, type NewComment } from './comments.ts';
import { embedAll } from './embeddings.ts';
import { readPdf } from './pdf.ts';
import { notify } from './notify.ts';
import { normalize } from './text.ts';
import { id, oneOf, optDate, type Input } from './validate.ts';
import { label } from './workflow.ts';

const COLUMNS = ['External ID', 'Document Number', 'Revision', 'Discipline', 'Comment', 'Location', 'Package', 'Comment Type', 'Priority', 'Severity', 'Due Date'] as const;
const REQUIRED = ['Document Number', 'Revision', 'Discipline', 'Comment'] as const;
const readSheet = (file: Buffer) => openSheet(file, COLUMNS, REQUIRED);
const MAX_ROWS = 2000;
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024; // to be confirmed, Appendix D

export async function template(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Comments');
  ws.columns = COLUMNS.map((header) => ({ header, width: header === 'Comment' ? 60 : 20 }));
  ws.getRow(1).font = { bold: true };
  ws.addRow(['EX-001', 'NG-SUB-01-EL-SLD-001', 'B', 'Electrical', 'Example comment. Replace this row with yours.', 'Sheet 1', '', '', 'HIGH', 'MAJOR', '2026-12-31']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** A file as uploaded. For a PDF, `input` also says which revision and discipline its comments belong to. */
export type Source = { kind: 'xlsx' | 'pdf'; name: string; bytes: Buffer; input: Input };
/** One possible comment, before the checks every source shares. */
type Draft = { row: number; document: string; rev: string; text: string; errors: string[]; hint: string; documentId?: number; comment?: NewComment };
type ParsedRow = { vector?: number[] | null; documentId?: number; row: number; state: 'READY' | 'CHECK' | 'DUPLICATE' | 'ERROR'; message: string; duplicates?: Duplicate[]; document: string; rev: string; text: string; comment?: NewComment };

/** Opens the first sheet and maps its known columns. */
export async function openSheet<C extends string>(file: Buffer, columns: readonly C[], required: readonly C[]) {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(file as unknown as ArrayBuffer);
  } catch {
    throw new AppError(400, 'This file could not be read. It may be damaged, password protected, or not an .xlsx file.');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new AppError(400, 'The workbook has no sheets.');
  const notes = wb.worksheets.slice(1).map((s) => `Sheet "${s.name}" was ignored. Only the first sheet is read.`);
  const at = new Map<C, number>();
  ws.getRow(1).eachCell((cell, col) => {
    const name = text(cell);
    const known = columns.find((c) => c.toLowerCase() === name.toLowerCase());
    if (known) at.set(known, col);
    else if (name) notes.push(`Column "${name}" is not supported and was ignored.`);
  });
  const missing = required.filter((c) => !at.has(c));
  if (missing.length) throw new AppError(400, `Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Download the template for the expected layout.`);
  if (ws.rowCount - 1 > MAX_ROWS) throw new AppError(400, `A file can hold at most ${MAX_ROWS} rows. Split it into smaller files.`);
  const rows: { row: number; get: (c: C) => string }[] = [];
  for (let n = 2; n <= ws.rowCount; n++) {
    const r = ws.getRow(n);
    const get = (c: C) => (at.has(c) ? text(r.getCell(at.get(c)!)) : '');
    if (columns.some((c) => get(c))) rows.push({ row: n, get });
  }
  if (!rows.length) throw new AppError(400, 'The sheet has no rows in it.');
  return { rows, notes };
}

function text(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((t) => t.text).join('').trim();
    if ('result' in v) return v.result instanceof Date ? v.result.toISOString().slice(0, 10) : String(v.result ?? '').trim();
    if ('text' in v) return String(v.text ?? '').trim();
    return '';
  }
  return String(v).trim();
}

async function draftsFromExcel(db: Db, projectId: number, sheet: Awaited<ReturnType<typeof readSheet>>): Promise<Draft[]> {
  const revisions = await q(db, 'select r.id, r.rev, r.document_id, d.number from revisions r join documents d on d.id = r.document_id where d.project_id = $1', [projectId]);
  return sheet.rows.map(({ row, get }) => {
    const d: Draft = { row, document: get('Document Number'), rev: get('Revision'), text: get('Comment'), errors: [], hint: '' };
    const rev = revisions.find((r) => r.number.toLowerCase() === d.document.toLowerCase() && r.rev.toLowerCase() === d.rev.toLowerCase());
    if (!rev) d.errors.push(`"${d.document}" revision "${d.rev}" is not registered in this project`);
    const discipline = DISCIPLINES.find((x) => x.toLowerCase() === get('Discipline').toLowerCase());
    if (!discipline) d.errors.push(`unknown discipline "${get('Discipline')}"`);
    const pick = (c: 'Priority' | 'Severity', allowed: readonly string[]) => {
      const v = get(c).toUpperCase();
      if (v && !allowed.includes(v)) d.errors.push(`${c.toLowerCase()} must be one of ${allowed.join(', ')}`);
      return v || null;
    };
    const priority = pick('Priority', PRIORITIES), severity = pick('Severity', SEVERITIES);
    let dueDate: string | null = null;
    try { dueDate = optDate({ d: get('Due Date') }, 'd', 'due date'); } catch { d.errors.push('due date must be YYYY-MM-DD'); }
    for (const [c, max] of [['External ID', 100], ['Location', 300], ['Package', 200], ['Comment Type', 100]] as const) if (get(c).length > max) d.errors.push(`${c.toLowerCase()} is longer than ${max} characters`);
    if (rev && discipline) {
      d.documentId = rev.document_id;
      d.comment = { revisionId: rev.id, text: d.text, discipline, externalId: get('External ID') || null, packageSystem: get('Package') || null, commentType: get('Comment Type') || null,
        location: get('Location') || null, priority, severity, dueDate, source: 'EXCEL' };
    }
    return d;
  });
}

async function draftsFromPdf(db: Db, projectId: number, input: Input, found: Awaited<ReturnType<typeof readPdf>>['found']): Promise<Draft[]> {
  const rev = await one(db, 'select r.id, r.rev, r.document_id, d.number from revisions r join documents d on d.id = r.document_id where r.id = $1 and d.project_id = $2', [id(input, 'revisionId', 'document revision'), projectId]);
  if (!rev) throw new AppError(400, 'Choose a document revision of this project.');
  const discipline = oneOf(input, 'discipline', DISCIPLINES, 'Discipline');
  return found.map((f, n) => ({
    row: n + 1, document: rev.number, rev: rev.rev, text: f.text, errors: [], documentId: rev.document_id,
    hint: f.kind === 'TEXT' ? `Numbered text on page ${f.page}. Check that it is a comment.` : f.kind === 'SCAN' ? `Read from the scan of page ${f.page}. Check the wording and every number.` : '',
    comment: { revisionId: rev.id, text: f.text, discipline, externalId: f.label, packageSystem: null, commentType: null,
      location: `Page ${f.page}${f.author ? `, note by ${f.author}` : ''}`.slice(0, 300), priority: null, severity: null, dueDate: null, source: 'PDF' },
  }));
}

const formatDup = (dups: Duplicate[]) => `Possible duplicate of ${dups.map((d) => `${d.ref} (${d.why}, status: ${label(d.status)})`).join(', ')}`;

/** The checks every source shares: length, then duplicates in the project (across revisions) and within the file. */
async function check(db: Db, projectId: number, drafts: Draft[], vectors: number[][] | null): Promise<ParsedRow[]> {
  const seen = new Map<string, { row: number; rev: string }>();
  const out: ParsedRow[] = [];
  for (const [n, { row, document, rev, text, errors, hint, documentId, comment }] of drafts.entries()) {
    const vector = vectors?.[n] ?? null;
    const base = { row, document, rev, text };
    if (text.length < 10) errors.push('comment text needs at least 10 characters');
    if (text.length > 5000) errors.push('comment text is longer than 5000 characters');
    if (errors.length || !comment || !documentId) { out.push({ ...base, state: 'ERROR', message: errors.join('; ') }); continue; }
    const dup = await findDuplicates(db, { projectId, documentId, revisionId: comment.revisionId, externalId: comment.externalId, text, vector });
    const extKey = comment.externalId ? `id:${comment.externalId}` : null;
    const textKey = `text:${documentId}:${normalize(text)}`;
    const earlierExt = extKey ? seen.get(extKey) : undefined;
    const earlierText = seen.get(textKey);
    const earlierMsg = earlierExt
      ? `Repeats external ID from row ${earlierExt.row} (Rev ${earlierExt.rev}) of this file`
      : earlierText
        ? (earlierText.rev === rev ? `Repeats row ${earlierText.row} of this file` : `Repeats wording from row ${earlierText.row} on Rev ${earlierText.rev} of this file`)
        : '';
    for (const k of [extKey, textKey]) if (k && !seen.has(k)) seen.set(k, { row, rev });
    const message = dup.length ? formatDup(dup) : earlierMsg;
    out.push({ ...base, state: message ? 'DUPLICATE' : hint ? 'CHECK' : 'READY', message: message || hint, ...(dup.length ? { duplicates: dup } : {}), comment, vector, documentId });
  }
  return out;
}

export async function previewImport(ctx: Ctx, projectId: number, source: Source) {
  // Permission comes before parsing, so nobody else can make the server open a file.
  need(ctx.user, 'comment.import', await member(as(ctx.user), ctx.user, projectId), 'import comments');
  const read = source.kind === 'pdf' ? await readPdf(source.bytes) : await readSheet(source.bytes);
  const drafts = await tx(ctx.user, (db) => ('found' in read ? draftsFromPdf(db, projectId, source.input, read.found) : draftsFromExcel(db, projectId, read)));
  const vectors = await embedAll(drafts.map((d) => d.text));
  const rows = await tx(ctx.user, (db) => check(db, projectId, drafts, vectors));
  return { notes: read.notes, rows };
}

/** Reads the file again, so nothing from the preview in the browser is trusted. */
export async function commitImport(ctx: Ctx, projectId: number, source: Source, selected: number[]) {
  const { rows } = await previewImport(ctx, projectId, source);
  const chosen = rows.filter((r) => selected.includes(r.row));
  // Rows the person saw marked as possible duplicates and ticked anyway. Anything else that matches now was added since the preview.
  const confirmed = new Set(String(source.input.confirmed ?? '').split(',').map(Number));
  if (!chosen.length) throw new AppError(400, 'Select at least one row.');
  const bad = chosen.filter((r) => !r.comment);
  if (bad.length) throw new AppError(400, `Row ${bad.map((b) => b.row).join(', ')} has errors and cannot be imported.`);
  return tx(ctx.user, async (db) => {
    need(ctx.user, 'comment.import', await member(db, ctx.user, projectId, true), 'import comments');
    await db.query('select pg_advisory_xact_lock(72, $1)', [projectId]); // the same lock as creating one comment
    for (const r of chosen) {
      if (confirmed.has(r.row)) continue;
      const fresh = r.state === 'DUPLICATE' ? [] : await findDuplicates(db, { projectId, documentId: r.documentId!, revisionId: r.comment!.revisionId, externalId: r.comment!.externalId, text: r.text, vector: r.vector ?? null });
      const dup = r.state === 'DUPLICATE' ? r.message : fresh.length ? formatDup(fresh) : '';
      if (dup) throw new AppError(409, `Row ${r.row} changed since the check: ${dup}. Check the file again.`);
    }
    const ids: number[] = [];
    for (const r of chosen) ids.push(await insertComment(db, ctx, r.comment!, r.vector ?? null));
    await audit(db, ctx, { project: projectId, entity: 'import', id: null, action: 'IMPORT', new: {
      file: source.name, sha256: createHash('sha256').update(source.bytes).digest('hex'), comments: ids,
      confirmed_duplicate_rows: chosen.filter((r) => r.state === 'DUPLICATE').map((r) => r.row), rejected_rows: rows.filter((r) => r.state === 'ERROR').length } });
    await notify(db, ctx, { project: projectId, link: `/comments?project=${projectId}` }, { roles: ['REVIEWER'] }, `${ids.length} comment${ids.length === 1 ? ' was' : 's were'} imported from ${source.name}`);
    return { imported: ids.length, redirect: `/comments?project=${projectId}` };
  });
}
