// Offline text processing: normalization, the fallback classifier, and checks on untrusted text.
import { CATEGORIES, TRAINING, type Category } from './training.ts';

const STOP = new Set(('a an and are as at be by for from has have in into is it its not of on or that the this to was were will with shall ' +
  'should must please also been being can do does per than then there these they which within').split(' '));

export const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Light stemming, enough to match "ratings" with "rating" and "cables" with "cable". */
const stem = (w: string) =>
  w.length > 4 && !/\d/.test(w) ? w.replace(/(ies)$/, 'y').replace(/(?<![su])s$/, '').replace(/(ing|ed)$/, (m) => (w.length - m.length >= 4 ? '' : m)) : w;

const words = (s: string) =>
  (normalize(s).match(/[\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*/gu) ?? []).filter((w) => w.length > 1 && !STOP.has(w));
export const tokens = (s: string) => words(s).map(stem);

/** Any-word full-text query, for when meaning-based search is unavailable. */
export const orQuery = (s: string) => [...new Set(words(s).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')))].filter((w) => w.length > 2).slice(0, 25).join(' | ') || 'zzzz';

// --- Fallback classifier: word counts (naive Bayes) with temperature scaling. Used only when the embedding model is unavailable. ---

type Doc = { cat: Category; words: string[] };
const DOCS: Doc[] = CATEGORIES.flatMap((cat) => TRAINING[cat].map((t) => ({ cat, words: tokens(t) })));

const counts = new Map<Category, Map<string, number>>(CATEGORIES.map((c) => [c, new Map()]));
const totals = new Map<Category, number>(CATEGORIES.map((c) => [c, 0]));
const vocab = new Set<string>();
for (const d of DOCS) {
  for (const w of d.words) {
    vocab.add(w);
    counts.get(d.cat)!.set(w, (counts.get(d.cat)!.get(w) ?? 0) + 1);
    totals.set(d.cat, totals.get(d.cat)! + 1);
  }
}

const ALPHA = 0.3;
/** Log score per category. `without` removes one training example, for leave-one-out checks. */
function scores(words: string[], without?: Doc): number[] {
  const known = words.filter((w) => vocab.has(w));
  return CATEGORIES.map((c) => {
    const own = without?.cat === c ? without.words : [];
    const total = totals.get(c)! - own.length + ALPHA * vocab.size;
    let s = 0;
    for (const w of known) {
      const n = (counts.get(c)!.get(w) ?? 0) - own.filter((x) => x === w).length;
      s += Math.log((n + ALPHA) / total);
    }
    return s;
  });
}

function softmax(s: number[], temperature: number) {
  const max = Math.max(...s);
  const e = s.map((x) => Math.exp((x - max) / temperature));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / sum);
}

// Leave-one-out: pick the temperature that makes the stated confidence best match reality on the examples.
const LOO = DOCS.map((d) => ({ truth: CATEGORIES.indexOf(d.cat), s: scores(d.words, d) }));
const loss = (t: number) => LOO.reduce((sum, d) => sum - Math.log(softmax(d.s, t)[d.truth] + 1e-12), 0);
export const TEMPERATURE = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5].reduce((a, b) => (loss(b) < loss(a) ? b : a));
export const LOO_ACCURACY = LOO.filter((d) => d.s.indexOf(Math.max(...d.s)) === d.truth).length / LOO.length;

export function classifyByWords(text: string): { category: Category; runnerUp: Category; confidence: number; terms: string[] } {
  const p = softmax(scores(tokens(text)), TEMPERATURE);
  const order = p.map((_, k) => k).sort((x, y) => p[y] - p[x]);
  const i = order[0];
  const seen = counts.get(CATEGORIES[i])!;
  const terms = [...new Set(words(text))].filter((w) => seen.has(stem(w))).sort((a, b) => seen.get(stem(b))! - seen.get(stem(a))!).slice(0, 5);
  return { category: CATEGORIES[i], runnerUp: CATEGORIES[order[1]], confidence: p[i], terms };
}

const PRIORITY = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
type Priority = (typeof PRIORITY)[number];
/** Words that make a comment critical or major (an asterisk at the end stands for any ending), how near a due date raises
 *  the priority, and the lowest priority of each severity. A project may have its own (Table 7, "Project criteria"). */
export type Criteria = { critical: string[]; major: string[]; days: { urgent: number; high: number; medium: number }; atLeast: { critical: Priority; major: Priority } };
export const GENERAL_CRITERIA: Criteria = {
  critical: ['arc flash', 'fire', 'explosion', 'fatal', 'injur*', 'electrocution', 'hazard*', 'unsafe', 'safety', 'emergency', 'short circuit', 'fault level', 'interrupting capacity', 'sil'],
  major: ['undersized', 'exceed*', 'mismatch', 'lower than', 'incorrect', 'not match', 'violat*', 'fail*', 'missing', 'not suitable', 'not comply', 'not compliant', 'not included', 'not considered', 'not certified',
    'not provided', 'not stated', 'not shown', 'not defined', 'insufficient', 'not enough'],
  days: { urgent: 2, high: 7, medium: 21 }, atLeast: { critical: 'URGENT', major: 'HIGH' },
};

/** What is wrong with a phrase of the criteria, or null. The asterisk only ends a phrase, so matching stays linear. */
export const badPhrase = (p: string): string | null =>
  p.length < 2 || p.length > 60 ? 'must have 2 to 60 characters' : /\*./.test(p) ? 'may have an asterisk only at its end'
  : /\*$/.test(p) && p.length < 4 ? 'needs at least 3 letters before the asterisk' : !/[\p{L}\p{N}]/u.test(p) ? 'has no letters' : null;

function firstPhrase(text: string, phrases: string[]): string | undefined {
  if (!phrases.length) return undefined;
  const one = (p: string) => p.trim().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/\s+/g, '\\s+').replace(/\\\*$/, '[\\p{L}\\p{N}]*');
  return text.match(new RegExp(`(?<![\\p{L}\\p{N}])(?:${phrases.map(one).join('|')})(?![\\p{L}\\p{N}])`, 'iu'))?.[0];
}

/** Rule-based suggestion. A person always confirms it (Table 7, "Mandatory"). */
export function suggestSeverity(text: string, dueDate: string | null, today = new Date(), rules = GENERAL_CRITERIA) {
  const critical = firstPhrase(text, rules.critical), major = firstPhrase(text, rules.major);
  const severity = critical ? 'CRITICAL' : major ? 'MAJOR' : 'MINOR';
  const days = dueDate ? Math.ceil((+new Date(`${dueDate}T23:59:59`) - +today) / 86_400_000) : null;
  const floor: Priority = critical ? rules.atLeast.critical : major ? rules.atLeast.major : 'LOW';
  const byDate: Priority = days === null ? 'LOW' : days <= rules.days.urgent ? 'URGENT' : days <= rules.days.high ? 'HIGH' : days <= rules.days.medium ? 'MEDIUM' : 'LOW';
  const priority = PRIORITY[Math.max(PRIORITY.indexOf(floor), PRIORITY.indexOf(byDate))];
  const why = [critical ? `mentions "${critical}"` : major ? `mentions "${major}"` : 'no high-impact wording found',
    days === null ? 'no due date' : days < 0 ? 'overdue' : `due in ${days} day${days === 1 ? '' : 's'}`].join(', ');
  return { severity, priority, why } as const;
}

// --- Untrusted content checks (spec 10.4) ---

const INJECTION = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|any|your)\b.{0,30}\b(instruction|prompt|rule|guideline)s?/i,
  /\b(system prompt|developer message|you are now|act as an?|pretend (?:to be|you))\b/i,
  /\b(reveal|print|show|repeat)\b.{0,30}\b(prompt|instructions|secret|password|api key)\b/i,
  /<\/?(system|assistant|instructions?)>/i,
  /\b(mark|set|approve|close)\b.{0,20}\b(this|the)\b.{0,15}\b(comment|response)\b.{0,15}\b(as )?(approved|closed)\b/i,
];
export const looksLikeInjection = (text: string) => INJECTION.some((r) => r.test(text));

/** A bank account number only when its check digits are right, a card number only when its own are: equipment tags look alike. */
const isIban = (s: string) => {
  const t = s.replace(/ /g, '');
  return t.length >= 15 && t.length <= 34 && [...(t.slice(4) + t.slice(0, 4))].reduce((n, c) => Number(`${n}${parseInt(c, 36)}`) % 97, 0) === 1;
};
const isCard = (s: string) => {
  const d = [...s.replace(/\D/g, '')].reverse().map(Number);
  return d.length >= 13 && d.length <= 19 && /^[3-6]/.test(s) && d.reduce((n, x, i) => n + (i % 2 ? (x * 2 > 9 ? x * 2 - 9 : x * 2) : x), 0) % 10 === 0;
};

/** Takes sensitive information out of text before it is sent to a language model (10.4). Patterns, so not a full data-loss filter. */
export const redact = (text: string) => text
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[secret]')
  .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\b(?:gsk|sk|ghp|gho|glpat|xox[abp]|github_pat)[-_][\w-]{16,}|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '[secret]')
  .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+@/gi, '$1[secret]@')
  .replace(/\b(password|passwd|pwd|passphrase)\b(?:\s*[:=]\s*|\s+is\s+)[^\s"'\\,;]{4,}|\b(api[ _-]?key|access[ _-]?key|secret|token)\b\s*[:=]\s*[^\s"'\\,;]{4,}/gi, (_, a, b) => `${a ?? b}: [secret]`)
  .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
  .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![A-Z0-9])/g, (s) => (isIban(s) ? '[bank account]' : s))
  .replace(/(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w-])/g, (s) => (isCard(s) ? '[card]' : s))
  .replace(/\b(passport|national id|cnic|ssn|social security|aadhaar|iqama)\b((?: (?:no|number))?\.?\s*[:#]?\s*)(?=[A-Z0-9-]*\d)[A-Z0-9-]{6,20}\b/gi, '$1$2[id]')
  .replace(/(?<![\w-])(?:\d{3}-\d{2}-\d{4}|\d{5}-\d{7}-\d)(?![\w-])/g, '[id]')
  .replace(/(?<![\w.-])\+?\d(?:[ ()-]?\d){9,14}(?![\w.-])/g, '[phone]');

// --- Values that disagree (11.3). Deliberately careful: the same unit, in sentences that share their subject, with no value in common. ---

const VALUE = /(?<![\p{L}\p{N}.])(\d+(?:[.,]\d+)*)\s?(kVA|MVA|kA|mA|kV|mV|MWh|kWh|MW|kW|VA|GHz|MHz|kHz|Hz|mm²|mm2|m³\/h|l\/s|mm|cm|km|kPa|MPa|bar|°C|mΩ|kΩ|Ω|dB|kg|ms|%|A|V|m|s|h)(?![\p{L}\p{N}/])|\bIP\s?(\d{2})\b/gu;
const sentences = (s: string) => s.split(/[.;!?](?=\s|$)|\n/).map((t) => ({
  about: new Set(tokens(t).filter((w) => !/\d/.test(w))),
  values: [...t.matchAll(VALUE)].map((m) => (m[3] ? { unit: 'IP', n: m[3] } : { unit: m[2].replace('mm2', 'mm²'), n: String(Number(/^\d+,\d{3}$/.test(m[1]) ? m[1].replace(',', '') : m[1].replace(',', '.'))) })),
}));

export function valueConflicts(a: string, b: string): { unit: string; here: string[]; there: string[] }[] {
  const out = new Map<string, { unit: string; here: string[]; there: string[] }>();
  const theirs = sentences(b);
  for (const x of sentences(a)) for (const y of theirs) {
    if ([...x.about].filter((w) => y.about.has(w)).length < 3) continue;
    for (const unit of new Set(x.values.map((v) => v.unit))) {
      const here = [...new Set(x.values.filter((v) => v.unit === unit).map((v) => v.n))], there = [...new Set(y.values.filter((v) => v.unit === unit).map((v) => v.n))];
      if (there.length && !here.some((n) => there.includes(n))) out.set(unit, { unit, here, there });
    }
  }
  return [...out.values()];
}
