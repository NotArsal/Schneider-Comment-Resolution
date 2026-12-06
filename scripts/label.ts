// npm run ai:label   Asks the language model for a category for every training and test comment and keeps the answers in
// data/votes.json, so training can measure how often agreement is right. Slow on purpose: it stays under the rate limit.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { vote, voteModel } from '../lib/classifier.ts';
import { llmHealth, provider } from '../lib/llm.ts';
import { CATEGORIES, TRAINING } from '../lib/training.ts';

if (!provider()) throw new Error('Set GROQ_API_KEY, ANTHROPIC_API_KEY or BEDROCK_MODEL first.');
const read = (f: string) => JSON.parse(readFileSync(new URL('../data/' + f, import.meta.url), 'utf8'));
const extra = read('training.json') as Record<string, string[]>, golden = read('golden.json') as Record<string, { problem: string; similar_1: string; similar_2: string }[]>;
const texts = [...new Set(CATEGORIES.flatMap((c) => [...TRAINING[c], ...(extra[c] ?? []), ...(golden[c] ?? []).flatMap((g) => [g.problem, g.similar_1, g.similar_2])]))];
const file = new URL('../data/votes.json', import.meta.url);
const out = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { model: voteModel(), labels: {} };
if (out.model !== voteModel()) throw new Error(`data/votes.json is for ${out.model}. Delete it to start again with ${voteModel()}.`);
let done = 0;
for (const t of texts) {
  if (out.labels[t]) continue;
  for (let n = 0; n < 20 && !out.labels[t]; n++) {
    const v = await vote(t);
    if (v) out.labels[t] = v;
    else if (llmHealth().lastError === null && !llmHealth().paused) { out.labels[t] = 'NOT_ASKED'; } // held back by the injection check
    else await new Promise((r) => setTimeout(r, 20_000));
  }
  writeFileSync(file, JSON.stringify(out, null, 1));
  if (++done % 25 === 0) console.log(`${Object.keys(out.labels).length} of ${texts.length}`);
  await new Promise((r) => setTimeout(r, 4200));
}
console.log('done', Object.keys(out.labels).length);
