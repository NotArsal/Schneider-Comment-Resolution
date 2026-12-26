// Generic Excel workbook inspector (Obs. #5).
// Uses exceljs with zero hardcoded sheet names, column letters, or customer-specific layouts.
import ExcelJS from 'exceljs';
import { AppError } from '../errors.ts';
import { detectWorkbookProtection, isWorksheetProtected, validateExcelBuffer } from './validate.ts';

export type ResolvedColumn = {
  index: number;
  letter: string;
  header: string;
  parts: string[];
};

export type FormulaCellInfo = {
  address: string;
  row: number;
  column: number;
  formula: string;
};

export type SheetInspection = {
  name: string;
  index: number;
  state: string;
  protected: boolean;
  rowCount: number;
  columnCount: number;
  headerRowStart: number;
  headerRowEnd: number;
  dataStartRow: number;
  columns: ResolvedColumn[];
  merges: string[];
  formulaCount: number;
  formulas: FormulaCellInfo[];
  sampleRows: { rowNumber: number; values: Record<string, string | number | boolean | null> }[];
};

export type WorkbookInspection = {
  sheetCount: number;
  hasProtectedSheets: boolean;
  protectedSheets: string[];
  warnings: string[];
  sheets: SheetInspection[];
};

export function columnIndexToLetter(index: number): string {
  let n = index;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function columnLetterToIndex(letter: string): number {
  const clean = letter.trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(clean)) return 0;
  let col = 0;
  for (let i = 0; i < clean.length; i++) {
    col = col * 26 + (clean.charCodeAt(i) - 64);
  }
  return col;
}

/** Converts an exceljs CellValue to a plain display string (never returns raw objects). */
export function cellDisplayText(cell: ExcelJS.Cell): string {
  const v = cell.value;
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) {
      return v.richText.map((part) => part.text).join('').replace(/\s+/g, ' ').trim();
    }
    if ('formula' in v || 'sharedFormula' in v) {
      const res = (v as { result?: unknown }).result;
      if (res === null || res === undefined) return '';
      if (res instanceof Date) return res.toISOString().slice(0, 10);
      if (typeof res === 'object' && 'error' in (res as Record<string, unknown>)) return '';
      return String(res).replace(/\s+/g, ' ').trim();
    }
    if ('result' in v) {
      const res = v.result;
      if (res === null || res === undefined) return '';
      return res instanceof Date ? res.toISOString().slice(0, 10) : String(res).replace(/\s+/g, ' ').trim();
    }
    if ('text' in v) return String(v.text ?? '').replace(/\s+/g, ' ').trim();
    if ('hyperlink' in v) return String((v as { text?: string; hyperlink?: string }).text ?? (v as { hyperlink?: string }).hyperlink ?? '').trim();
    return '';
  }
  return String(v).replace(/\s+/g, ' ').trim();
}

/** Converts an exceljs cell to a JSON-serializable primitive for previews. */
export function cellPreviewValue(cell: ExcelJS.Cell): string | number | boolean | null {
  const v = cell.value;
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('formula' in v || 'sharedFormula' in v) {
      const res = (v as { result?: unknown }).result;
      if (typeof res === 'number' || typeof res === 'boolean') return res;
      if (res instanceof Date) return res.toISOString().slice(0, 10);
      if (res !== null && res !== undefined && typeof res !== 'object') return String(res);
      return null;
    }
  }
  const text = cellDisplayText(cell);
  return text === '' ? null : text;
}

/** Parses an A1 range like "A1:C2" into 1-based row/column bounds. */
export function parseRange(range: string): { top: number; left: number; bottom: number; right: number } | null {
  const m = range.match(/^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i);
  if (!m) return null;
  const c1 = columnLetterToIndex(m[1]);
  const r1 = Number(m[2]);
  const c2 = m[3] ? columnLetterToIndex(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) : r1;
  if (!c1 || !r1 || !c2 || !r2) return null;
  return {
    top: Math.min(r1, r2),
    left: Math.min(c1, c2),
    bottom: Math.max(r1, r2),
    right: Math.max(c1, c2),
  };
}

/** Resolves flattened column headers across `[headerRowStart..headerRowEnd]` using `cell.master`. */
export function resolveHeadersForRange(
  ws: ExcelJS.Worksheet,
  headerRowStart: number,
  headerRowEnd: number,
  maxCol: number,
): ResolvedColumn[] {
  const cols: ResolvedColumn[] = [];
  for (let c = 1; c <= maxCol; c++) {
    const parts: string[] = [];
    for (let r = headerRowStart; r <= headerRowEnd; r++) {
      const cell = ws.getRow(r).getCell(c);
      const effective = cell.isMerged && cell.master ? cell.master : cell;
      const text = cellDisplayText(effective);
      if (!text) continue;
      if (parts[parts.length - 1] !== text) parts.push(text);
    }
    const letter = columnIndexToLetter(c);
    cols.push({
      index: c,
      letter,
      header: parts.length ? parts.join(' > ') : `Column ${letter}`,
      parts,
    });
  }
  return cols;
}

/** Detects single-row or multi-row header range without hardcoded row assumptions. */
export function detectHeaderRange(
  ws: ExcelJS.Worksheet,
  merges: string[],
  maxCol: number,
): { headerRowStart: number; headerRowEnd: number } {
  const scanLimit = Math.min(Math.max(ws.rowCount, 1), 30);
  const parsedMerges = merges.map(parseRange).filter((x): x is NonNullable<typeof x> => x !== null);

  const rowStats = (r: number) => {
    const distinct = new Set<string>();
    let nonEmpty = 0;
    let formulaCells = 0;
    for (let c = 1; c <= maxCol; c++) {
      const cell = ws.getRow(r).getCell(c);
      if (cell.type === ExcelJS.ValueType.Formula) formulaCells++;
      const eff = cell.isMerged && cell.master ? cell.master : cell;
      const txt = cellDisplayText(eff);
      if (txt) {
        nonEmpty++;
        distinct.add(txt);
      }
    }
    const hasHorizMerge = parsedMerges.some((m) => m.top <= r && m.bottom >= r && m.right > m.left);
    const hasVertMergeDown = parsedMerges.some((m) => m.top <= r && m.bottom > r);
    const isFullBanner =
      parsedMerges.some((m) => m.top === r && m.bottom === r && m.right - m.left + 1 >= Math.max(2, Math.floor(maxCol * 0.6))) &&
      distinct.size === 1;
    return { nonEmpty, distinctCount: distinct.size, formulaCells, hasHorizMerge, hasVertMergeDown, isFullBanner };
  };

  let start = 0;
  let firstNonEmpty = 0;
  for (let r = 1; r <= scanLimit; r++) {
    const s = rowStats(r);
    if (s.nonEmpty === 0) continue;
    if (!firstNonEmpty) firstNonEmpty = r;
    if (s.isFullBanner) continue;
    // Accept a row with >=2 distinct values, or a group header merge over multiple columns.
    if (s.distinctCount >= 2 || (s.hasHorizMerge && s.nonEmpty >= 2)) {
      start = r;
      break;
    }
  }
  if (!start) {
    start = firstNonEmpty || 1;
    return { headerRowStart: start, headerRowEnd: start };
  }

  let end = start;
  const maxHeaderEnd = Math.min(ws.rowCount, start + 4);
  while (end < maxHeaderEnd) {
    const cur = rowStats(end);
    const next = rowStats(end + 1);
    if (next.nonEmpty === 0 || next.formulaCells > 0) break;

    const mergeExtendsDown = parsedMerges.some((m) => m.top >= start && m.top <= end && m.bottom > end);
    const horizParentHasMoreDistinctChildren =
      cur.hasHorizMerge && next.distinctCount > cur.distinctCount && next.distinctCount >= 2;
    if (mergeExtendsDown || horizParentHasMoreDistinctChildren) {
      end++;
    } else {
      break;
    }
  }

  return { headerRowStart: start, headerRowEnd: end };
}

/** Loads and validates an `.xlsx` buffer via exceljs. */
export async function loadValidatedWorkbook(buffer: Buffer, fileName = ''): Promise<ExcelJS.Workbook> {
  validateExcelBuffer(buffer, fileName);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new AppError(
      400,
      'This Excel file could not be read. It may be damaged, encrypted, or not a valid .xlsx workbook.',
    );
  }
  if (wb.worksheets.length === 0) {
    throw new AppError(400, 'The workbook contains no worksheets.');
  }
  return wb;
}

const MAX_FORMULA_REPORT = 500;
const SAMPLE_ROW_LIMIT = 5;

/** Inspects any `.xlsx` buffer and returns layout metadata, resolved headers, merges, formulas, and 5-row preview. */
export async function inspectWorkbook(buffer: Buffer, fileName = ''): Promise<WorkbookInspection> {
  const wb = await loadValidatedWorkbook(buffer, fileName);
  const protection = detectWorkbookProtection(wb);
  const sheets: SheetInspection[] = [];

  wb.worksheets.forEach((ws, idx) => {
    const merges = [...(ws.model.merges ?? [])];
    const rowCount = ws.rowCount;
    const maxCol = Math.max(ws.columnCount, ws.actualColumnCount, 1);

    const { headerRowStart, headerRowEnd } = detectHeaderRange(ws, merges, maxCol);
    const columns = resolveHeadersForRange(ws, headerRowStart, headerRowEnd, maxCol);
    const dataStartRow = headerRowEnd + 1;

    const formulas: FormulaCellInfo[] = [];
    let formulaCount = 0;
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        if (cell.type === ExcelJS.ValueType.Formula) {
          formulaCount++;
          if (formulas.length < MAX_FORMULA_REPORT) {
            const val = cell.value as { formula?: string; sharedFormula?: string };
            formulas.push({
              address: cell.address,
              row: rowNumber,
              column: colNumber,
              formula: val.formula ?? (val.sharedFormula ? `[shared:${val.sharedFormula}]` : ''),
            });
          }
        }
      });
    });

    const sampleRows: SheetInspection['sampleRows'] = [];
    for (let r = dataStartRow; r <= rowCount && sampleRows.length < SAMPLE_ROW_LIMIT; r++) {
      const row = ws.getRow(r);
      const values: Record<string, string | number | boolean | null> = {};
      let hasAny = false;
      let hasFormula = false;
      let hasNonFormula = false;
      for (const col of columns) {
        const cell = row.getCell(col.index);
        const eff = cell.isMerged && cell.master ? cell.master : cell;
        const isF = eff.type === ExcelJS.ValueType.Formula || (typeof eff.value === 'object' && eff.value !== null && ('formula' in eff.value || 'sharedFormula' in eff.value));
        const val = cellPreviewValue(eff);
        values[col.letter] = val;
        if (isF) hasFormula = true;
        else if (val !== null) hasNonFormula = true;
        if (val !== null) hasAny = true;
      }
      // Skip formula-only summary rows (e.g. SUM totals) from data row preview.
      if (hasFormula && !hasNonFormula) continue;
      if (hasAny) sampleRows.push({ rowNumber: r, values });
    }

    sheets.push({
      name: ws.name,
      index: idx,
      state: ws.state,
      protected: isWorksheetProtected(ws),
      rowCount,
      columnCount: maxCol,
      headerRowStart,
      headerRowEnd,
      dataStartRow,
      columns,
      merges,
      formulaCount,
      formulas,
      sampleRows,
    });
  });

  return {
    sheetCount: sheets.length,
    hasProtectedSheets: protection.hasProtectedSheets,
    protectedSheets: protection.protectedSheets,
    warnings: protection.warnings,
    sheets,
  };
}
