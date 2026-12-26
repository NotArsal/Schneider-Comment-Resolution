// Excel upload validation & hardening (Obs. #5).
// Inspects raw uploaded buffers BEFORE passing them to exceljs so encrypted/OLE2
// and macro-enabled workbooks are rejected early with clear user-facing errors.
import type ExcelJS from 'exceljs';
import { AppError } from '../errors.ts';

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_EMPTY_MAGIC = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const MACRO_EXT_RE = /\.(?:xlsm|xltm|xlsb)$/i;
const LEGACY_EXT_RE = /\.(?:xls|xlt)$/i;
const MACRO_ENTRY_RE = /(?:^|\/)(?:vbaproject\.bin|vbadata\.xml)$/i;
const ENCRYPTED_ENTRY_RE = /(?:^|\/)(?:encryptioninfo|encryptedpackage)$/i;

export type ZipInspection = {
  entries: string[];
  hasMacros: boolean;
  hasEncryptedPackage: boolean;
};

/**
 * Lists ZIP archive entry names by scanning Central Directory records (with Local File Header fallback).
 * Zero third-party dependencies; strictly read-only and bounds-checked against truncated buffers.
 */
export function listZipEntries(buffer: Buffer): string[] {
  const entries = new Set<string>();
  const len = buffer.length;

  // 1. Central Directory via End of Central Directory (EOCD) record (signature 0x06054b50).
  const minEocdPos = Math.max(0, len - 65557);
  let eocdPos = -1;
  for (let i = len - 22; i >= minEocdPos; i--) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      eocdPos = i;
      break;
    }
  }

  if (eocdPos >= 0 && eocdPos + 22 <= len) {
    const cdSize = buffer.readUInt32LE(eocdPos + 12);
    const cdOffset = buffer.readUInt32LE(eocdPos + 16);
    if (cdOffset !== 0xffffffff && cdSize !== 0xffffffff && cdOffset + cdSize <= len) {
      let pos = cdOffset;
      const end = cdOffset + cdSize;
      while (pos + 46 <= end) {
        if (
          buffer[pos] !== 0x50 ||
          buffer[pos + 1] !== 0x4b ||
          buffer[pos + 2] !== 0x01 ||
          buffer[pos + 3] !== 0x02
        ) {
          break;
        }
        const nameLen = buffer.readUInt16LE(pos + 28);
        const extraLen = buffer.readUInt16LE(pos + 30);
        const commentLen = buffer.readUInt16LE(pos + 32);
        const next = pos + 46 + nameLen + extraLen + commentLen;
        if (pos + 46 + nameLen > len || next <= pos) break;
        const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
        if (name) entries.add(name.replace(/\\/g, '/'));
        pos = next;
      }
    }
  }

  // 2. Also scan Local File Headers (0x04034b50) if Central Directory was missing/empty/corrupted.
  if (entries.size === 0) {
    let pos = 0;
    while (pos + 30 <= len) {
      if (
        buffer[pos] === 0x50 &&
        buffer[pos + 1] === 0x4b &&
        buffer[pos + 2] === 0x03 &&
        buffer[pos + 3] === 0x04
      ) {
        const compSize = buffer.readUInt32LE(pos + 18);
        const nameLen = buffer.readUInt16LE(pos + 26);
        const extraLen = buffer.readUInt16LE(pos + 28);
        if (pos + 30 + nameLen > len) break;
        const name = buffer.subarray(pos + 30, pos + 30 + nameLen).toString('utf8');
        if (name) entries.add(name.replace(/\\/g, '/'));
        const jump = 30 + nameLen + extraLen + compSize;
        if (compSize === 0 || jump <= 0 || pos + jump > len) {
          pos += 30 + nameLen + extraLen;
        } else {
          pos += jump;
        }
      } else {
        pos++;
      }
    }
  }

  return [...entries];
}

export function inspectZipBuffer(buffer: Buffer): ZipInspection {
  const entries = listZipEntries(buffer);
  // Only fall back to raw byte scanning when ZIP directory parsing found no entries (e.g. stripped headers),
  // so legitimate cell text mentioning "vbaProject.bin" inside a valid .xlsx is never falsely rejected.
  const hasMacros =
    entries.some((e) => MACRO_ENTRY_RE.test(e)) ||
    (entries.length === 0 && buffer.toString('latin1').toLowerCase().includes('vbaproject.bin'));
  const hasEncryptedPackage =
    entries.some((e) => ENCRYPTED_ENTRY_RE.test(e));
  return { entries, hasMacros, hasEncryptedPackage };
}

/**
 * Validates an uploaded Excel buffer BEFORE loading it into exceljs.
 * Throws `AppError(400, ...)` for empty, encrypted/OLE2, legacy binary, macro-enabled, or non-ZIP files.
 */
export function validateExcelBuffer(buffer: Buffer, fileName = ''): ZipInspection {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new AppError(400, 'The uploaded Excel file is empty.');
  }

  if (fileName && MACRO_EXT_RE.test(fileName.trim())) {
    throw new AppError(
      400,
      'Macro-enabled Excel files (.xlsm/.xltm/.xlsb) cannot be round-tripped safely because macros would be stripped. Save a copy as standard .xlsx without macros and upload that instead.',
    );
  }

  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(OLE2_MAGIC)) {
    throw new AppError(
      400,
      'This Excel file is password-protected/encrypted or in legacy binary format (OLE2) and cannot be round-tripped. Remove any password and save it as an unencrypted .xlsx file.',
    );
  }

  if (fileName && LEGACY_EXT_RE.test(fileName.trim())) {
    throw new AppError(
      400,
      'Legacy Excel files (.xls/.xlt) are not supported for style-preserving round-trip export. Save the workbook as .xlsx and try again.',
    );
  }

  const isZip =
    buffer.length >= 4 &&
    (buffer.subarray(0, 4).equals(ZIP_MAGIC) || buffer.subarray(0, 4).equals(ZIP_EMPTY_MAGIC));
  if (!isZip) {
    throw new AppError(
      400,
      'This file is not a valid .xlsx workbook (missing ZIP archive header). Save it as a standard .xlsx file and try again.',
    );
  }

  const zip = inspectZipBuffer(buffer);
  if (zip.hasEncryptedPackage) {
    throw new AppError(
      400,
      'This Excel file is password-protected/encrypted and cannot be read or round-tripped. Remove the password and upload an unencrypted .xlsx file.',
    );
  }

  if (zip.hasMacros) {
    throw new AppError(
      400,
      'This workbook contains VBA macros (xl/vbaProject.bin) and cannot be round-tripped safely because macros would be lost. Save a copy without macros as .xlsx and upload that instead.',
    );
  }

  return zip;
}

/**
 * Checks whether an exceljs worksheet has sheet-level protection enabled.
 * exceljs stores XML `<sheetProtection .../>` in `ws.sheetProtection` (internal model property).
 */
export function isWorksheetProtected(ws: ExcelJS.Worksheet): boolean {
  const sp = (ws as unknown as { sheetProtection?: { sheet?: boolean | number } | null }).sheetProtection;
  if (!sp) return false;
  return Boolean(sp.sheet);
}

/** Collects worksheet-level protection warnings for all sheets in a loaded workbook. */
export function detectWorkbookProtection(wb: ExcelJS.Workbook): {
  hasProtectedSheets: boolean;
  protectedSheets: string[];
  warnings: string[];
} {
  const protectedSheets: string[] = [];
  for (const ws of wb.worksheets) {
    if (isWorksheetProtected(ws)) protectedSheets.push(ws.name);
  }
  const warnings = protectedSheets.length
    ? [
        `Worksheet protection detected on: ${protectedSheets.join(', ')}. Round-trip updates may require unprotecting those sheets before editing in Excel.`,
      ]
    : [];
  return { hasProtectedSheets: protectedSheets.length > 0, protectedSheets, warnings };
}
