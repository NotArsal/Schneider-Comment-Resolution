// Local text embeddings: meaning, not just wording, with nothing sent outside.
// The model file (about 23 MB) is downloaded once into MODELS_DIR, then works offline.
// Chosen by measurement over bge-small-en-v1.5: right and wrong matches separate more cleanly (see docs/ai-evaluation.md).
import path from 'node:path';

export const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || 'Xenova/all-MiniLM-L6-v2';
export const DIM = 384; // keep in step with the vector(384) columns

type Extractor = (texts: string[], opts: { pooling: 'mean'; normalize: boolean }) => Promise<{ tolist(): number[][] }>;

const g = globalThis as typeof globalThis & { ecpEmbedder?: Promise<Extractor | null>; ecpEmbedderFailedAt?: number };

async function load(): Promise<Extractor | null> {
  try {
    const { env, pipeline } = await import('@huggingface/transformers');
    env.cacheDir = path.resolve(/* turbopackIgnore: true */ process.env.MODELS_DIR ?? './models');
    env.allowRemoteModels = process.env.MODELS_OFFLINE !== 'true';
    // One thread: the texts are short, and a pool of threads waits by spinning, which took ten times the processor for the same answer.
    return (await pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8', session_options: { intraOpNumThreads: 1 } })) as unknown as Extractor;
  } catch (e) {
    console.warn('[embeddings] model not available, using keyword search:', e instanceof Error ? e.message : e);
    g.ecpEmbedderFailedAt = Date.now();
    return null;
  }
}

async function extractor(): Promise<Extractor | null> {
  // After a failure, try again at most once a minute.
  if (g.ecpEmbedderFailedAt && Date.now() - g.ecpEmbedderFailedAt > 60_000) { g.ecpEmbedder = undefined; g.ecpEmbedderFailedAt = undefined; }
  return process.env.EMBEDDINGS === 'off' ? null : (g.ecpEmbedder ??= load());
}

/** One vector per text, or null when the model cannot be used. Callers then fall back to keywords. */
export async function embedAll(texts: string[]): Promise<number[][] | null> {
  const run = await extractor();
  if (!run) return null;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 16) {
    // 2000 characters is about the model's 512-token limit; the rest would be cut off anyway.
    const batch = texts.slice(i, i + 16).map((t) => t.slice(0, 2000) || ' ');
    out.push(...(await run(batch, { pooling: 'mean', normalize: true })).tolist());
  }
  return out;
}

export const embedOne = async (text: string): Promise<number[] | null> => (await embedAll([text]))?.[0] ?? null;

export const embeddingsReady = async () => (await extractor()) !== null;
