/**
 * jardopi-memory/embed — text → vector.
 *
 * Two embedders behind one interface so the store logic never sees the model.
 * The runtime default is fastembed (bge-small-en-v1.5, 384-dim), loaded lazily
 * so extension startup pays nothing and an offline machine degrades to an
 * explicit error instead of a crash. Tests inject `hashEmbedder`, a pure,
 * network-free lexical embedder — deterministic, so paraphrases that share
 * keywords land near each other without downloading a model.
 *
 * T-225 adds an OPTIONAL, feature-detected local-embedder seam (`resolveEmbedder`)
 * layered ABOVE the two embedders. It is off by default and adds a hard dep to
 * nothing: the local model is a peer the user opts into. When absent, oversized
 * for the RAM budget, or the wrong vector width, the seam falls back to the
 * existing fastembed path — never a crash, never a silent wrong-dimension write.
 * See `README.md` for the researched recommendation (which local model fits an
 * 8GB Mac Mini, and the RAM tradeoff).
 */
import { freemem, totalmem } from "node:os";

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

// --- Optional local embedder (T-225) --------------------------------------
//
// A GATED, feature-detected path that lets a user swap the network-dependent
// fastembed download for a fully-local model — WITHOUT jardopi taking a new hard
// dependency. The local model is a peer the user installs and points the seam at
// via a tiny module that exports `createEmbedder(): Embedder`. Everything here is
// off by default: with no peer configured, `resolveEmbedder()` returns the
// existing fastembed embedder and this code runs zero extra work.
//
// Two gates protect the 8GB Mac Mini ceiling before the model is ever loaded:
//   1. RAM footprint — the model's estimated resident size must fit a
//      conservative budget (see `localEmbedderFits`); if it would blow the
//      ceiling, we fall back.
//   2. Vector width — the local model must produce the SAME dimension as the
//      store on disk (bge-small = 384). A mismatch would corrupt the sqlite-vec
//      table, so a wrong-width model is rejected in favor of fallback.
// Availability is feature-detected: the peer is dynamically imported inside a
// try/catch, and its shape is validated before use. Any failure → fallback.

/** Hard cap on a local model's estimated resident footprint, in bytes (512 MiB).
 * Small embedders (bge-small ONNX ~150-250 MiB) fit; a large 1B+ embedding model
 * is always rejected, protecting the 8GB target regardless of momentary free RAM. */
export const LOCAL_EMBEDDER_MAX_FOOTPRINT_BYTES = 512 * 1024 * 1024;

/** Free-RAM headroom multiple: require this many times the model footprint free
 * right now before loading. Conservative on purpose — falling back is always safe,
 * loading into a tight machine is not. */
export const LOCAL_EMBEDDER_FREE_HEADROOM = 2;

/** A live snapshot of system memory (bytes). Injectable so tests need no real RAM. */
export interface MemorySnapshot {
  total: number;
  free: number;
}

/** Reads real system memory via `node:os`. Overridden in tests. */
export function systemMemory(): MemorySnapshot {
  return { total: totalmem(), free: freemem() };
}

/**
 * The RAM gate. Returns true only when a model of `footprintBytes` is safe to
 * load on this machine right now: within the absolute cap AND with enough free
 * memory to spare. A non-finite or non-positive footprint is treated as unknown
 * and rejected (fall back rather than guess).
 */
export function localEmbedderFits(footprintBytes: number, mem: MemorySnapshot): boolean {
  if (!Number.isFinite(footprintBytes) || footprintBytes <= 0) return false;
  if (footprintBytes > LOCAL_EMBEDDER_MAX_FOOTPRINT_BYTES) return false;
  return mem.free >= footprintBytes * LOCAL_EMBEDDER_FREE_HEADROOM;
}

/**
 * The minimal shape an opt-in local-embedder peer must export: a `createEmbedder`
 * factory returning an {@link Embedder} (sync or async). This library-agnostic
 * seam keeps the scaffold from coupling to any one runtime (transformers.js,
 * node-llama-cpp, an Ollama HTTP shim, …) — the user wraps their choice in a
 * module that satisfies this and points the seam at it.
 */
export interface LocalEmbedderModule {
  createEmbedder(): Embedder | Promise<Embedder>;
}

function isLocalEmbedderModule(value: unknown): value is LocalEmbedderModule {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { createEmbedder?: unknown }).createEmbedder === "function"
  );
}

function isEmbedder(value: unknown): value is Embedder {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { dim?: unknown; embedDocuments?: unknown; embedQuery?: unknown };
  return (
    typeof candidate.dim === "number" &&
    typeof candidate.embedDocuments === "function" &&
    typeof candidate.embedQuery === "function"
  );
}

/** Configuration for the optional local embedder. Absent → fastembed is used. */
export interface LocalEmbedderOptions {
  /** Loads the opt-in peer module (typically `() => import("<peer>")`). */
  load: () => Promise<unknown>;
  /** Conservative estimate of the model's resident footprint, in bytes. */
  footprintBytes: number;
  /** Vector width the store expects; the local model must match it exactly. */
  expectedDim: number;
  /** System-memory probe (default {@link systemMemory}); injected in tests. */
  memory?: () => MemorySnapshot;
}

/**
 * Attempt to build the opt-in local embedder, or return `undefined` to signal
 * "fall back". Never throws: every failure mode — RAM gate tripped, peer absent
 * or malformed, wrong vector width — resolves to `undefined` so the caller keeps
 * the fastembed default. This is the whole feature-detect + footprint guard.
 */
export async function tryCreateLocalEmbedder(
  opts: LocalEmbedderOptions,
): Promise<Embedder | undefined> {
  const mem = (opts.memory ?? systemMemory)();
  if (!localEmbedderFits(opts.footprintBytes, mem)) return undefined;
  let mod: unknown;
  try {
    mod = await opts.load();
  } catch {
    // Peer not installed / failed to load — the expected absent-by-default path.
    return undefined;
  }
  if (!isLocalEmbedderModule(mod)) return undefined;
  let embedder: unknown;
  try {
    embedder = await mod.createEmbedder();
  } catch {
    // A peer that imports but can't build its model → fall back, don't crash.
    return undefined;
  }
  if (!isEmbedder(embedder)) return undefined;
  // A wrong-width model can't drop into the existing store; reject it.
  if (embedder.dim !== opts.expectedDim) return undefined;
  return embedder;
}

/**
 * Pick the embedder the store will use. With no `opts` (the default), returns the
 * fastembed embedder unchanged — zero extra work. With `opts`, tries the gated
 * local path and falls back to fastembed on any miss.
 */
export async function resolveEmbedder(opts?: LocalEmbedderOptions): Promise<Embedder> {
  if (opts !== undefined) {
    const local = await tryCreateLocalEmbedder(opts);
    if (local !== undefined) return local;
  }
  return createFastEmbedder();
}
