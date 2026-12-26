// Standalone Validation / Benchmark Drop-In Harness.
// Measures system accuracy on labeled JSON or CSV datasets using the repo's real functions:
//   - Duplicate detection:  lib/comments.ts (findDuplicates, NEAR_DUPLICATE, DUPLICATE_SIMILARITY)
//                           + lib/text.ts (normalize) + lib/embeddings.ts (embedAll, local ONNX only)
//   - Citation extraction:  lib/ai.ts (bracketTags, citations)
//   - Numeric conflicts:    lib/text.ts (valueConflicts)
//
// Zero database mutations and zero external API/LLM calls.
// Usage:
//   node scripts/benchmark.ts --input benchmarks/synthetic.json [--out report.json] [--no-embeddings]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { QueryResult } from 'pg';
import { bracketTags, citations } from '../lib/ai.ts';
import { DUPLICATE_SIMILARITY, NEAR_DUPLICATE, findDuplicates, type Duplicate } from '../lib/comments.ts';
import type { Db } from '../lib/db.ts';
import { EMBEDDING_MODEL, embedAll } from '../lib/embeddings.ts';
import { normalize, valueConflicts } from '../lib/text.ts';

// ---------- Dataset types ----------

export type DuplicateCase = {
  id: string;
  task: 'duplicate';
  candidate_text: string;
  existing_text: string;
  candidate_external_id?: string | null;
  existing_external_id?: string | null;
  same_document?: boolean;
  same_revision?: boolean;
  existing_rev?: string;
  expected_duplicate: boolean;
  notes?: string;
};

export type CitationCase = {
  id: string;
  task: 'citation';
  text: string;
  sources: string[];
  expected_citations: string[];
  expected_unknown?: string[];
  page?: number | null;
  clause?: string | null;
  notes?: string;
};

export type ConflictCase = {
  id: string;
  task: 'conflict';
  text_a: string;
  text_b: string;
  expected_conflict: boolean;
  expected_units?: string[];
  notes?: string;
};

export type BenchmarkCase = DuplicateCase | CitationCase | ConflictCase;

export type BenchmarkDataset = {
  version: string;
  name: string;
  description?: string;
  cases: BenchmarkCase[];
};

// ---------- Metric types ----------

export type BinaryMetrics = {
  total: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number;
  recall: number;
  f1: number;
  falsePositives: string[];
  falseNegatives: string[];
};

export type CitationMetrics = {
  total: number;
  exactMatches: number;
  exactMatchRate: number;
  normalizedMatches: number;
  normalizedMatchRate: number;
  exactOnlyMismatches: string[];
  falsePositives: string[];
  falseNegatives: string[];
  failures: string[];
};

export type DuplicateCaseResult = {
  id: string;
  expected: boolean;
  predicted: boolean;
  outcome: 'TP' | 'FP' | 'FN' | 'TN';
  matchKind: Duplicate['match_kind'] | null;
  similarity: number | null;
  thresholdUsed: number;
  sameRevision: boolean;
  sameDocument: boolean;
  notes?: string;
};

export type CitationCaseResult = {
  id: string;
  expected: string[];
  predicted: string[];
  unknown: string[];
  expectedUnknown?: string[];
  exactMatch: boolean;
  normalizedMatch: boolean;
  hasFalsePositive: boolean;
  hasFalseNegative: boolean;
  notes?: string;
};

export type ConflictCaseResult = {
  id: string;
  expected: boolean;
  predicted: boolean;
  outcome: 'TP' | 'FP' | 'FN' | 'TN';
  detected: { unit: string; here: string[]; there: string[] }[];
  expectedUnits?: string[];
  notes?: string;
};

export type BenchmarkReport = {
  at: string;
  input: string;
  dataset: { name: string; version: string; description?: string; totalCases: number };
  config: {
    embeddingsEnabled: boolean;
    embeddingModel: string | null;
    nearDuplicateFloor: number;
    duplicateSimilarityFloor: number;
    citationEngine: string;
    conflictEngine: string;
  };
  metrics: {
    duplicate: BinaryMetrics;
    citation: CitationMetrics;
    conflict: BinaryMetrics;
  };
  results: {
    duplicate: DuplicateCaseResult[];
    citation: CitationCaseResult[];
    conflict: ConflictCaseResult[];
  };
};

// ---------- Pure metric helpers ----------

export function computeBinaryMetrics(
  items: { id: string; expected: boolean; predicted: boolean }[],
): BinaryMetrics {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  const falsePositives: string[] = [];
  const falseNegatives: string[] = [];

  for (const item of items) {
    if (item.expected && item.predicted) tp++;
    else if (!item.expected && item.predicted) {
      fp++;
      falsePositives.push(item.id);
    } else if (item.expected && !item.predicted) {
      fn++;
      falseNegatives.push(item.id);
    } else tn++;
  }

  const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

  return { total: items.length, tp, fp, fn, tn, precision, recall, f1, falsePositives, falseNegatives };
}

export function normalizeCitationToken(raw: string): string {
  return raw
    .trim()
    .replace(/^\[+|\]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeCitationSet(values: string[]): string[] {
  return [...new Set(values.map(normalizeCitationToken).filter(Boolean))].sort();
}

export function computeCitationMetrics(
  items: { id: string; expected: string[]; predicted: string[] }[],
): CitationMetrics {
  let exactMatches = 0;
  let normalizedMatches = 0;
  const exactOnlyMismatches: string[] = [];
  const falsePositives: string[] = [];
  const falseNegatives: string[] = [];
  const failures: string[] = [];

  for (const item of items) {
    const exactMatch =
      item.expected.length === item.predicted.length &&
      item.expected.every((v, idx) => v === item.predicted[idx]);
    const expNorm = normalizeCitationSet(item.expected);
    const predNorm = normalizeCitationSet(item.predicted);
    const normalizedMatch =
      expNorm.length === predNorm.length && expNorm.every((v, idx) => v === predNorm[idx]);

    const expSet = new Set(expNorm);
    const predSet = new Set(predNorm);
    const hasFP = predNorm.some((v) => !expSet.has(v));
    const hasFN = expNorm.some((v) => !predSet.has(v));

    if (exactMatch) exactMatches++;
    if (normalizedMatch) normalizedMatches++;
    if (!exactMatch && normalizedMatch) exactOnlyMismatches.push(item.id);
    if (hasFP) falsePositives.push(item.id);
    if (hasFN) falseNegatives.push(item.id);
    if (!normalizedMatch) failures.push(item.id);
  }

  const total = items.length;
  return {
    total,
    exactMatches,
    exactMatchRate: total === 0 ? 0 : exactMatches / total,
    normalizedMatches,
    normalizedMatchRate: total === 0 ? 0 : normalizedMatches / total,
    exactOnlyMismatches,
    falsePositives,
    falseNegatives,
    failures,
  };
}

// ---------- CSV parsing ----------

export class SchemaError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`Schema validation failed (${errors.length} error${errors.length === 1 ? '' : 's'}):\n  - ${errors.join('\n  - ')}`);
    this.name = 'SchemaError';
    this.errors = errors;
  }
}

export function parseCsv(content: string): { headers: string[]; rows: Record<string, string>[] } {
  const input = content.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  const rowLineNumbers: number[] = [];
  let field = '';
  let inQuotes = false;
  let afterQuote = false;
  let lineNo = 1;
  let rowStartLine = 1;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
          afterQuote = true;
        }
      } else {
        if (ch === '\r') {
          if (input[i + 1] === '\n') i++;
          lineNo++;
          field += '\n';
        } else {
          if (ch === '\n') lineNo++;
          field += ch;
        }
      }
      continue;
    }

    if (afterQuote) {
      if (ch === ',') {
        row.push(field);
        field = '';
        afterQuote = false;
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && input[i + 1] === '\n') i++;
        row.push(field);
        field = '';
        afterQuote = false;
        if (row.some((c) => c.trim().length > 0)) {
          records.push(row);
          rowLineNumbers.push(rowStartLine);
        }
        row = [];
        lineNo++;
        rowStartLine = lineNo;
      } else {
        throw new SchemaError([`Malformed CSV: unexpected character ${JSON.stringify(ch)} after closing quote at line ${lineNo}.`]);
      }
      continue;
    }

    if (ch === '"') {
      if (field.length > 0) throw new SchemaError([`Malformed CSV: unexpected quote inside unquoted field at line ${lineNo}.`]);
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim().length > 0)) {
        records.push(row);
        rowLineNumbers.push(rowStartLine);
      }
      row = [];
      lineNo++;
      rowStartLine = lineNo;
    } else {
      field += ch;
    }
  }

  if (inQuotes) throw new SchemaError(['Malformed CSV: unclosed double quote at end of file.']);
  row.push(field);
  if (row.some((c) => c.trim().length > 0)) {
    records.push(row);
    rowLineNumbers.push(rowStartLine);
  }

  if (records.length === 0) throw new SchemaError(['CSV file is empty.']);

  const headers = records[0].map((h) => h.trim());
  const errors: string[] = [];
  const seenHeaders = new Set<string>();
  const reservedHeaders = new Set(['__proto__', 'constructor', 'prototype']);
  for (const h of headers) {
    if (!h) errors.push('CSV header row contains an empty column name.');
    else if (reservedHeaders.has(h)) errors.push(`CSV header row contains disallowed column name "${h}".`);
    else if (seenHeaders.has(h)) errors.push(`CSV header row contains duplicate column "${h}".`);
    seenHeaders.add(h);
  }
  if (!seenHeaders.has('id')) errors.push('CSV is missing required header column "id".');
  if (!seenHeaders.has('task')) errors.push('CSV is missing required header column "task".');
  if (errors.length) throw new SchemaError(errors);

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < records.length; r++) {
    const rec = records[r];
    if (rec.length !== headers.length) {
      errors.push(`CSV line ${rowLineNumbers[r]}: expected ${headers.length} columns, got ${rec.length}.`);
      continue;
    }
    const obj: Record<string, string> = Object.create(null);
    for (let c = 0; c < headers.length; c++) obj[headers[c]] = rec[c];
    rows.push(obj);
  }
  if (errors.length) throw new SchemaError(errors);

  return { headers, rows };
}

function parseCsvBool(raw: string | undefined, label: string, errors: string[]): boolean | undefined {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  errors.push(`${label}: expected boolean (true/false/1/0), got "${raw ?? ''}".`);
  return undefined;
}

function parseCsvOptBool(raw: string | undefined, label: string, errors: string[]): boolean | undefined {
  const v = (raw ?? '').trim();
  if (!v) return undefined;
  return parseCsvBool(v, label, errors);
}

function parseCsvList(raw: string | undefined): string[] {
  const v = (raw ?? '').trim();
  if (!v) return [];
  return v.split(';').map((s) => s.trim()).filter(Boolean);
}

function csvRowsToRawDataset(rows: Record<string, string>[], filePath: string): unknown {
  const errors: string[] = [];
  const cases: Record<string, unknown>[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const rowLabel = `CSV row ${i + 2} (id=${r.id?.trim() || '<empty>'})`;
    const task = (r.task ?? '').trim().toLowerCase();
    const base: Record<string, unknown> = {
      id: (r.id ?? '').trim(),
      task,
      ...(r.notes?.trim() ? { notes: r.notes.trim() } : {}),
    };

    if (task === 'duplicate') {
      base.candidate_text = r.candidate_text ?? '';
      base.existing_text = r.existing_text ?? '';
      if (r.candidate_external_id?.trim()) base.candidate_external_id = r.candidate_external_id.trim();
      if (r.existing_external_id?.trim()) base.existing_external_id = r.existing_external_id.trim();
      const sameDoc = parseCsvOptBool(r.same_document, `${rowLabel}.same_document`, errors);
      if (sameDoc !== undefined) base.same_document = sameDoc;
      const sameRev = parseCsvOptBool(r.same_revision, `${rowLabel}.same_revision`, errors);
      if (sameRev !== undefined) base.same_revision = sameRev;
      if (r.existing_rev?.trim()) base.existing_rev = r.existing_rev.trim();
      base.expected_duplicate = parseCsvBool(r.expected_duplicate, `${rowLabel}.expected_duplicate`, errors);
    } else if (task === 'citation') {
      base.text = r.text ?? '';
      base.sources = parseCsvList(r.sources);
      base.expected_citations = parseCsvList(r.expected_citations);
      if (r.expected_unknown?.trim()) base.expected_unknown = parseCsvList(r.expected_unknown);
      if (r.page?.trim()) {
        const n = Number(r.page.trim());
        base.page = Number.isNaN(n) ? r.page.trim() : n;
      }
      if (r.clause?.trim()) base.clause = r.clause.trim();
    } else if (task === 'conflict') {
      base.text_a = r.text_a ?? '';
      base.text_b = r.text_b ?? '';
      base.expected_conflict = parseCsvBool(r.expected_conflict, `${rowLabel}.expected_conflict`, errors);
      if (r.expected_units?.trim()) base.expected_units = parseCsvList(r.expected_units);
    }
    cases.push(base);
  }

  if (errors.length) throw new SchemaError(errors);
  return { version: '1.0', name: path.basename(filePath), cases };
}

// ---------- Schema validation ----------

const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

export function validateDataset(raw: unknown): BenchmarkDataset {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SchemaError(['Dataset root must be a JSON object.']);
  }

  const obj = raw as Record<string, unknown>;
  const version = obj.version === undefined ? '1.0' : obj.version;
  const name = obj.name === undefined ? 'unnamed' : obj.name;

  if (typeof version !== 'string' || !version.trim()) errors.push('Top-level "version" must be a non-empty string.');
  if (typeof name !== 'string' || !name.trim()) errors.push('Top-level "name" must be a non-empty string.');
  if (obj.description !== undefined && typeof obj.description !== 'string') errors.push('Top-level "description" must be a string.');
  if (!Array.isArray(obj.cases)) {
    errors.push('Top-level "cases" must be an array.');
    throw new SchemaError(errors);
  }
  if (obj.cases.length === 0) errors.push('Top-level "cases" must contain at least one test case.');

  const seenIds = new Set<string>();
  const validCases: BenchmarkCase[] = [];

  for (let i = 0; i < obj.cases.length; i++) {
    const entry = obj.cases[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`cases[${i}]: must be an object.`);
      continue;
    }
    const c = entry as Record<string, unknown>;
    const label = `cases[${i}]${isNonEmptyString(c.id) ? ` (${c.id.trim()})` : ''}`;

    if (!isNonEmptyString(c.id)) {
      errors.push(`${label}.id: must be a non-empty string.`);
    } else if (seenIds.has(c.id.trim())) {
      errors.push(`${label}.id: duplicate case ID "${c.id.trim()}".`);
    } else {
      seenIds.add(c.id.trim());
    }

    if (c.notes !== undefined && typeof c.notes !== 'string') {
      errors.push(`${label}.notes: must be a string.`);
    }

    if (c.task === 'duplicate') {
      if (!isNonEmptyString(c.candidate_text)) errors.push(`${label}.candidate_text: must be a non-empty string.`);
      if (!isNonEmptyString(c.existing_text)) errors.push(`${label}.existing_text: must be a non-empty string.`);
      if (c.candidate_external_id !== undefined && c.candidate_external_id !== null && typeof c.candidate_external_id !== 'string') {
        errors.push(`${label}.candidate_external_id: must be a string or null.`);
      }
      if (c.existing_external_id !== undefined && c.existing_external_id !== null && typeof c.existing_external_id !== 'string') {
        errors.push(`${label}.existing_external_id: must be a string or null.`);
      }
      if (c.same_document !== undefined && typeof c.same_document !== 'boolean') errors.push(`${label}.same_document: must be a boolean.`);
      if (c.same_revision !== undefined && typeof c.same_revision !== 'boolean') errors.push(`${label}.same_revision: must be a boolean.`);
      if (c.existing_rev !== undefined && typeof c.existing_rev !== 'string') errors.push(`${label}.existing_rev: must be a string.`);
      if (typeof c.expected_duplicate !== 'boolean') errors.push(`${label}.expected_duplicate: must be a boolean.`);
      validCases.push({
        id: isNonEmptyString(c.id) ? c.id.trim() : '',
        task: 'duplicate',
        candidate_text: String(c.candidate_text ?? ''),
        existing_text: String(c.existing_text ?? ''),
        candidate_external_id: typeof c.candidate_external_id === 'string' && c.candidate_external_id.trim() ? c.candidate_external_id.trim() : null,
        existing_external_id: typeof c.existing_external_id === 'string' && c.existing_external_id.trim() ? c.existing_external_id.trim() : null,
        same_document: (c.same_document as boolean | undefined) ?? true,
        same_revision: (c.same_revision as boolean | undefined) ?? false,
        existing_rev: (c.existing_rev as string | undefined) ?? 'A',
        expected_duplicate: Boolean(c.expected_duplicate),
        ...(typeof c.notes === 'string' ? { notes: c.notes } : {}),
      });
    } else if (c.task === 'citation') {
      if (!isNonEmptyString(c.text)) errors.push(`${label}.text: must be a non-empty string.`);
      if (!isStringArray(c.sources)) errors.push(`${label}.sources: must be an array of strings.`);
      if (!isStringArray(c.expected_citations)) errors.push(`${label}.expected_citations: must be an array of strings.`);
      if (c.expected_unknown !== undefined && !isStringArray(c.expected_unknown)) errors.push(`${label}.expected_unknown: must be an array of strings.`);
      if (c.page !== undefined && c.page !== null && (typeof c.page !== 'number' || !Number.isInteger(c.page) || c.page < 1)) {
        errors.push(`${label}.page: must be a positive integer or null.`);
      }
      if (c.clause !== undefined && c.clause !== null && typeof c.clause !== 'string') errors.push(`${label}.clause: must be a string or null.`);
      validCases.push({
        id: isNonEmptyString(c.id) ? c.id.trim() : '',
        task: 'citation',
        text: String(c.text ?? ''),
        sources: isStringArray(c.sources) ? c.sources : [],
        expected_citations: isStringArray(c.expected_citations) ? c.expected_citations : [],
        ...(isStringArray(c.expected_unknown) ? { expected_unknown: c.expected_unknown } : {}),
        ...(c.page !== undefined ? { page: c.page as number | null } : {}),
        ...(c.clause !== undefined ? { clause: c.clause as string | null } : {}),
        ...(typeof c.notes === 'string' ? { notes: c.notes } : {}),
      });
    } else if (c.task === 'conflict') {
      if (!isNonEmptyString(c.text_a)) errors.push(`${label}.text_a: must be a non-empty string.`);
      if (!isNonEmptyString(c.text_b)) errors.push(`${label}.text_b: must be a non-empty string.`);
      if (typeof c.expected_conflict !== 'boolean') errors.push(`${label}.expected_conflict: must be a boolean.`);
      if (c.expected_units !== undefined && !isStringArray(c.expected_units)) errors.push(`${label}.expected_units: must be an array of strings.`);
      validCases.push({
        id: isNonEmptyString(c.id) ? c.id.trim() : '',
        task: 'conflict',
        text_a: String(c.text_a ?? ''),
        text_b: String(c.text_b ?? ''),
        expected_conflict: Boolean(c.expected_conflict),
        ...(isStringArray(c.expected_units) ? { expected_units: c.expected_units } : {}),
        ...(typeof c.notes === 'string' ? { notes: c.notes } : {}),
      });
    } else {
      errors.push(`${label}.task: must be one of "duplicate", "citation", "conflict" (got ${JSON.stringify(c.task)}).`);
    }
  }

  if (errors.length) throw new SchemaError(errors);
  return {
    version: version as string,
    name: name as string,
    ...(typeof obj.description === 'string' ? { description: obj.description } : {}),
    cases: validCases,
  };
}

export function loadDataset(filePath: string): BenchmarkDataset {
  if (!existsSync(filePath)) throw new SchemaError([`Input file not found: ${filePath}`]);
  const ext = path.extname(filePath).toLowerCase();
  const content = readFileSync(filePath, 'utf8');
  if (ext === '.json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (e) {
      throw new SchemaError([`Invalid JSON in ${filePath}: ${e instanceof Error ? e.message : String(e)}`]);
    }
    return validateDataset(parsed);
  }
  if (ext === '.csv') {
    const { rows } = parseCsv(content);
    return validateDataset(csvRowsToRawDataset(rows, filePath));
  }
  throw new SchemaError([`Unsupported input extension "${ext}". Use .json or .csv.`]);
}

// ---------- In-memory read-only Db adapter for lib/comments.ts#findDuplicates ----------

type MemoryComment = {
  id: number;
  project_id: number;
  document_id: number;
  revision_id: number;
  rev: string;
  rev_status: string;
  external_id: string | null;
  raw_text: string;
  normalized_text: string;
  status: string;
  embedding: number[] | null;
  embedding_model: string | null;
};

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Pure read-only in-memory Db satisfying the exact parameter contract of
 * `findDuplicates(db, p)` in lib/comments.ts (zero Postgres connection, zero mutations).
 */
function makeReadOnlyMemoryDb(existing: MemoryComment): Db {
  return {
    async query(sql: string, params: unknown[] = []): Promise<QueryResult> {
      if (!/^\s*select\b/i.test(sql)) {
        throw new Error('Benchmark memory Db is strictly read-only.');
      }
      if (params.length !== 9) {
        throw new Error(`findDuplicates SQL parameter contract changed: expected 9 params, got ${params.length}.`);
      }
      const projectId = params[0] as number;
      const externalId = params[1] as string | null;
      const documentId = params[2] as number;
      const revisionId = params[3] as number;
      const normalizedText = params[4] as string;
      const queryVecJson = params[5] as string | null;
      const model = params[6] as string;
      const nearFloor = params[7] as number;
      const dupFloor = params[8] as number;
      const queryVec = queryVecJson ? (JSON.parse(queryVecJson) as number[]) : null;

      const sameExt = existing.external_id !== null && externalId !== null && existing.external_id === externalId;
      const sameText = existing.document_id === documentId && existing.normalized_text === normalizedText;
      const sameRevision = existing.revision_id === revisionId;
      const sim =
        queryVec && existing.embedding && existing.embedding_model === model
          ? cosineSimilarity(queryVec, existing.embedding)
          : null;
      const matched =
        existing.project_id === projectId &&
        (sameExt ||
          (existing.document_id === documentId &&
            (sameText || (sim !== null && sim >= (sameRevision ? nearFloor : dupFloor)))));

      const rows = matched
        ? [
            {
              id: existing.id,
              raw_text: existing.raw_text,
              status: existing.status,
              document_id: existing.document_id,
              rev: existing.rev,
              rev_status: existing.rev_status,
              same_revision: sameRevision,
              same_ext: sameExt,
              same_text: sameText,
              sim,
            },
          ]
        : [];
      return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] };
    },
  };
}

// ---------- Runner ----------

export async function runBenchmark(
  dataset: BenchmarkDataset,
  opts: { inputPath: string; embeddings?: boolean } = { inputPath: '' },
): Promise<BenchmarkReport> {
  const wantEmbeddings = opts.embeddings !== false && process.env.EMBEDDINGS !== 'off';
  // Keep embeddings strictly local/offline — never download models or make external requests.
  process.env.MODELS_OFFLINE ??= 'true';

  const dupCases = dataset.cases.filter((c): c is DuplicateCase => c.task === 'duplicate');
  const citCases = dataset.cases.filter((c): c is CitationCase => c.task === 'citation');
  const confCases = dataset.cases.filter((c): c is ConflictCase => c.task === 'conflict');

  // Batch-embed all unique duplicate texts once via the repo's local embedder.
  const vecMap = new Map<string, number[]>();
  let embeddingsEnabled = false;
  if (wantEmbeddings && dupCases.length > 0) {
    const uniqueTexts = [...new Set(dupCases.flatMap((c) => [c.existing_text, c.candidate_text]))];
    const vectors = await embedAll(uniqueTexts);
    if (vectors && vectors.length === uniqueTexts.length) {
      embeddingsEnabled = true;
      uniqueTexts.forEach((t, idx) => vecMap.set(t, vectors[idx]));
    }
  }

  // 1. Duplicate detection via lib/comments.ts#findDuplicates
  const dupResults: DuplicateCaseResult[] = [];
  for (let i = 0; i < dupCases.length; i++) {
    const c = dupCases[i];
    const sameDoc = c.same_document ?? true;
    const sameRev = c.same_revision ?? false;
    const existing: MemoryComment = {
      id: i + 1,
      project_id: 1,
      document_id: 1,
      revision_id: 1,
      rev: c.existing_rev ?? 'A',
      rev_status: sameRev ? 'CURRENT' : 'SUPERSEDED',
      external_id: c.existing_external_id ?? null,
      raw_text: c.existing_text,
      normalized_text: normalize(c.existing_text),
      status: 'NEW',
      embedding: embeddingsEnabled ? (vecMap.get(c.existing_text) ?? null) : null,
      embedding_model: embeddingsEnabled ? EMBEDDING_MODEL : null,
    };
    const db = makeReadOnlyMemoryDb(existing);
    const hits = await findDuplicates(db, {
      projectId: 1,
      documentId: sameDoc ? 1 : 2,
      revisionId: sameRev ? 1 : 2,
      externalId: c.candidate_external_id ?? null,
      text: c.candidate_text,
      vector: embeddingsEnabled ? (vecMap.get(c.candidate_text) ?? null) : null,
    });
    const predicted = hits.length > 0;
    const outcome = c.expected_duplicate
      ? predicted ? 'TP' : 'FN'
      : predicted ? 'FP' : 'TN';
    dupResults.push({
      id: c.id,
      expected: c.expected_duplicate,
      predicted,
      outcome,
      matchKind: hits[0]?.match_kind ?? null,
      similarity: hits[0]?.similarity ?? null,
      thresholdUsed: sameRev ? NEAR_DUPLICATE : DUPLICATE_SIMILARITY,
      sameRevision: sameRev,
      sameDocument: sameDoc,
      ...(c.notes ? { notes: c.notes } : {}),
    });
  }

  // 2. Citation extraction via lib/ai.ts#bracketTags + #citations
  const citResults: CitationCaseResult[] = [];
  for (const c of citCases) {
    const sourceObjs = c.sources.map((tag) => ({ tag }));
    const tagged = bracketTags(c.text, sourceObjs);
    const { cited, unknown } = citations(tagged, sourceObjs);
    const exactMatch =
      c.expected_citations.length === cited.length &&
      c.expected_citations.every((v, idx) => v === cited[idx]);
    const expNorm = normalizeCitationSet(c.expected_citations);
    const predNorm = normalizeCitationSet(cited);
    const normalizedMatch =
      expNorm.length === predNorm.length && expNorm.every((v, idx) => v === predNorm[idx]);
    const expSet = new Set(expNorm);
    const predSet = new Set(predNorm);
    citResults.push({
      id: c.id,
      expected: c.expected_citations,
      predicted: cited,
      unknown,
      ...(c.expected_unknown ? { expectedUnknown: c.expected_unknown } : {}),
      exactMatch,
      normalizedMatch,
      hasFalsePositive: predNorm.some((v) => !expSet.has(v)),
      hasFalseNegative: expNorm.some((v) => !predSet.has(v)),
      ...(c.notes ? { notes: c.notes } : {}),
    });
  }

  // 3. Numeric conflict detection via lib/text.ts#valueConflicts
  const confResults: ConflictCaseResult[] = [];
  for (const c of confCases) {
    const detected = valueConflicts(c.text_a, c.text_b);
    const predicted = detected.length > 0;
    const outcome = c.expected_conflict
      ? predicted ? 'TP' : 'FN'
      : predicted ? 'FP' : 'TN';
    confResults.push({
      id: c.id,
      expected: c.expected_conflict,
      predicted,
      outcome,
      detected,
      ...(c.expected_units ? { expectedUnits: c.expected_units } : {}),
      ...(c.notes ? { notes: c.notes } : {}),
    });
  }

  return {
    at: new Date().toISOString(),
    input: opts.inputPath,
    dataset: {
      name: dataset.name,
      version: dataset.version,
      ...(dataset.description ? { description: dataset.description } : {}),
      totalCases: dataset.cases.length,
    },
    config: {
      embeddingsEnabled,
      embeddingModel: embeddingsEnabled ? EMBEDDING_MODEL : null,
      nearDuplicateFloor: NEAR_DUPLICATE,
      duplicateSimilarityFloor: DUPLICATE_SIMILARITY,
      citationEngine: 'lib/ai.ts#bracketTags + lib/ai.ts#citations',
      conflictEngine: 'lib/text.ts#valueConflicts',
    },
    metrics: {
      duplicate: computeBinaryMetrics(dupResults),
      citation: computeCitationMetrics(citResults),
      conflict: computeBinaryMetrics(confResults),
    },
    results: {
      duplicate: dupResults,
      citation: citResults,
      conflict: confResults,
    },
  };
}

// ---------- Presentation ----------

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const fmtIds = (ids: string[]) => (ids.length ? ids.join(', ') : 'none');

export function formatSummary(report: BenchmarkReport): string {
  const { duplicate: d, citation: c, conflict: x } = report.metrics;
  const lines: string[] = [];
  lines.push(`Benchmark Report — ${report.dataset.name} (v${report.dataset.version})`);
  lines.push(`Input: ${report.input} | Total cases: ${report.dataset.totalCases}`);
  lines.push(
    `Embeddings: ${report.config.embeddingsEnabled ? `ON (${report.config.embeddingModel})` : 'OFF (exact + external ID only)'}` +
      ` | Floors: same-rev=${report.config.nearDuplicateFloor}, cross-rev=${report.config.duplicateSimilarityFloor}`,
  );
  lines.push('');

  // Duplicate & Conflict table
  lines.push('Task                  | Cases | TP | FP | FN | Precision | Recall | F1');
  lines.push('----------------------+-------+----+----+----+-----------+--------+-------');
  const row = (label: string, m: BinaryMetrics) =>
    `${label.padEnd(21)} | ${String(m.total).padStart(5)} | ${String(m.tp).padStart(2)} | ${String(m.fp).padStart(2)} | ${String(m.fn).padStart(2)} | ${pct(m.precision).padStart(9)} | ${pct(m.recall).padStart(6)} | ${pct(m.f1).padStart(5)}`;
  lines.push(row('Duplicate Detection', d));
  lines.push(row('Conflict Detection', x));
  lines.push('');

  // Citation accuracy table
  lines.push('Citation Accuracy     | Cases | Exact Match       | Normalized Match');
  lines.push('----------------------+-------+-------------------+------------------');
  const exactCell = `${c.exactMatches}/${c.total} (${pct(c.exactMatchRate)})`;
  const normCell = `${c.normalizedMatches}/${c.total} (${pct(c.normalizedMatchRate)})`;
  lines.push(`Source-Tag Extraction | ${String(c.total).padStart(5)} | ${exactCell.padEnd(17)} | ${normCell}`);
  lines.push('');

  // Failing case IDs for immediate debugging
  lines.push('Failing Cases:');
  lines.push(`  Duplicate FP : ${fmtIds(d.falsePositives)}`);
  lines.push(`  Duplicate FN : ${fmtIds(d.falseNegatives)}`);
  lines.push(`  Citation  FP : ${fmtIds(c.falsePositives)}`);
  lines.push(`  Citation  FN : ${fmtIds(c.falseNegatives)}`);
  if (c.exactOnlyMismatches.length) {
    lines.push(`  Citation fmt : ${fmtIds(c.exactOnlyMismatches)} (normalized match, exact format/order differed)`);
  }
  lines.push(`  Conflict  FP : ${fmtIds(x.falsePositives)}`);
  lines.push(`  Conflict  FN : ${fmtIds(x.falseNegatives)}`);

  return lines.join('\n');
}

// ---------- CLI ----------

function parseArgs(argv: string[]): { input: string; out?: string; embeddings: boolean; help: boolean } {
  let input = '';
  let out: string | undefined;
  let embeddings = true;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--no-embeddings') {
      embeddings = false;
    } else if (arg === '--input') {
      const next = argv[++i];
      if (!next || next.startsWith('--')) throw new Error('Flag --input requires a file path.');
      input = next;
    } else if (arg === '--out') {
      const next = argv[++i];
      if (!next || next.startsWith('--')) throw new Error('Flag --out requires an output file path.');
      out = next;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { input, out, embeddings, help };
}

const USAGE = `Usage: node scripts/benchmark.ts --input <path-to-json-or-csv> [--out <path-to-report.json>] [--no-embeddings]

Options:
  --input <path>   Required. Path to labeled benchmark dataset (.json or .csv).
  --out <path>     Optional. Write detailed JSON report to this path.
  --no-embeddings  Optional. Disable local ONNX embeddings (tests exact + external ID fallback).
  -h, --help       Show this help message.`;

async function main() {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`Error: ${e instanceof Error ? e.message : String(e)}\n\n${USAGE}`);
    process.exit(1);
  }

  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (!args.input) {
    console.error(`Error: --input is required.\n\n${USAGE}`);
    process.exit(1);
  }

  const inputPath = path.resolve(args.input);
  let dataset: BenchmarkDataset;
  try {
    dataset = loadDataset(inputPath);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }

  const report = await runBenchmark(dataset, { inputPath: args.input, embeddings: args.embeddings });
  console.log(formatSummary(report));

  if (args.out) {
    const outPath = path.resolve(args.out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`\nWrote JSON report to ${args.out}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : String(e));
    process.exit(1);
  });
}
