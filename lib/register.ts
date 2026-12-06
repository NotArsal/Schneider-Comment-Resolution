// Controlled batch synchronization with the EDMS (8.3): a document register in Excel, previewed before anything is saved.
// The register is the truth for documents and revisions. Comments stay on the revision they were made on (8.4).
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { as, one, q, tx, type Db } from './db.ts';
import { AppError } from './errors.ts';
import { audit, member, need } from './access.ts';
import type { Ctx } from './auth.ts';
import { DISCIPLINES } from './comments.ts';
import { openSheet } from './import.ts';
import { notify } from './notify.ts';
import { SECURITY_CLASSES } from './projects.ts';
import { can } from './permissions.ts';
import { optDate } from './validate.ts';
import { ENDED_SQL, label } from './workflow.ts';

const COLUMNS = ['Document Number', 'Title', 'Type', 'Discipline', 'Revision', 'Effective Date', 'Approval Status', 'EDMS Reference', 'Security Classification'] as const;
const REQUIRED = ['Document Number', 'Title', 'Type', 'Discipline', 'Revision'] as const;

export async function registerTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Document register');
  ws.columns = COLUMNS.map((header) => ({ header, width: header === 'Title' ? 45 : 22 }));
  ws.getRow(1).font = { bold: true };
  ws.addRow(['EXAMPLE-EL-SLD-001', 'Example single line diagram', 'Drawing', 'Electrical', 'A', '2026-12-31', 'For review', 'edms://EXAMPLE-EL-SLD-001', 'Internal']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

type Change = 'NEW_DOCUMENT' | 'NEW_REVISION' | 'UPDATE' | 'SAME' | 'ERROR';
/** What the EDMS itself calls a document and a revision. A register has no such column. */
type Ids = { documentId?: string | null; revisionId?: string | null };
export type RawRow = { row: number; get: (column: (typeof COLUMNS)[number]) => string } & Ids;
export type RegisterRow = Ids & { row: number; change: Change; message: string; number: string; title: string; rev: string; type: string; discipline: string; date: string | null; approval: 'APPROVED' | 'FOR_REVIEW' | null; edms: string | null; security: string | null };

async function compare(db: Db, ctx: Ctx, projectId: number, file: Buffer): Promise<{ notes: string[]; rows: RegisterRow[] }> {
  const { rows, notes } = await openSheet(file, COLUMNS, REQUIRED);
  return { notes, rows: await compareRows(db, projectId, rows, can(ctx.user.role, 'document.limit')) };
}

/** What each row would change. The same for a register and for the connector (lib/edms.ts). */
/** `mayLower`: whether these rows may lower a document's security class, which only a project manager may do (as by hand). */
export async function compareRows(db: Db, projectId: number, rows: RawRow[], mayLower: boolean): Promise<RegisterRow[]> {
  const known = await q(db, `select d.id, d.number, d.title, d.doc_type, d.discipline, d.edms_url, d.security_class, d.edms_id, r.edms_id as rev_edms_id, r.id as rev_id, r.rev, r.status, r.approval_status, r.effective_date from documents d left join revisions r on r.document_id = d.id where d.project_id = $1`, [projectId]);
  const seen = new Set<string>(), seenIds = new Set<string>();
  return rows.map(({ row, get, documentId = null, revisionId = null }): RegisterRow => {
    const number = get('Document Number'), rev = get('Revision'), errors: string[] = [];
    const r = { row, documentId, revisionId, number, rev, title: get('Title'), type: get('Type'), edms: get('EDMS Reference') || null, message: '' };
    for (const c of REQUIRED) if (!get(c)) errors.push(`${c.toLowerCase()} is missing`);
    for (const [c, max] of [['Document Number', 100], ['Title', 300], ['Type', 60], ['Revision', 20], ['EDMS Reference', 500]] as const) if (get(c).length > max) errors.push(`${c.toLowerCase()} is longer than ${max} characters`);
    const discipline = DISCIPLINES.find((d) => d.toLowerCase() === get('Discipline').toLowerCase());
    if (get('Discipline') && !discipline) errors.push(`unknown discipline "${get('Discipline')}"`);
    const a = get('Approval Status').toLowerCase();
    const approval = !a ? null : a === 'approved' ? 'APPROVED' as const : a === 'for review' ? 'FOR_REVIEW' as const : undefined;
    if (approval === undefined) errors.push('approval status must be Approved or For review');
    const security = get('Security Classification').toUpperCase() || null;
    if (security && !(SECURITY_CLASSES as readonly string[]).includes(security)) errors.push(`security classification must be one of ${SECURITY_CLASSES.map(label).join(', ')}`);
    let date: string | null = null;
    try { date = optDate({ d: get('Effective Date') }, 'd'); } catch { errors.push('effective date must be YYYY-MM-DD'); }
    const key = number.toLowerCase();
    if (seen.has(key)) errors.push('this document is already in an earlier row');
    seen.add(key);
    if (documentId && seenIds.has(documentId)) errors.push('this document of the EDMS is already in an earlier row');
    if (documentId) seenIds.add(documentId);
    const base = { ...r, discipline: discipline ?? get('Discipline'), date, approval: approval ?? null, security };
    if (errors.length) return { ...base, change: 'ERROR', message: errors.join('; ') };
    const byNumber = known.filter((k) => k.number.toLowerCase() === key), byId = documentId ? known.filter((k) => k.edms_id === documentId) : [];
    if (byId.length && byNumber.length && byId[0].id !== byNumber[0].id) return { ...base, change: 'ERROR', message: `number ${number} belongs to another document here` };
    if (!byId.length && documentId && byNumber[0]?.edms_id) return { ...base, change: 'ERROR', message: `${number} is registered as another document of the EDMS` };
    const mine = byId.length ? byId : byNumber;
    if (!mine.length) return { ...base, change: 'NEW_DOCUMENT', message: `New document, revision ${rev}` };
    const was = mine[0].security_class;
    if (!mayLower && security && SECURITY_CLASSES.indexOf(security as never) < SECURITY_CLASSES.indexOf(was)) {
      return { ...base, change: 'ERROR', message: `security class would go down from ${label(was).toLowerCase()} to ${label(security).toLowerCase()}; only a project manager may lower it` };
    }
    const sameRev = mine.find((k) => k.rev?.toLowerCase() === rev.toLowerCase()), sameId = revisionId ? mine.find((k) => k.rev_edms_id === revisionId) : undefined;
    if (sameId && sameRev && sameId.rev_id !== sameRev.rev_id) return { ...base, change: 'ERROR', message: `revision ${rev} belongs to another revision of this document here` };
    const same = sameId ?? sameRev, current = mine.find((k) => k.status === 'CURRENT');
    if (same && same.status === 'SUPERSEDED') return { ...base, change: 'ERROR', message: `revision ${rev} was already replaced by ${current?.rev ?? 'a newer one'}; it cannot go back` };
    if (!same) return { ...base, change: 'NEW_REVISION', message: `Revision ${current?.rev ?? '(none)'} becomes ${rev}` };
    const diff = [same.number.toLowerCase() !== key && `number (was ${same.number})`, same.rev.toLowerCase() !== rev.toLowerCase() && `revision (was ${same.rev})`, documentId && documentId !== same.edms_id && 'EDMS identifier', revisionId && revisionId !== same.rev_edms_id && 'EDMS revision identifier', same.title !== r.title && 'title', same.doc_type !== r.type && 'type', same.discipline !== discipline && 'discipline', (r.edms ?? same.edms_url) !== same.edms_url && 'EDMS reference', security && security !== same.security_class && `security class (${label(security).toLowerCase()})`,
      date && date !== same.effective_date && 'effective date', approval && approval !== same.approval_status && `approval (${approval === 'APPROVED' ? 'approved' : 'for review'})`].filter(Boolean);
    return diff.length ? { ...base, change: 'UPDATE', message: `Changes: ${diff.join(', ')}` } : { ...base, change: 'SAME', message: 'No change' };
  });
}

export async function previewRegister(ctx: Ctx, projectId: number, file: Buffer) {
  need(ctx.user, 'reference.manage', await member(as(ctx.user), ctx.user, projectId), 'import a document register');
  return tx(ctx.user, (db) => compare(db, ctx, projectId, file));
}

/** Reads the file again and applies the chosen rows, all or nothing. */
export async function commitRegister(ctx: Ctx, projectId: number, name: string, file: Buffer, selected: number[]) {
  return tx(ctx.user, async (db) => {
    need(ctx.user, 'reference.manage', await member(db, ctx.user, projectId, true), 'import a document register');
    const { rows } = await compare(db, ctx, projectId, file);
    const chosen = rows.filter((r) => selected.includes(r.row) && r.change !== 'SAME');
    if (!chosen.length) throw new AppError(400, 'Select at least one row that changes something.');
    const bad = chosen.filter((r) => r.change === 'ERROR');
    if (bad.length) throw new AppError(400, `Row ${bad.map((b) => b.row).join(', ')} has errors and cannot be imported.`);
    const { counts, affected } = await applyRows(db, ctx, projectId, chosen, 'From the document register');
    await audit(db, ctx, { project: projectId, entity: 'register', id: null, action: 'SYNC', new: { file: name, sha256: createHash('sha256').update(file).digest('hex'), ...counts, rows: listed(chosen) } });
    return { ...counts, affected, redirect: `/projects/${projectId}` };
  });
}

/** For the audit trail: what was taken over, and how it was called before. */
export const listed = (rows: RegisterRow[]) => rows.map((r) => ({ number: r.number, rev: r.rev, change: r.change, ...(r.change === 'UPDATE' ? { what: r.message } : {}) })).slice(0, 500);

/** Takes rows over that were just compared, in the same transaction. A row for a document this person may not see stops everything, unless `leaveOut` takes it. */
export async function applyRows(db: Db, ctx: Ctx, projectId: number, rows: RegisterRow[], source: string, leaveOut?: (r: RegisterRow, why: string) => void) {
  const counts = { documents: 0, revisions: 0, updated: 0 };
  let affected = 0;
  for (const r of rows) {
    let d = r.documentId ? await one(db, 'select id from documents where project_id = $1 and edms_id = $2', [projectId, r.documentId]) : undefined;
    d ??= await one(db, 'select id from documents where project_id = $1 and lower(number) = lower($2)', [projectId, r.number]);
    if (!d) {
      d = (await one(db, "insert into documents (project_id, number, title, doc_type, discipline, edms_url, created_by, security_class, edms_id) values ($1,$2,$3,$4,$5,$6,$7,coalesce($8,'INTERNAL'),$9) on conflict do nothing returning id", [projectId, r.number, r.title, r.type, r.discipline, r.edms, ctx.user.id, r.security, r.documentId ?? null]));
      if (!d && leaveOut) { leaveOut(r, 'registered already, but access to it is limited and the connector is not on its list'); continue; }
      if (!d) throw new AppError(409, `${r.number} is registered already, but access to it is limited and you are not on its list. Leave out row ${r.row}.`);
      counts.documents++;
    } else {
      await db.query('update documents set title = $2, doc_type = $3, discipline = $4, edms_url = coalesce($5, edms_url), security_class = coalesce($6, security_class), number = case when lower(number) = lower($7) then number else $7 end, edms_id = coalesce($8, edms_id) where id = $1', [d.id, r.title, r.type, r.discipline, r.edms, r.security, r.number, r.documentId ?? null]);
    }
    if (r.change === 'UPDATE') {
      await db.query(`update revisions set effective_date = coalesce($3, effective_date), approval_status = coalesce($4, approval_status), rev = case when lower(rev) = lower($2) then rev else $2 end, edms_id = coalesce($5, edms_id), synced_at = now()
        where id = coalesce((select id from revisions where document_id = $1 and edms_id = $5), (select id from revisions where document_id = $1 and lower(rev) = lower($2)))`, [d.id, r.rev, r.date, r.approval, r.revisionId ?? null]);
      counts.updated++;
      continue;
    }
    const old = await one(db, `update revisions set status = 'SUPERSEDED' where document_id = $1 and status = 'CURRENT' returning id`, [d.id]);
    if (old) {
      affected += (await one(db, `select count(*)::int as n from comments where revision_id = $1 and status <> all(${ENDED_SQL})`, [old.id]))!.n;
      counts.revisions++;
    }
    await db.query(`insert into revisions (document_id, rev, effective_date, approval_status, change_summary, created_by, edms_id, synced_at) values ($1,$2,$3,coalesce($4,'FOR_REVIEW'),$5,$6,$7,now())`, [d.id, r.rev, r.date, r.approval, source, ctx.user.id, r.revisionId ?? null]);
  }
  if (affected) await notify(db, ctx, { project: projectId, link: `/projects/${projectId}` }, { roles: ['REVIEWER', 'PROJECT_MANAGER', 'ENGINEER'] }, `${affected} open comment${affected === 1 ? ' is' : 's are'} on a revision that was just superseded`);
  return { counts, affected };
}
