// Unit tests for scripts/benchmark.ts: metric math edge cases, CSV/JSON validation, and offline runner wiring.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SchemaError,
  computeBinaryMetrics,
  computeCitationMetrics,
  loadDataset,
  normalizeCitationSet,
  parseCsv,
  runBenchmark,
  validateDataset,
} from '../scripts/benchmark.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('binary metrics: standard TP/FP/FN/TN and failing case IDs', () => {
  const m = computeBinaryMetrics([
    { id: 'A', expected: true, predicted: true },
    { id: 'B', expected: true, predicted: true },
    { id: 'C', expected: false, predicted: true },
    { id: 'D', expected: true, predicted: false },
    { id: 'E', expected: false, predicted: false },
  ]);
  assert.equal(m.total, 5);
  assert.equal(m.tp, 2);
  assert.equal(m.fp, 1);
  assert.equal(m.fn, 1);
  assert.equal(m.tn, 1);
  assert.ok(Math.abs(m.precision - 2 / 3) < 1e-12);
  assert.ok(Math.abs(m.recall - 2 / 3) < 1e-12);
  assert.ok(Math.abs(m.f1 - 2 / 3) < 1e-12);
  assert.deepEqual(m.falsePositives, ['C']);
  assert.deepEqual(m.falseNegatives, ['D']);
});

test('binary metrics: empty input returns zeros without NaN', () => {
  const m = computeBinaryMetrics([]);
  assert.deepEqual(m, {
    total: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    tn: 0,
    precision: 0,
    recall: 0,
    f1: 0,
    falsePositives: [],
    falseNegatives: [],
  });
});

test('binary metrics: zero TP with empty positive predictions returns zeros', () => {
  const m = computeBinaryMetrics([
    { id: 'FN-1', expected: true, predicted: false },
    { id: 'TN-1', expected: false, predicted: false },
  ]);
  assert.equal(m.tp, 0);
  assert.equal(m.fp, 0);
  assert.equal(m.fn, 1);
  assert.equal(m.tn, 1);
  assert.equal(m.precision, 0);
  assert.equal(m.recall, 0);
  assert.equal(m.f1, 0);
  assert.deepEqual(m.falsePositives, []);
  assert.deepEqual(m.falseNegatives, ['FN-1']);
});

test('binary metrics: zero TP with only false positives returns zeros', () => {
  const m = computeBinaryMetrics([
    { id: 'FP-1', expected: false, predicted: true },
    { id: 'FN-1', expected: true, predicted: false },
  ]);
  assert.equal(m.tp, 0);
  assert.equal(m.precision, 0);
  assert.equal(m.recall, 0);
  assert.equal(m.f1, 0);
  assert.deepEqual(m.falsePositives, ['FP-1']);
  assert.deepEqual(m.falseNegatives, ['FN-1']);
});

test('binary metrics: all true negatives returns zeros without NaN', () => {
  const m = computeBinaryMetrics([
    { id: 'TN-1', expected: false, predicted: false },
    { id: 'TN-2', expected: false, predicted: false },
  ]);
  assert.equal(m.tn, 2);
  assert.equal(m.precision, 0);
  assert.equal(m.recall, 0);
  assert.equal(m.f1, 0);
});

test('citation metrics: empty dataset returns zeros without NaN', () => {
  const m = computeCitationMetrics([]);
  assert.equal(m.total, 0);
  assert.equal(m.exactMatches, 0);
  assert.equal(m.exactMatchRate, 0);
  assert.equal(m.normalizedMatches, 0);
  assert.equal(m.normalizedMatchRate, 0);
  assert.deepEqual(m.exactOnlyMismatches, []);
  assert.deepEqual(m.falsePositives, []);
  assert.deepEqual(m.falseNegatives, []);
  assert.deepEqual(m.failures, []);
});

test('citation metrics: distinguishes exact vs normalized matches and FP/FN IDs', () => {
  assert.deepEqual(normalizeCitationSet([' [D12] ', 'k3', 'd12']), ['d12', 'k3']);

  const m = computeCitationMetrics([
    { id: 'EXACT', expected: ['D12', 'K3'], predicted: ['D12', 'K3'] },
    { id: 'FMT', expected: ['K3', '[D12]'], predicted: ['D12', 'K3'] },
    { id: 'FP', expected: ['D12'], predicted: ['D12', 'D99'] },
    { id: 'FN', expected: ['Clause 4.2.1'], predicted: [] },
    { id: 'BOTH', expected: ['D1'], predicted: ['D2'] },
  ]);
  assert.equal(m.total, 5);
  assert.equal(m.exactMatches, 1);
  assert.equal(m.normalizedMatches, 2);
  assert.ok(Math.abs(m.exactMatchRate - 0.2) < 1e-12);
  assert.ok(Math.abs(m.normalizedMatchRate - 0.4) < 1e-12);
  assert.deepEqual(m.exactOnlyMismatches, ['FMT']);
  assert.deepEqual(m.falsePositives, ['FP', 'BOTH']);
  assert.deepEqual(m.falseNegatives, ['FN', 'BOTH']);
  assert.deepEqual(m.failures, ['FP', 'FN', 'BOTH']);
});

test('templates: JSON and CSV templates pass schema validation', () => {
  const jsonDs = loadDataset(path.join(ROOT, 'benchmarks/templates/dataset.template.json'));
  const csvDs = loadDataset(path.join(ROOT, 'benchmarks/templates/dataset.template.csv'));
  assert.equal(jsonDs.cases.length, 3);
  assert.equal(csvDs.cases.length, 3);
  assert.deepEqual(
    jsonDs.cases.map((c) => [c.id, c.task]),
    csvDs.cases.map((c) => [c.id, c.task]),
  );
});

test('CSV parser handles quotes, escaped quotes, commas, and BOM', () => {
  const csv = '\uFEFFid,task,text,sources,expected_citations\r\nC1,citation,"See ""Spec"", [D12]",D12,D12\r\n';
  const parsed = parseCsv(csv);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].text, 'See "Spec", [D12]');
});

test('schema validation rejects duplicate IDs, invalid tasks, and malformed CSV', () => {
  assert.throws(
    () => validateDataset({ version: '1.0', name: 'bad', cases: [] }),
    SchemaError,
  );
  assert.throws(
    () =>
      validateDataset({
        cases: [
          { id: 'X1', task: 'conflict', text_a: 'a', text_b: 'b', expected_conflict: true },
          { id: 'X1', task: 'conflict', text_a: 'c', text_b: 'd', expected_conflict: false },
        ],
      }),
    /duplicate case ID/i,
  );
  assert.throws(
    () => validateDataset({ cases: [{ id: 'X2', task: 'unknown' }] }),
    /must be one of/i,
  );
  assert.throws(
    () => validateDataset({ cases: [{ id: 'X3', task: 'citation', text: 'hi', sources: ['D1'], expected_citations: [], page: -1 }] }),
    /positive integer/i,
  );
  assert.throws(() => parseCsv('id,task\nC1,"unclosed'), SchemaError);
  assert.throws(() => parseCsv('id,task,text\nC1,citation,"foo"bar'), /after closing quote/i);
  assert.throws(() => parseCsv('id,task,__proto__\nC1,citation,x'), /disallowed column/i);
});

test('empty external IDs normalize to null so they do not falsely match as duplicates', async () => {
  const ds = validateDataset({
    cases: [
      {
        id: 'DUP-EMPTY-EXT',
        task: 'duplicate',
        candidate_text: 'Cable tray support spacing is missing from the layout.',
        existing_text: 'Transformer oil level gauge alarm contact is not shown.',
        candidate_external_id: '   ',
        existing_external_id: '',
        expected_duplicate: false,
      },
    ],
  });
  const report = await runBenchmark(ds, { inputPath: 'inline', embeddings: false });
  assert.equal(report.metrics.duplicate.fp, 0);
  assert.equal(report.metrics.duplicate.tn, 1);
});

test('CSV parser reports accurate physical line numbers when blank lines are present', () => {
  const csv = 'id,task,text\n\nC1,citation,"line1\nline2"\nC2,citation\n';
  assert.throws(() => parseCsv(csv), /CSV line 5/);
});

test('runBenchmark wires directly to repo functions with zero DB mutations (no-embeddings mode)', async () => {
  const ds = loadDataset(path.join(ROOT, 'benchmarks/templates/dataset.template.json'));
  const report = await runBenchmark(ds, { inputPath: 'template', embeddings: false });
  assert.equal(report.config.embeddingsEnabled, false);
  assert.equal(report.metrics.duplicate.tp, 1);
  assert.equal(report.metrics.citation.exactMatches, 1);
  assert.equal(report.metrics.conflict.tp, 1);
});
