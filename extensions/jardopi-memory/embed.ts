/**
 * jardopi-memory/embed — text → vector.
 *
 * Two embedders behind one interface so the store logic never sees the model.
 * The runtime default is fastembed (bge-small-en-v1.5, 384-dim), loaded lazily
 * so extension startup pays nothing and an offline machine degrades to an
 * explicit error instead of a crash. Tests inject `hashEmbedder`, a pure,
 * network-free lexical embedder — deterministic, so paraphrases that share
 * keywords land near each other without downloading a model.
 */

/** Anything that turns text into fixed-width vectors. */
export interface Embedder {
  readonly dim: number;
  /** Embed stored facts (documents). */
  embedDocuments(texts: readonly string[]): Promise<Float32Array[]>;
  /** Embed a search query. */
  embedQuery(text: string): Promise<Float32Array>;
}

/** bge-small-en-v1.5 output width. */
export const BGE_SMALL_DIM = 384;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/** FNV-1a → bucket index. Stable across runs (no seed, no clock). */
function bucket(token: string, dim: number): number {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return (hash >>> 0) % dim;
}

/**
 * Pure lexical embedder: hashed bag-of-tokens. No model, no network, fully
 * deterministic. Shared vocabulary → high cosine similarity, which is all the
 * store's plumbing needs to be exercised in tests. Not semantic — the real
 * recall quality comes from `createFastEmbedder` at runtime.
 */
export function hashEmbedder(dim: number = BGE_SMALL_DIM): Embedder {
  const vectorize = (text: string): Float32Array => {
    const vec = new Float32Array(dim);
    for (const token of tokenize(text)) {
      const idx = bucket(token, dim);
      vec[idx] = (vec[idx] ?? 0) + 1;
    }
    return vec;
  };
  return {
    dim,
    async embedDocuments(texts) {
      return texts.map((text) => vectorize(text));
    },
    async embedQuery(text) {
      return vectorize(text);
    },
  };
}

/** Minimal view of the fastembed model we depend on (typed, no `any`). */
interface FlagEmbeddingLike {
  passageEmbed(texts: string[], batchSize?: number): AsyncGenerator<number[][], void, unknown>;
  queryEmbed(query: string): Promise<number[]>;
}

async function loadFlagEmbedding(): Promise<FlagEmbeddingLike> {
  const { FlagEmbedding, EmbeddingModel } = await import("fastembed");
  return FlagEmbedding.init({ model: EmbeddingModel.BGESmallENV15 });
}

/**
 * Real semantic embedder. Loads fastembed + the bge-small model on first use
 * (the model downloads once, then caches on disk). Throws with a clear message
 * if the runtime can't provide it, so callers can fall back or report — never a
 * silent wrong answer.
 */
export function createFastEmbedder(
  init: () => Promise<FlagEmbeddingLike> = loadFlagEmbedding,
): Embedder {
  let modelPromise: Promise<FlagEmbeddingLike> | undefined;
  const model = async (): Promise<FlagEmbeddingLike> => {
    modelPromise ??= init();
    return modelPromise;
  };
  return {
    dim: BGE_SMALL_DIM,
    async embedDocuments(texts) {
      if (texts.length === 0) return [];
      const embedder = await model();
      const out: Float32Array[] = [];
      for await (const batch of embedder.passageEmbed([...texts])) {
        for (const row of batch) out.push(Float32Array.from(row));
      }
      return out;
    },
    async embedQuery(text) {
      const embedder = await model();
      return Float32Array.from(await embedder.queryEmbed(text));
    },
  };
}
