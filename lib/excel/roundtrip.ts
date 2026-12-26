// Generic CRS Excel Template Mapper & Style-Preserving Round-Trip Engine (Obs. #5).
// Zero hardcoded sheet names, column letters, or customer-specific layouts.
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { audit, auditExport, member, need } from '../access.ts';
import type { Ctx, User } from '../auth.ts';
import { DISCIPLINES, insertComment, PRIORITIES, refOf, SEVERITIES, type NewComment } from '../comments.ts';
import { as, one, q, tx } from '../db.ts';
import { AppError, notFound } from '../errors.ts';
import { discardFile, getFile, putFile } from '../storage.ts';
import { id as validId, optStr, str, type Input } from '../validate.ts';
import { label } from '../workflow.ts';
import {
  cellDisplayText,
  columnLetterToIndex,
  inspectWorkbook,
  loadValidatedWorkbook,
  resolveHeadersForRange,
  type ResolvedColumn,
} from './inspect.ts';
import { detectWorkbookProtection } from './validate.ts';

// ---------- Mapping & round-trip types ----------

export const MAPPABLE_FIELDS = [
  'rowKey',
  'externalId',
  'commentText',
  'responseText',
  'status',
  'discipline',
  'documentNumber',
  'revision',
  'location',
  'severity',
  'priority',
  'packageSystem',
  'commentType',
  'dueDate',
  'governingRef',
  'disposition',
  'responsible',
] as const;
export type MappableField = (typeof MAPPABLE_FIELDS)[number];

/** Maps logical platform field -> Excel column letter ("A"), 1-based column index (1), or resolved header string. */
export type ColumnMap = Partial<Record<MappableField, string | number>>;

export type RevisionSheetConfig = {
  sheetName: string;
  startRow?: number;
  dateColumn?: string | number;
  revisionColumn?: string | number;
  summaryColumn?: string | number;
  authorColumn?: string | number;
};

export type TemplateMappingSpec = {
  sheetName: string;
  headerRowStart: number;
  headerRowEnd: number;
  dataStartRow: number;
  columnMap: ColumnMap;
  revisionSheetConfig?: RevisionSheetConfig | null;
};

export type ImportedMappedRow = {
  rowNumber: number;
  rowKey: string | null;
  externalId: string | null;
  commentText: string;
  responseText: string | null;
  status: string | null;
  discipline: string | null;
  documentNumber: string | null;
  revision: string | null;
  location: string | null;
  severity: string | null;
  priority: string | null;
  packageSystem: string | null;
  commentType: string | null;
  dueDate: string | null;
  governingRef: string | null;
  disposition: string | null;
  responsible: string | null;
};

export type RoundTripRecord = {
  /** Optional explicit Excel row number to update in place. */
  rowNumber?: number;
  rowKey?: string | null;
  externalId?: string | null;
  commentText?: string | null;
  responseText?: string | null;
  status?: string | null;
  discipline?: string | null;
  documentNumber?: string | null;
  revision?: string | null;
  location?: string | null;
  severity?: string | null;
  priority?: string | null;
  packageSystem?: string | null;
  commentType?: string | null;
  dueDate?: string | null;
  governingRef?: string | null;
  disposition?: string | null;
  responsible?: string | null;
};

export type RevisionHistoryEntry = {
  date?: string;
  revision: string;
  summary: string;
  author?: string;
};

export type SkippedFormula = {
  address: string;
  row: number;
  field: string;
};

export type RoundTripExportResult = {
  buffer: Buffer;
  updatedRows: number;
  appendedRows: number;
  skippedFormulas: SkippedFormula[];
  revisionRowAppended: number | null;
  warnings: string[];
};

// ---------- Helpers ----------

function resolveColumnIndex(spec: string | number | undefined, columns: ResolvedColumn[]): number | null {
  if (spec === undefined || spec === null || spec === '') return null;
  if (typeof spec === 'number') {
    return Number.isInteger(spec) && spec >= 1 && spec <= 16384 ? spec : null;
  }
  const trimmed = String(spec).trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 1 && n <= 16384 ? n : null;
  }
  // Exact resolved header match first (case-insensitive)
  const lower = trimmed.toLowerCase();
  const byHeader = columns.find((c) => c.header.toLowerCase() === lower);
  if (byHeader) return byHeader.index;
  // Excel column letter (e.g. "A", "C", "AA")
  const byLetter = columnLetterToIndex(trimmed);
  if (byLetter >= 1 && byLetter <= 16384) return byLetter;
  return null;
}

function cloneCellStyle(source: ExcelJS.Cell, target: ExcelJS.Cell) {
  if (!source.style) return;
  try {
    target.style = structuredClone(source.style);
  } catch {
    target.style = JSON.parse(JSON.stringify(source.style));
  }
}

function cloneRowStyles(ws: ExcelJS.Worksheet, sourceRowNum: number, targetRowNum: number, maxCol: number) {
  if (sourceRowNum < 1 || sourceRowNum === targetRowNum) return;
  const src = ws.getRow(sourceRowNum);
  const dst = ws.getRow(targetRowNum);
  if (src.height !== undefined) dst.height = src.height;
  for (let c = 1; c <= maxCol; c++) {
    cloneCellStyle(src.getCell(c), dst.getCell(c));
  }
}

function isFormulaCell(cell: ExcelJS.Cell): boolean {
  if (cell.type === ExcelJS.ValueType.Formula) return true;
  const v = cell.value;
  return typeof v === 'object' && v !== null && ('formula' in v || 'sharedFormula' in v);
}

function rowHasFormulaOnlyValues(row: ExcelJS.Row, maxCol: number): boolean {
  let hasFormula = false;
  let hasNonFormula = false;
  for (let c = 1; c <= maxCol; c++) {
    const cell = row.getCell(c);
    const eff = cell.isMerged && cell.master ? cell.master : cell;
    if (isFormulaCell(eff)) hasFormula = true;
    else if (cellDisplayText(eff) !== '') hasNonFormula = true;
  }
  return hasFormula && !hasNonFormula;
}

function isRowNonEmpty(row: ExcelJS.Row, maxCol: number): boolean {
  for (let c = 1; c <= maxCol; c++) {
    const cell = row.getCell(c);
    if (cellDisplayText(cell) !== '' || isFormulaCell(cell)) return true;
  }
  return false;
}

function normalizeDateString(raw: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00Z`);
    return Number.isNaN(+d) || d.toISOString().slice(0, 10) !== s ? null : s;
  }
  return null;
}

function parseJsonObject<T>(raw: unknown, labelName: string, required: boolean): T | null {
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw new AppError(400, `${labelName} is required.`);
    return null;
  }
  if (typeof raw === 'string') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new AppError(400, `${labelName} must be valid JSON.`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AppError(400, `${labelName} must be a JSON object.`);
    }
    return parsed as T;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw as T;
  throw new AppError(400, `${labelName} must be a JSON object.`);
}

function parsePosInt(i: Input, key: string, labelName: string): number {
  const n = Number(i[key]);
  if (!Number.isInteger(n) || n < 1 || n > 1048576) {
    throw new AppError(400, `${labelName} must be a positive whole number.`);
  }
  return n;
}

function validateColumnMap(raw: unknown): ColumnMap {
  const obj = parseJsonObject<Record<string, unknown>>(raw, 'Column map', true)!;
  const out: ColumnMap = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!MAPPABLE_FIELDS.includes(k as MappableField)) {
      throw new AppError(400, `Unsupported column map field "${k}".`);
    }
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' && typeof v !== 'number') {
      throw new AppError(400, `Column map entry "${k}" must be a column letter, header name, or 1-based column number.`);
    }
    out[k as MappableField] = typeof v === 'string' ? v.trim() : v;
  }
  if (!out.commentText) {
    throw new AppError(400, 'Column map must map "commentText" to a column.');
  }
  return out;
}

function validateRevisionConfig(raw: unknown): RevisionSheetConfig | null {
  const obj = parseJsonObject<Record<string, unknown>>(raw, 'Revision sheet config', false);
  if (!obj) return null;
  if (typeof obj.sheetName !== 'string' || !obj.sheetName.trim()) {
    throw new AppError(400, 'Revision sheet config requires a non-empty "sheetName".');
  }
  const cfg: RevisionSheetConfig = { sheetName: obj.sheetName.trim() };
  if (obj.startRow !== undefined && obj.startRow !== null && obj.startRow !== '') {
    const sr = Number(obj.startRow);
    if (!Number.isInteger(sr) || sr < 1 || sr > 1048576) {
      throw new AppError(400, 'Revision sheet config "startRow" must be a positive whole number.');
    }
    cfg.startRow = sr;
  }
  for (const k of ['dateColumn', 'revisionColumn', 'summaryColumn', 'authorColumn'] as const) {
    const v = obj[k];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' && typeof v !== 'number') {
      throw new AppError(400, `Revision sheet config "${k}" must be a column letter, header name, or column index.`);
    }
    cfg[k] = typeof v === 'string' ? v.trim() : v;
  }
  return cfg;
}

// ---------- Pure Import ----------

/** Reads comments/rows from any `.xlsx` buffer using the provided mapping spec. */
export async function extractRowsWithMapping(
  buffer: Buffer,
  mapping: TemplateMappingSpec,
  fileName = '',
): Promise<{ sheetName: string; rows: ImportedMappedRow[]; warnings: string[] }> {
  const wb = await loadValidatedWorkbook(buffer, fileName);
  const protection = detectWorkbookProtection(wb);
  const ws = wb.getWorksheet(mapping.sheetName);
  if (!ws) {
    throw new AppError(400, `Worksheet "${mapping.sheetName}" was not found in the uploaded workbook.`);
  }

  const maxCol = Math.max(ws.columnCount, ws.actualColumnCount, 1);
  const columns = resolveHeadersForRange(ws, mapping.headerRowStart, mapping.headerRowEnd, maxCol);
  const resolved = new Map<MappableField, number>();
  for (const field of MAPPABLE_FIELDS) {
    const idx = resolveColumnIndex(mapping.columnMap[field], columns);
    if (idx !== null) resolved.set(field, idx);
  }
  if (!resolved.has('commentText')) {
    throw new AppError(400, `Mapped "commentText" column (${String(mapping.columnMap.commentText)}) could not be resolved on sheet "${mapping.sheetName}".`);
  }

  const readField = (row: ExcelJS.Row, field: MappableField): string | null => {
    const colIdx = resolved.get(field);
    if (!colIdx) return null;
    const cell = row.getCell(colIdx);
    const eff = cell.isMerged && cell.master ? cell.master : cell;
    const txt = cellDisplayText(eff);
    return txt || null;
  };

  const rows: ImportedMappedRow[] = [];
  for (let r = mapping.dataStartRow; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    if (rowHasFormulaOnlyValues(row, maxCol)) continue;
    const commentText = readField(row, 'commentText');
    if (!commentText) continue;
    const ext = readField(row, 'externalId');
    rows.push({
      rowNumber: r,
      rowKey: readField(row, 'rowKey') ?? ext,
      externalId: ext,
      commentText,
      responseText: readField(row, 'responseText'),
      status: readField(row, 'status'),
      discipline: readField(row, 'discipline'),
      documentNumber: readField(row, 'documentNumber'),
      revision: readField(row, 'revision'),
      location: readField(row, 'location'),
      severity: readField(row, 'severity'),
      priority: readField(row, 'priority'),
      packageSystem: readField(row, 'packageSystem'),
      commentType: readField(row, 'commentType'),
      dueDate: normalizeDateString(readField(row, 'dueDate')),
      governingRef: readField(row, 'governingRef'),
      disposition: readField(row, 'disposition'),
      responsible: readField(row, 'responsible'),
    });
  }

  return { sheetName: ws.name, rows, warnings: protection.warnings };
}

// ---------- Pure Style-Preserving Round-Trip Export ----------

/**
 * Loads the ORIGINAL `.xlsx` buffer via exceljs and updates mapped cells in place
 * (or appends style-cloned rows for new records) while preserving untouched sheets,
 * styles, borders, fills, column widths, merged cells, data validations, and ALL formulas.
 */
export async function exportRoundTripWorkbook(
  originalBuffer: Buffer,
  mapping: TemplateMappingSpec,
  records: RoundTripRecord[],
  revisionEntry?: RevisionHistoryEntry | null,
  fileName = '',
): Promise<RoundTripExportResult> {
  const wb = await loadValidatedWorkbook(originalBuffer, fileName);
  const protection = detectWorkbookProtection(wb);
  const ws = wb.getWorksheet(mapping.sheetName);
  if (!ws) {
    throw new AppError(400, `Worksheet "${mapping.sheetName}" was not found in the original template.`);
  }

  const maxCol = Math.max(ws.columnCount, ws.actualColumnCount, 1);
  const columns = resolveHeadersForRange(ws, mapping.headerRowStart, mapping.headerRowEnd, maxCol);
  const resolved = new Map<MappableField, number>();
  for (const field of MAPPABLE_FIELDS) {
    const idx = resolveColumnIndex(mapping.columnMap[field], columns);
    if (idx !== null) resolved.set(field, idx);
  }

  const keyColIdx = resolved.get('rowKey') ?? resolved.get('externalId') ?? null;

  // Locate existing data rows (excluding trailing formula-only summary rows like SUM totals).
  const keyToRow = new Map<string, number>();
  let lastDataRow = mapping.dataStartRow - 1;
  let lastNonEmptyRow = mapping.dataStartRow - 1;
  const formulaOnlyRows: number[] = [];

  for (let r = mapping.dataStartRow; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    if (!isRowNonEmpty(row, maxCol)) continue;
    lastNonEmptyRow = r;
    if (rowHasFormulaOnlyValues(row, maxCol)) {
      formulaOnlyRows.push(r);
      continue;
    }
    lastDataRow = r;
    if (keyColIdx) {
      const kCell = row.getCell(keyColIdx);
      const eff = kCell.isMerged && kCell.master ? kCell.master : kCell;
      const key = cellDisplayText(eff).toLowerCase();
      if (key && !keyToRow.has(key)) keyToRow.set(key, r);
    }
  }

  const templateStyleRow = lastDataRow >= mapping.dataStartRow ? lastDataRow : mapping.headerRowEnd;
  const skippedFormulas: SkippedFormula[] = [];
  let updatedRows = 0;
  let appendedRows = 0;
  let nextAppendRow = Math.max(lastNonEmptyRow, lastDataRow, mapping.dataStartRow - 1) + 1;

  // Avoid overwriting a trailing summary formula row: place new rows after any trailing formula-only rows.
  const writeRecord = (rowNum: number, rec: RoundTripRecord) => {
    const row = ws.getRow(rowNum);
    for (const [field, colIdx] of resolved.entries()) {
      if (field === 'rowKey') continue; // match key is read-only unless explicitly mapped via externalId
      const value = rec[field];
      if (value === undefined) continue;
      const cell = row.getCell(colIdx);
      const target = cell.isMerged && cell.master ? cell.master : cell;
      if (isFormulaCell(target)) {
        skippedFormulas.push({ address: target.address, row: target.row ? Number(target.row) : rowNum, field });
        continue;
      }
      target.value = value === null ? null : value;
    }
  };

  for (const rec of records) {
    const explicitRow = rec.rowNumber && Number.isInteger(rec.rowNumber) && rec.rowNumber >= mapping.dataStartRow ? rec.rowNumber : undefined;
    const matchKey = (rec.rowKey ?? rec.externalId ?? '').trim().toLowerCase();
    const matchedRow = explicitRow ?? (matchKey ? keyToRow.get(matchKey) : undefined);

    if (matchedRow !== undefined && !formulaOnlyRows.includes(matchedRow)) {
      writeRecord(matchedRow, rec);
      updatedRows++;
    } else if (matchedRow !== undefined && formulaOnlyRows.includes(matchedRow)) {
      skippedFormulas.push({ address: `Row ${matchedRow}`, row: matchedRow, field: 'row' });
    } else {
      const targetRow = nextAppendRow++;
      cloneRowStyles(ws, templateStyleRow, targetRow, maxCol);
      writeRecord(targetRow, rec);
      if (matchKey) keyToRow.set(matchKey, targetRow);
      appendedRows++;
    }
  }

  // Append revision history entry to the configured revision sheet while preserving row styling.
  let revisionRowAppended: number | null = null;
  const warnings = [...protection.warnings];
  if (formulaOnlyRows.length && appendedRows > 0) {
    warnings.push(
      `Formula summary row(s) (${formulaOnlyRows.join(', ')}) were preserved intact; newly appended rows were placed at row ${Math.max(lastNonEmptyRow, lastDataRow, mapping.dataStartRow - 1) + 1}+.`,
    );
  }
  if (mapping.revisionSheetConfig && revisionEntry) {
    const cfg = mapping.revisionSheetConfig;
    const revWs = wb.getWorksheet(cfg.sheetName);
    if (!revWs) {
      throw new AppError(400, `Revision history worksheet "${cfg.sheetName}" was not found in the original template.`);
    }
    const revMaxCol = Math.max(revWs.columnCount, revWs.actualColumnCount, 1);
    const revStart = cfg.startRow ?? 1;
    // Resolve revision-table headers from the row immediately above `startRow` (when present)
    // so data values like revision label "A" never collide with column letter "A".
    const revHeaderRow = revStart > 1 ? revStart - 1 : 1;
    const revCols = resolveHeadersForRange(revWs, Math.min(revHeaderRow, Math.max(revWs.rowCount, 1)), Math.min(revHeaderRow, Math.max(revWs.rowCount, 1)), revMaxCol);

    let lastRevRow = revStart - 1;
    for (let r = revStart; r <= revWs.rowCount; r++) {
      if (isRowNonEmpty(revWs.getRow(r), revMaxCol)) lastRevRow = r;
    }
    const targetRevRow = Math.max(lastRevRow, revStart - 1) + 1;
    if (lastRevRow >= revStart) {
      cloneRowStyles(revWs, lastRevRow, targetRevRow, revMaxCol);
    }

    const writeRevCell = (colSpec: string | number | undefined, field: string, value: string | undefined) => {
      if (value === undefined) return;
      const idx = resolveColumnIndex(colSpec, revCols);
      if (!idx) return;
      const cell = revWs.getRow(targetRevRow).getCell(idx);
      const target = cell.isMerged && cell.master ? cell.master : cell;
      if (isFormulaCell(target)) {
        skippedFormulas.push({ address: `${revWs.name}!${target.address}`, row: targetRevRow, field: `revision.${field}` });
        return;
      }
      target.value = value;
    };

    const dateText = revisionEntry.date ?? new Date().toISOString().slice(0, 10);
    writeRevCell(cfg.dateColumn, 'date', dateText);
    writeRevCell(cfg.revisionColumn, 'revision', revisionEntry.revision);
    writeRevCell(cfg.summaryColumn, 'summary', revisionEntry.summary);
    writeRevCell(cfg.authorColumn, 'author', revisionEntry.author);
    revisionRowAppended = targetRevRow;
  }

  const outBuf = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer: outBuf, updatedRows, appendedRows, skippedFormulas, revisionRowAppended, warnings };
}

// ---------- DB-backed Template Mapping Service ----------

export async function inspectUploadedTemplate(ctx: Ctx, projectId: number, buffer: Buffer, fileName: string) {
  const m = await member(as(ctx.user), ctx.user, projectId);
  need(ctx.user, 'internal.read', m, 'inspect Excel templates');
  return inspectWorkbook(buffer, fileName);
}

export async function listTemplateMappings(user: User, projectId: number, customerName?: string) {
  const m = await member(as(user), user, projectId);
  need(user, 'internal.read', m, 'list template mappings');
  const params: unknown[] = [projectId];
  const custSql = customerName?.trim()
    ? `and lower(btrim(tm.customer_name)) = lower(btrim($${params.push(customerName.trim())}))`
    : '';
  return q(
    as(user),
    `select tm.id, tm.project_id, tm.name, tm.customer_name, tm.sheet_name,
       tm.header_row_start, tm.header_row_end, tm.data_start_row,
       tm.column_map_json, tm.revision_sheet_config_json,
       tm.template_file_name, tm.template_size, tm.template_sha256,
       tm.created_by, cu.name as created_by_name, tm.created_at,
       tm.updated_by, uu.name as updated_by_name, tm.updated_at
     from template_mappings tm
     join users cu on cu.id = tm.created_by
     left join users uu on uu.id = tm.updated_by
     where tm.project_id = $1 ${custSql}
     order by lower(tm.customer_name), lower(tm.name), tm.id desc`,
    params,
  );
}

export type TemplateMappingRow = {
  id: number;
  project_id: number;
  name: string;
  customer_name: string;
  sheet_name: string;
  header_row_start: number;
  header_row_end: number;
  data_start_row: number;
  column_map_json: ColumnMap;
  revision_sheet_config_json: RevisionSheetConfig | null;
  template_file_name: string;
  template_size: number;
  template_sha256: string;
  created_at?: Date | string;
  updated_at?: Date | string;
};

export async function createTemplateMapping(
  ctx: Ctx,
  projectId: number,
  i: Input,
  fileBuffer: Buffer,
  fileName: string,
): Promise<TemplateMappingRow & { warnings: string[]; hasProtectedSheets: boolean }> {
  const inspection = await inspectWorkbook(fileBuffer, fileName);
  const name = str(i, 'name', { min: 1, max: 160, label: 'Mapping name' });
  const customerName = optStr(i, 'customerName', 160, 'Customer name') ?? '';
  const sheetName = str(i, 'sheetName', { min: 1, max: 120, label: 'Sheet name' });
  if (!inspection.sheets.some((s) => s.name === sheetName)) {
    throw new AppError(400, `Worksheet "${sheetName}" does not exist in the uploaded template.`);
  }
  const headerRowStart = parsePosInt(i, 'headerRowStart', 'Header start row');
  const headerRowEnd = parsePosInt(i, 'headerRowEnd', 'Header end row');
  const dataStartRow = parsePosInt(i, 'dataStartRow', 'Data start row');
  if (headerRowEnd < headerRowStart) throw new AppError(400, 'Header end row must be >= header start row.');
  if (dataStartRow <= headerRowEnd) throw new AppError(400, 'Data start row must be after header end row.');
  const columnMap = validateColumnMap(i.columnMap ?? i.columnMapJson);
  const revConfig = validateRevisionConfig(i.revisionSheetConfig ?? i.revisionSheetConfigJson);
  if (revConfig && !inspection.sheets.some((s) => s.name === revConfig.sheetName)) {
    throw new AppError(400, `Revision history worksheet "${revConfig.sheetName}" does not exist in the uploaded template.`);
  }

  const key = randomUUID();
  const safeName = path.basename(fileName || 'template.xlsx').slice(0, 200);
  const sha256 = createHash('sha256').update(fileBuffer).digest('hex');

  // Verify access before writing the file to storage.
  need(ctx.user, 'reference.manage', await member(as(ctx.user), ctx.user, projectId), 'create template mappings');
  await putFile(key, fileBuffer);

  try {
    return await tx(ctx.user, async (db) => {
      need(ctx.user, 'reference.manage', await member(db, ctx.user, projectId, true), 'create template mappings');
      const saved = (await one<TemplateMappingRow>(
        db,
        `insert into template_mappings (
           project_id, name, customer_name, sheet_name,
           header_row_start, header_row_end, data_start_row,
           column_map_json, revision_sheet_config_json,
           template_file_name, template_storage_key, template_size, template_sha256,
           created_by, updated_by
         ) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14,$14)
         returning id, project_id, name, customer_name, sheet_name,
                   header_row_start, header_row_end, data_start_row,
                   column_map_json, revision_sheet_config_json,
                   template_file_name, template_size, template_sha256, created_at`,
        [
          projectId, name, customerName, sheetName,
          headerRowStart, headerRowEnd, dataStartRow,
          JSON.stringify(columnMap), revConfig ? JSON.stringify(revConfig) : null,
          safeName, key, fileBuffer.length, sha256,
          ctx.user.id,
        ],
      ))!;
      await audit(db, ctx, {
        project: projectId,
        entity: 'template_mapping',
        id: saved.id,
        action: 'CREATE',
        new: { name, customer_name: customerName, sheet_name: sheetName, template_file_name: safeName },
      });
      return { ...saved, warnings: inspection.warnings, hasProtectedSheets: inspection.hasProtectedSheets };
    });
  } catch (e) {
    await discardFile(key);
    throw e;
  }
}

export async function updateTemplateMapping(
  ctx: Ctx,
  mappingId: number,
  i: Input,
  fileBuffer?: Buffer,
  fileName?: string,
): Promise<TemplateMappingRow & { warnings: string[] }> {
  let newKey: string | null = null;
  let newMeta: { name: string; size: number; sha256: string } | null = null;
  let warnings: string[] = [];
  let newSheets: string[] | null = null;

  if (fileBuffer) {
    const inspection = await inspectWorkbook(fileBuffer, fileName ?? 'template.xlsx');
    warnings = inspection.warnings;
    newSheets = inspection.sheets.map((s) => s.name);
  }

  try {
    return await tx(ctx.user, async (db) => {
      const existing = await one(db, 'select * from template_mappings where id = $1 for update', [mappingId]);
      if (!existing) throw notFound();
      need(ctx.user, 'reference.manage', await member(db, ctx.user, existing.project_id, true), 'update template mappings');

      const name = i.name !== undefined ? str(i, 'name', { min: 1, max: 160, label: 'Mapping name' }) : existing.name;
      const customerName = i.customerName !== undefined ? (optStr(i, 'customerName', 160, 'Customer name') ?? '') : existing.customer_name;
      const sheetName = i.sheetName !== undefined ? str(i, 'sheetName', { min: 1, max: 120, label: 'Sheet name' }) : existing.sheet_name;
      if (newSheets && !newSheets.includes(sheetName)) {
        throw new AppError(400, `Worksheet "${sheetName}" does not exist in the uploaded template.`);
      }
      const headerRowStart = i.headerRowStart !== undefined ? parsePosInt(i, 'headerRowStart', 'Header start row') : existing.header_row_start;
      const headerRowEnd = i.headerRowEnd !== undefined ? parsePosInt(i, 'headerRowEnd', 'Header end row') : existing.header_row_end;
      const dataStartRow = i.dataStartRow !== undefined ? parsePosInt(i, 'dataStartRow', 'Data start row') : existing.data_start_row;
      if (headerRowEnd < headerRowStart) throw new AppError(400, 'Header end row must be >= header start row.');
      if (dataStartRow <= headerRowEnd) throw new AppError(400, 'Data start row must be after header end row.');

      const columnMap = (i.columnMap !== undefined || i.columnMapJson !== undefined)
        ? validateColumnMap(i.columnMap ?? i.columnMapJson)
        : existing.column_map_json;
      const revConfig = (i.revisionSheetConfig !== undefined || i.revisionSheetConfigJson !== undefined)
        ? validateRevisionConfig(i.revisionSheetConfig ?? i.revisionSheetConfigJson)
        : existing.revision_sheet_config_json;

      if (fileBuffer) {
        newKey = randomUUID();
        newMeta = {
          name: path.basename(fileName || existing.template_file_name).slice(0, 200),
          size: fileBuffer.length,
          sha256: createHash('sha256').update(fileBuffer).digest('hex'),
        };
        await putFile(newKey, fileBuffer);
      }

      const saved = (await one<TemplateMappingRow>(
        db,
        `update template_mappings set
           name = $2, customer_name = $3, sheet_name = $4,
           header_row_start = $5, header_row_end = $6, data_start_row = $7,
           column_map_json = $8::jsonb, revision_sheet_config_json = $9::jsonb,
           template_file_name = $10, template_storage_key = $11, template_size = $12, template_sha256 = $13,
           updated_by = $14, updated_at = now()
         where id = $1
         returning id, project_id, name, customer_name, sheet_name,
                   header_row_start, header_row_end, data_start_row,
                   column_map_json, revision_sheet_config_json,
                   template_file_name, template_size, template_sha256, updated_at`,
        [
          mappingId, name, customerName, sheetName,
          headerRowStart, headerRowEnd, dataStartRow,
          JSON.stringify(columnMap), revConfig ? JSON.stringify(revConfig) : null,
          newMeta?.name ?? existing.template_file_name,
          newKey ?? existing.template_storage_key,
          newMeta?.size ?? existing.template_size,
          newMeta?.sha256 ?? existing.template_sha256,
          ctx.user.id,
        ],
      ))!;

      await audit(db, ctx, {
        project: existing.project_id,
        entity: 'template_mapping',
        id: mappingId,
        action: 'UPDATE',
        old: { name: existing.name, customer_name: existing.customer_name, sheet_name: existing.sheet_name },
        new: { name, customer_name: customerName, sheet_name: sheetName },
      });
      return { ...saved, warnings };
    });
  } catch (e) {
    if (newKey) await discardFile(newKey);
    throw e;
  }
}

export async function deleteTemplateMapping(ctx: Ctx, mappingId: number) {
  return tx(ctx.user, async (db) => {
    const existing = await one(db, 'select id, project_id, name from template_mappings where id = $1 for update', [mappingId]);
    if (!existing) throw notFound();
    need(ctx.user, 'reference.manage', await member(db, ctx.user, existing.project_id, true), 'delete template mappings');
    await db.query('delete from template_mappings where id = $1', [mappingId]);
    await audit(db, ctx, {
      project: existing.project_id,
      entity: 'template_mapping',
      id: mappingId,
      action: 'DELETE',
      old: { name: existing.name },
    });
    return { ok: true };
  });
}

function specFromRow(row: Record<string, any>): TemplateMappingSpec {
  return {
    sheetName: row.sheet_name,
    headerRowStart: row.header_row_start,
    headerRowEnd: row.header_row_end,
    dataStartRow: row.data_start_row,
    columnMap: (row.column_map_json ?? {}) as ColumnMap,
    revisionSheetConfig: (row.revision_sheet_config_json ?? null) as RevisionSheetConfig | null,
  };
}

/** Imports comments from an uploaded `.xlsx` file using a saved `template_mappings` configuration. */
export async function importCommentsWithMapping(
  ctx: Ctx,
  mappingId: number,
  fileBuffer: Buffer,
  fileName: string,
  defaults: { defaultRevisionId?: number | null; defaultDiscipline?: string | null } = {},
) {
  const mappingRow = await one(as(ctx.user), 'select * from template_mappings where id = $1', [mappingId]);
  if (!mappingRow) throw notFound();
  need(ctx.user, 'comment.import', await member(as(ctx.user), ctx.user, mappingRow.project_id), 'import comments');

  const extracted = await extractRowsWithMapping(fileBuffer, specFromRow(mappingRow), fileName);

  return tx(ctx.user, async (db) => {
    need(ctx.user, 'comment.import', await member(db, ctx.user, mappingRow.project_id, true), 'import comments');
    const revisions = await q<{ id: number; rev: string; number: string }>(
      db,
      `select r.id, r.rev, d.number from revisions r join documents d on d.id = r.document_id where d.project_id = $1`,
      [mappingRow.project_id],
    );
    const defaultRev = defaults.defaultRevisionId
      ? revisions.find((r) => r.id === defaults.defaultRevisionId)
      : undefined;
    const defaultDisc = defaults.defaultDiscipline
      ? DISCIPLINES.find((x) => x.toLowerCase() === defaults.defaultDiscipline!.toLowerCase())
      : undefined;

    const insertedIds: number[] = [];
    const skipped: { rowNumber: number; reason: string }[] = [];

    for (const row of extracted.rows) {
      if (row.commentText.length < 10) {
        skipped.push({ rowNumber: row.rowNumber, reason: 'Comment text needs at least 10 characters.' });
        continue;
      }
      const matchedRev =
        (row.documentNumber && row.revision
          ? revisions.find(
              (r) =>
                r.number.toLowerCase() === row.documentNumber!.toLowerCase() &&
                r.rev.toLowerCase() === row.revision!.toLowerCase(),
            )
          : undefined) ?? defaultRev;
      if (!matchedRev) {
        skipped.push({
          rowNumber: row.rowNumber,
          reason: `Could not resolve document revision (${row.documentNumber ?? '?'} Rev ${row.revision ?? '?'}).`,
        });
        continue;
      }
      const matchedDisc =
        (row.discipline ? DISCIPLINES.find((x) => x.toLowerCase() === row.discipline!.toLowerCase()) : undefined) ??
        defaultDisc;
      if (!matchedDisc) {
        skipped.push({ rowNumber: row.rowNumber, reason: `Unknown discipline "${row.discipline ?? ''}".` });
        continue;
      }
      const priority = row.priority && (PRIORITIES as readonly string[]).includes(row.priority.toUpperCase())
        ? row.priority.toUpperCase()
        : null;
      const severity = row.severity && (SEVERITIES as readonly string[]).includes(row.severity.toUpperCase())
        ? row.severity.toUpperCase()
        : null;

      const payload: NewComment = {
        revisionId: matchedRev.id,
        text: row.commentText,
        discipline: matchedDisc,
        externalId: row.externalId,
        packageSystem: row.packageSystem,
        commentType: row.commentType,
        location: row.location,
        priority,
        severity,
        dueDate: row.dueDate,
        source: 'EXCEL',
      };
      insertedIds.push(await insertComment(db, ctx, payload, null));
    }

    await audit(db, ctx, {
      project: mappingRow.project_id,
      entity: 'template_import',
      id: mappingId,
      action: 'IMPORT',
      new: { file: fileName, imported: insertedIds.length, skipped: skipped.length, comment_ids: insertedIds },
    });

    return {
      imported: insertedIds.length,
      commentIds: insertedIds,
      skipped,
      warnings: extracted.warnings,
    };
  });
}

/** Exports project comments back into the ORIGINAL uploaded `.xlsx` template while preserving styles & formulas. */
export async function exportRoundTripWithMapping(
  ctx: Ctx,
  mappingId: number,
  opts: { revisionId?: number | null; revisionLabel?: string; summary?: string } = {},
) {
  const mappingRow = await one(as(ctx.user), 'select * from template_mappings where id = $1', [mappingId]);
  if (!mappingRow) throw notFound();
  need(ctx.user, 'internal.read', await member(as(ctx.user), ctx.user, mappingRow.project_id), 'export using template mapping');

  const originalBuffer = await getFile(mappingRow.template_storage_key);
  const params: unknown[] = [mappingRow.project_id];
  const revSql = opts.revisionId ? `and c.revision_id = $${params.push(validId({ r: opts.revisionId }, 'r', 'revision'))}` : '';

  const rows = await q(
    as(ctx.user),
    `select c.id, c.external_id, c.raw_text, c.status, c.discipline, c.location, c.severity, c.priority,
       c.package_system, c.comment_type, c.due_date, c.governing_ref,
       d.number as doc_number, r.rev, u.name as responsible,
       (select rs.body from responses rs where rs.comment_id = c.id order by (rs.state = 'APPROVED') desc, rs.version desc limit 1) as response_body,
       (select rs.disposition from responses rs where rs.comment_id = c.id order by (rs.state = 'APPROVED') desc, rs.version desc limit 1) as disposition
     from comments c
     join documents d on d.id = c.document_id
     join revisions r on r.id = c.revision_id
     left join users u on u.id = c.responsible_id
     where c.project_id = $1 and c.disposed_at is null ${revSql}
     order by c.id asc`,
    params,
  );

  const records: RoundTripRecord[] = rows.map((r) => ({
    rowKey: r.external_id ?? refOf(r.id),
    externalId: r.external_id ?? refOf(r.id),
    commentText: r.raw_text,
    responseText: r.response_body ?? '',
    status: label(r.status),
    discipline: r.discipline,
    documentNumber: r.doc_number,
    revision: r.rev,
    location: r.location ?? '',
    severity: r.severity ? label(r.severity) : '',
    priority: r.priority ? label(r.priority) : '',
    packageSystem: r.package_system ?? '',
    commentType: r.comment_type ?? '',
    dueDate: r.due_date ?? '',
    governingRef: r.governing_ref ?? '',
    disposition: r.disposition ? label(r.disposition) : '',
    responsible: r.responsible ?? '',
  }));

  const revisionEntry: RevisionHistoryEntry = {
    date: new Date().toISOString().slice(0, 10),
    revision: opts.revisionLabel?.trim() || `EXP-${new Date().toISOString().slice(0, 10)}`,
    summary: opts.summary?.trim() || `Round-trip export (${records.length} comment${records.length === 1 ? '' : 's'})`,
    author: ctx.user.name,
  };

  const result = await exportRoundTripWorkbook(
    originalBuffer,
    specFromRow(mappingRow),
    records,
    revisionEntry,
    mappingRow.template_file_name,
  );

  await auditExport(
    ctx,
    'template_mapping',
    mappingId,
    'EXPORT',
    new Map([
      [
        mappingRow.project_id,
        {
          format: 'xlsx',
          template: mappingRow.template_file_name,
          updated_rows: result.updatedRows,
          appended_rows: result.appendedRows,
          skipped_formulas: result.skippedFormulas.length,
          revision_row: result.revisionRowAppended,
        },
      ],
    ]),
  );

  const baseName = path.basename(mappingRow.template_file_name, path.extname(mappingRow.template_file_name));
  return {
    fileName: `${baseName}-roundtrip.xlsx`,
    ...result,
  };
}
