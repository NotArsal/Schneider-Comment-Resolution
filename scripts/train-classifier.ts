// npm run ai:train   Trains the category classifier on lib/training.ts and data/training.json, and writes data/classifier.json.
// It never uses data/golden.json, which is only for measuring.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { EMBEDDING_MODEL, embedAll } from '../lib/embeddings.ts';
import { blend, countWords, scores, train, wordScores, type Agreement, type Mix } from '../lib/classifier.ts';
import { CATEGORIES, TRAINING } from '../lib/training.ts';

const read = (f: string) => { const u = new URL('../data/' + f, import.meta.url); return existsSync(u) ? JSON.parse(readFileSync(u, 'utf8')) : null; };
const extra = (read('training.json') ?? {}) as Record<string, string[]>;
const votes = (read('votes.json')?.labels ?? {}) as Record<string, string>;
const rows = CATEGORIES.flatMap((c, y) => [...TRAINING[c], ...(extra[c] ?? [])].map((text) => ({ text, y })));
const xs = await embedAll(rows.map((r) => r.text));
if (!xs) throw new Error('The embedding model is not available.');
const ys = rows.map((r) => r.y);
const argmax = (a: number[]) => a.indexOf(Math.max(...a));

// Seven-fold cross-validation: every example is judged by a model that has not seen it.
const FOLDS = 7, fold = (i: number) => (i * 5) % FOLDS;
type Held = { i: number; meaning: number[]; words: number[]; y: number };
const held = (l2: number) => {
  const out: Held[] = [];
  for (let f = 0; f < FOLDS; f++) {
    const keep = (_: unknown, i: number) => fold(i) !== f;
    const m = train(xs.filter(keep), ys.filter(keep), l2), c = countWords(rows.filter(keep));
    rows.forEach((r, i) => { if (fold(i) === f) out.push({ i, meaning: scores(m, xs[i]), words: wordScores(c, r.text), y: r.y }); });
  }
  return out;
};
let best: { l2: number; mix: Mix; loss: number; o: Held[] } | null = null;
for (const l2 of [1e-3, 3e-3, 1e-2]) {
  const o = held(l2);
  for (const share of [0, 0.25, 0.4, 0.5, 0.6, 0.75, 1]) for (const wordTemperature of [1, 1.5, 2, 3, 4]) for (const meaningTemperature of [0.15, 0.2, 0.3, 0.4, 0.6, 0.8]) {
    const mix = { share, wordTemperature, meaningTemperature };
    const loss = o.reduce((a, r) => a - Math.log(blend(r.meaning, r.words, mix)[r.y] + 1e-9), 0) / o.length;
    if (!best || loss < best.loss) best = { l2, mix, loss, o };
  }
}
const picked = best!.o.map((r) => ({ ...r, got: argmax(blend(r.meaning, r.words, best!.mix)) }));
const accuracy = picked.filter((r) => r.got === r.y).length / picked.length;

// How often is the language model right when it agrees, or not, with a classifier that has not seen the example?
const voted = picked.filter((r) => CATEGORIES.includes(votes[rows[r.i].text] as never));
const agree = voted.filter((r) => votes[rows[r.i].text] === CATEGORIES[r.got]), disagree = voted.filter((r) => votes[rows[r.i].text] !== CATEGORIES[r.got]);
const right = (a: typeof voted) => (a.length ? a.filter((r) => votes[rows[r.i].text] === CATEGORIES[r.y]).length / a.length : 0);
const agreement: Agreement | null = voted.length >= 100 ? { agree: right(agree), disagree: right(disagree), agreed: agree.length, disagreed: disagree.length } : null;

const { w, b } = train(xs, ys, best!.l2);
const round = (v: number) => +v.toFixed(5);
const version = createHash('sha256').update(JSON.stringify([rows, EMBEDDING_MODEL, best!.mix, agreement])).digest('hex').slice(0, 8);
writeFileSync(new URL('../data/classifier.json', import.meta.url), JSON.stringify({
  version, embeddingModel: EMBEDDING_MODEL, w: w.map((r) => r.map(round)), b: b.map(round), words: countWords(rows), mix: best!.mix, agreement,
  report: { trainedOn: rows.length, crossValidatedAccuracy: round(accuracy), l2: best!.l2 },
}));
console.log(`${rows.length} examples, cross-validated accuracy ${(accuracy * 100).toFixed(1)}%, mix ${JSON.stringify(best!.mix)}, agreement ${JSON.stringify(agreement)}, version ${version}`);
