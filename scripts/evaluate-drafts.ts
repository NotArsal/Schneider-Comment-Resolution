// npm run ai:evaluate-drafts   Measures drafting (17.4): does it answer when the right source is there, refuse when it is not,
// cite correctly, invent no values, and report conflicts? Uses the configured language model and stays under its rate limit.
import { readFileSync, writeFileSync } from 'node:fs';
import { askForDraft, bracketTags, citations, ungroundedValues, type DraftContext } from '../lib/ai.ts';
import { llmHealth, provider } from '../lib/llm.ts';
import { CATEGORIES } from '../lib/training.ts';

if (!provider()) throw new Error('Set GROQ_API_KEY, ANTHROPIC_API_KEY or BEDROCK_MODEL first.');
type Case = { problem: string; resolution: string; governing_ref: string; similar_1: string; similar_2: string };
const golden = JSON.parse(readFileSync(new URL('../data/golden.json', import.meta.url), 'utf8')) as Record<string, Case[]>;
const CONFLICTS = JSON.parse(readFileSync(new URL('../data/conflicts.json', import.meta.url), 'utf8')) as { comment: string; document: string; problem: string; resolution: string; conflict: boolean }[];
const base = { proposed_by_reviewer: null, location: 'Sheet 2', document: 'DOC-1', revision: 'A' };
const cases = (c: Case[], from: number) => c.map((k, i) => ({ tag: `K${from + i}`, problem: k.problem, resolution: k.resolution, governing_ref: k.governing_ref }));

async function ask(context: DraftContext) {
  for (let n = 0; n < 25; n++) {
    const r = await askForDraft(context);
    if ('out' in r) return r.out;
    await new Promise((d) => setTimeout(d, llmHealth().paused ? 62_000 : 15_000));
  }
  throw new Error('The language model stayed unavailable.');
}
const only = process.argv.includes('--quick') ? 2 : 4;
const stats = { positives: 0, answered: 0, citedRightCase: 0, badCitation: 0, inventedValue: 0, negatives: 0, refused: 0, conflicts: 0, conflictsFound: 0, agreements: 0, falseConflicts: 0 };
const examples: unknown[] = [];
const pause = () => new Promise((d) => setTimeout(d, 7500));
for (const category of CATEGORIES) {
  const all = golden[category];
  for (let i = 0; i < only; i++) {
    const k = all[i], others = all.filter((_, j) => j !== i);
    // The right case among two others
    const order = i % 3, list = [...others.slice(0, 2)];
    list.splice(order, 0, k);
    const right = `K${10 + order}`;
    let context: DraftContext = { ...base, comment: k.similar_2, project_documents: [], earlier_cases: cases(list, 10) };
    let o = await ask(context);
    o.draft = bracketTags(o.draft, context.earlier_cases);
    const c = citations(o.draft, context.earlier_cases);
    stats.positives++;
    if (o.same_issue.length && o.draft) stats.answered++;
    if (c.cited.includes(right)) stats.citedRightCase++;
    if (o.draft && (c.unknown.length || !c.cited.length)) stats.badCitation++;
    const odd = ungroundedValues(o.draft, JSON.stringify(context));
    if (odd.length) stats.inventedValue++;
    if (!o.draft || !c.cited.includes(right) || odd.length) examples.push({ kind: 'positive', comment: context.comment, case: k.problem, same_issue: o.same_issue, draft: o.draft, odd });
    await pause();
    // Only wrong cases
    if (i < only / 2) {
      context = { ...context, earlier_cases: cases(others.slice(2, 5), 10) };
      o = await ask(context);
      stats.negatives++;
      if (!o.same_issue.length || !o.draft) stats.refused++;
      else examples.push({ kind: 'negative', comment: context.comment, cases: others.slice(2, 5).map((x) => x.problem), same_issue: o.same_issue, draft: o.draft });
      await pause();
    }
  }
  console.log(category, JSON.stringify(stats));
}
for (const x of CONFLICTS) {
  const context: DraftContext = { ...base, comment: x.comment, project_documents: [{ tag: 'D1', document: 'SPEC-1', revision: '0', page: 3, text: x.document }], earlier_cases: [{ tag: 'K1', problem: x.problem, resolution: x.resolution, governing_ref: 'OLD-1' }] };
  const o = await ask(context);
  if (x.conflict) { stats.conflicts++; if (o.conflicts.length) stats.conflictsFound++; else examples.push({ kind: 'missed conflict', ...x, draft: o.draft }); }
  else { stats.agreements++; if (o.conflicts.length) { stats.falseConflicts++; examples.push({ kind: 'false conflict', ...x, conflicts: o.conflicts }); } }
  await pause();
}
const report = { at: new Date().toISOString(), set: 'SYNTHETIC', model: provider()!.model, ...stats, examples };
writeFileSync(new URL('../data/evaluation-drafts.json', import.meta.url), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ ...report, examples: examples.length }, null, 1));
