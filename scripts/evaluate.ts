// npm run ai:evaluate   Measures the AI against data/golden.json (17.4, 17.6) and writes data/evaluation.json.
// The bundled set is SYNTHETIC (written by a language model). It shows the pipeline works; only an approved set from
// real projects can show that the acceptance targets are met.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { classifyText, weights } from '../lib/classifier.ts';
import { EMBEDDING_MODEL, embedAll } from '../lib/embeddings.ts';
import { classifyByWords } from '../lib/text.ts';
import { CATEGORIES, type Category } from '../lib/training.ts';

type Case = { problem: string; resolution: string; governing_ref: string; similar_1: string; similar_2: string };
const golden = JSON.parse(readFileSync(new URL('../data/golden.json', import.meta.url), 'utf8')) as Record<Category, Case[]>;
const cases = CATEGORIES.flatMap((category) => (golden[category] ?? []).map((c) => ({ ...c, category })));
const texts = cases.flatMap((c) => [c.problem, c.similar_1, c.similar_2].map((text) => ({ text, category: c.category })));
const pct = (n: number, d: number) => +((100 * n) / d).toFixed(1);

const optional = (f: string) => { const u = new URL('../data/' + f, import.meta.url); return existsSync(u) ? JSON.parse(readFileSync(u, 'utf8')) : null; };
// A second, blind annotator. Where the two disagree, the label itself is in doubt.
const second = (optional('golden-labels.json')?.annotator?.labels ?? {}) as Record<string, string>;
const votes = (optional('votes.json') ?? { model: null, labels: {} }) as { model: string | null; labels: Record<string, string> };
const agreement = weights()?.agreement;

// ---- Classification, as the app does it: local classifier plus the language model's vote (kept in data/votes.json)
const results: ({ text: string; truth: Category; localCategory: Category } & Awaited<ReturnType<typeof classifyText>>)[] = [];
for (const t of texts) {
  const local = await classifyText(t.text), v = votes.labels[t.text] as Category | undefined;
  const use = agreement && v && CATEGORIES.includes(v) ? { ...local, category: v, confidence: v === local.category ? agreement.agree : agreement.disagree } : local;
  results.push({ text: t.text, ...use, localCategory: local.category, truth: t.category });
}
const right = (r: (typeof results)[number]) => r.category === r.truth;
const clear = results.filter((r) => second[r.text] === r.truth);
const band = (lo: number, hi: number) => { const x = results.filter((r) => r.confidence >= lo && r.confidence < hi); const y = x.filter((r) => second[r.text] === r.truth); return { count: x.length, accuracy: x.length ? pct(x.filter(right).length, x.length) : null, agreed: y.length ? pct(y.filter(right).length, y.length) : null }; };
const classification = {
  items: results.length, accuracy: pct(results.filter(right).length, results.length),
  agreed: { items: clear.length, accuracy: pct(clear.filter(right).length, clear.length) }, annotatorAgreement: Object.keys(second).length ? pct(clear.length, results.length) : null,
  localOnly: { accuracy: pct(results.filter((r) => r.localCategory === r.truth).length, results.length), agreed: pct(clear.filter((r) => r.localCategory === r.truth).length, clear.length) }, voter: votes.model,
  wordCountBaseline: pct(texts.filter((t) => classifyByWords(t.text).category === t.category).length, texts.length),
  highConfidence: band(0.85, 1.01), warning: band(0.7, 0.85), noSuggestion: band(0, 0.7),
  mistakes: results.filter((r) => !right(r)).map((r) => ({ text: r.text, expected: r.truth, got: r.category, confidence: +r.confidence.toFixed(2) })),
};

// ---- Retrieval: each rewritten comment should find its own case
const pool = await embedAll(cases.map((c) => c.problem));
const queries = cases.flatMap((c, i) => [c.similar_1, c.similar_2].map((text) => ({ text, want: i })));
const qv = await embedAll(queries.map((x) => x.text));
if (!pool || !qv) throw new Error('The embedding model is not available.');
const cos = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);
const ranked = (n: number, sameDiscipline: boolean) => cases.map((c, i) => ({ i, s: cos(qv[n], pool[i]) }))
  .filter((r) => !sameDiscipline || cases[r.i].category === cases[queries[n].want].category).sort((a, b) => b.s - a.s);
const hit = (k: number, same: boolean) => pct(queries.filter((x, n) => ranked(n, same).slice(0, k).some((r) => r.i === x.want)).length, queries.length);
const right1 = queries.map((x, n) => cos(qv[n], pool[x.want])).sort((a, b) => a - b);
const wrong = queries.map((x, n) => ranked(n, true).find((r) => r.i !== x.want)!.s).sort((a, b) => a - b);
const q = (a: number[], p: number) => +a[Math.floor(p * (a.length - 1))].toFixed(3);
const retrieval = {
  queries: queries.length, cases: cases.length,
  top1AllDisciplines: hit(1, false), top5AllDisciplines: hit(5, false), top1SameDiscipline: hit(1, true),
  similarityOfCorrectCase: { p5: q(right1, 0.05), median: q(right1, 0.5), p95: q(right1, 0.95) },
  similarityOfBestWrongCase: { p5: q(wrong, 0.05), median: q(wrong, 0.5), p95: q(wrong, 0.95) },
};

const report = { at: new Date().toISOString(), set: 'SYNTHETIC', embeddingModel: EMBEDDING_MODEL, classifier: weights()?.version ?? 'word counts', classification, retrieval };
if (!process.argv.includes('--dry')) writeFileSync(new URL('../data/evaluation.json', import.meta.url), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, classification: { ...classification, mistakes: `${classification.mistakes.length} (see data/evaluation.json)` } }, null, 1));
