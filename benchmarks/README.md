# Benchmark Harness

Standalone CLI harness (`scripts/benchmark.ts`) for evaluating deterministic comment-resolution accuracy against labeled JSON or CSV datasets. Zero database mutations and zero external API/LLM calls.

## Wired Repo Functions

| Task | Repo Function(s) | Notes |
| --- | --- | --- |
| `duplicate` | `lib/comments.ts` (`findDuplicates`, `NEAR_DUPLICATE`, `DUPLICATE_SIMILARITY`), `lib/text.ts` (`normalize`), `lib/embeddings.ts` (`embedAll`) | Executes `findDuplicates` against a read-only in-memory `Db` stub using the local offline `Xenova/all-MiniLM-L6-v2` model. Pass `--no-embeddings` to evaluate the exact-text + external-ID fallback only. |
| `citation` | `lib/ai.ts` (`bracketTags`, `citations`) | Extracts source tags (`[D12]`, `[K3]`, including comma-separated lists and bare tags present in `sources`). **Note:** the repo does not currently have a free-text clause/page-number extractor (e.g. `"Clause 4.2.1, p. 12"`); page numbers come from PDF page structure in `lib/pdf.ts` / `lib/references.ts`. |
| `conflict` | `lib/text.ts` (`valueConflicts`) | Pure deterministic sentence-level numeric conflict check (requires ≥ 3 shared non-numeric stemmed tokens, same normalized unit string, and disjoint numeric values). |

## Running

```bash
# Default synthetic dataset
npm run benchmark

# Custom JSON or CSV dataset with JSON report output
node scripts/benchmark.ts --input path/to/dataset.json --out benchmarks/report.json
node scripts/benchmark.ts --input path/to/dataset.csv --out benchmarks/report.json

# Exact + external-ID duplicate mode only (no local ONNX embedding model)
node scripts/benchmark.ts --input benchmarks/synthetic.json --no-embeddings
```

The CLI exits with a non-zero exit code (`1`) if the input file is missing, unreadable, uses an unsupported extension, or fails schema validation.

## Templates

- JSON: [`templates/dataset.template.json`](./templates/dataset.template.json)
- CSV: [`templates/dataset.template.csv`](./templates/dataset.template.csv)
- Synthetic example: [`synthetic.json`](./synthetic.json)

## Dataset Schema

### JSON Top-Level Fields

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `version` | `string` | No (default `"1.0"`) | Schema/dataset version label. |
| `name` | `string` | No (default `"unnamed"`) | Display name printed in the report. |
| `description` | `string` | No | Optional human-readable notes about the dataset source. |
| `cases` | `array` | Yes | Non-empty list of labeled benchmark cases. |

### Common Case Fields (all tasks)

| Field / CSV Column | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Unique non-empty case identifier (printed on failures). |
| `task` | `"duplicate" \| "citation" \| "conflict"` | Yes | Selects which repo function evaluates the row. |
| `notes` | `string` | No | Optional context shown in the JSON report. |

### `duplicate` Case Fields

| Field / CSV Column | Type | Required | Description |
| --- | --- | --- | --- |
| `candidate_text` | `string` | Yes | Incoming review comment text being checked. |
| `existing_text` | `string` | Yes | Prior comment text already on record. |
| `candidate_external_id` | `string \| null` | No | Optional customer/external ID on the incoming comment. |
| `existing_external_id` | `string \| null` | No | Optional customer/external ID on the existing comment. |
| `same_document` | `boolean` | No (default `true`) | Whether both comments belong to the same document. |
| `same_revision` | `boolean` | No (default `false`) | `true` applies `NEAR_DUPLICATE` (0.95); `false` applies `DUPLICATE_SIMILARITY` (0.78). |
| `existing_rev` | `string` | No (default `"A"`) | Revision label for the existing comment. |
| `expected_duplicate` | `boolean` | Yes | Ground-truth label (`true` if duplicate/repeat, else `false`). |

### `citation` Case Fields

| Field / CSV Column | Type | Required | Description |
| --- | --- | --- | --- |
| `text` | `string` | Yes | Draft, response, or comment text containing citations. |
| `sources` | `string[]` (CSV: `;`-delimited) | Yes | Valid source tags available in context (e.g. `D12;K3`). |
| `expected_citations` | `string[]` (CSV: `;`-delimited) | Yes | Expected extracted citation strings (empty for none expected). |
| `expected_unknown` | `string[]` (CSV: `;`-delimited) | No | Optional expected tags cited in text that are absent from `sources`. |
| `page` | positive `integer \| null` | No | Optional reference page metadata for customer exports. |
| `clause` | `string \| null` | No | Optional reference clause/section metadata for customer exports. |

Citation accuracy reports two rates:
- **Exact match rate**: `predicted` equals `expected_citations` element-by-element (exact case, brackets, and order).
- **Normalized match rate**: deduplicated, sorted set equality after trimming whitespace, stripping outer `[]`, collapsing internal spaces, and lowercasing.

### `conflict` Case Fields

| Field / CSV Column | Type | Required | Description |
| --- | --- | --- | --- |
| `text_a` | `string` | Yes | First statement (e.g. earlier case resolution or proposed value). |
| `text_b` | `string` | Yes | Second statement (e.g. current approved project document). |
| `expected_conflict` | `boolean` | Yes | Ground-truth label (`true` if numeric values disagree). |
| `expected_units` | `string[]` (CSV: `;`-delimited) | No | Optional expected conflicting unit symbols (recorded in JSON report). |

### CSV Formatting Notes

- UTF-8 encoded with header row (RFC-4180 quoting supported for commas, quotes, and newlines).
- Required headers: `id`, `task` (plus the required columns for each task present in the file).
- Booleans accept `true`/`false`/`1`/`0` (case-insensitive).
- List columns (`sources`, `expected_citations`, `expected_unknown`, `expected_units`) use `;` as delimiter (empty cell = `[]`).
