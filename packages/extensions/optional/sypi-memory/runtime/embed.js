/**
 * sypi-memory/embed: text to vector.
 *
 * Default is fastembed (bge-small-en-v1.5, 384-dim), loaded lazily. Tests use
 * `hashEmbedder`, a deterministic lexical embedder needing no model download.
 * `resolveEmbedder` optionally layers in a user-opted-in local model, falling
 * back to fastembed on any miss; `resolveEmbedderChecked` additionally asks
 * the package's native seam first and degrades to a declared notice instead of
 * a first-use throw. See README.md for the local-model tradeoff.
 */
import { createRequire } from "node:module";
import { freemem, totalmem } from "node:os";
import { selectNative } from "./natives.js";
/** bge-small-en-v1.5 output width. */
export const BGE_SMALL_DIM = 384;
function tokenize(text) {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}
/** FNV-1a → bucket index. Stable across runs (no seed, no clock). */
function bucket(token, dim) {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return (hash >>> 0) % dim;
}
/**
 * Deterministic, network-free lexical embedder for tests: shared vocabulary
 * gives high cosine similarity without downloading the real model.
 */
export function hashEmbedder(dim = BGE_SMALL_DIM) {
  const vectorize = (text) => {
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
const requireFastembed = createRequire(import.meta.url);
async function loadFlagEmbedding() {
  // fastembed's ESM build imports tar as a default, but tar 7 exposes named exports only.
  const { FlagEmbedding, EmbeddingModel } = requireFastembed("fastembed");
  return FlagEmbedding.init({ model: EmbeddingModel.BGESmallENV15 });
}
/**
 * Loads fastembed + bge-small lazily on first use. Throws with a clear message
 * if the runtime can't provide it, rather than returning a silent wrong answer.
 */
export function createFastEmbedder(init = loadFlagEmbedding) {
  let modelPromise;
  const model = async () => {
    modelPromise ??= init();
    return modelPromise;
  };
  return {
    dim: BGE_SMALL_DIM,
    async embedDocuments(texts) {
      if (texts.length === 0) return [];
      const embedder = await model();
      const out = [];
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
// --- Optional local embedder --------------------------------------
// Feature-detected: the peer is dynamically imported, its shape validated, and
// any failure falls back to fastembed. Two gates before loading: RAM footprint
// (localEmbedderFits) and vector width matching the store's (bge-small = 384).
/** Hard cap on a local model's estimated resident footprint, in bytes (512 MiB).
 * Small embedders (bge-small ONNX ~150-250 MiB) fit; a large 1B+ embedding model
 * is always rejected, protecting the 8GB target regardless of momentary free RAM. */
export const LOCAL_EMBEDDER_MAX_FOOTPRINT_BYTES = 512 * 1024 * 1024;
/** Free-RAM headroom multiple required before loading, on top of the footprint itself. */
export const LOCAL_EMBEDDER_FREE_HEADROOM = 2;
export function systemMemory() {
  return { total: totalmem(), free: freemem() };
}
export function localEmbedderFits(footprintBytes, mem) {
  if (!Number.isFinite(footprintBytes) || footprintBytes <= 0) return false;
  if (footprintBytes > LOCAL_EMBEDDER_MAX_FOOTPRINT_BYTES) return false;
  return mem.free >= footprintBytes * LOCAL_EMBEDDER_FREE_HEADROOM;
}
function isLocalEmbedderModule(value) {
  return typeof value === "object" && value !== null && typeof value.createEmbedder === "function";
}
function isEmbedder(value) {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value;
  return (
    typeof candidate.dim === "number" &&
    typeof candidate.embedDocuments === "function" &&
    typeof candidate.embedQuery === "function"
  );
}
/** Never throws: any failure (RAM gate, peer absent/malformed, wrong width)
 * resolves to `undefined`, keeping fastembed. */
export async function tryCreateLocalEmbedder(opts) {
  const mem = (opts.memory ?? systemMemory)();
  if (!localEmbedderFits(opts.footprintBytes, mem)) return undefined;
  let mod;
  try {
    mod = await opts.load();
  } catch {
    return undefined;
  }
  if (!isLocalEmbedderModule(mod)) return undefined;
  let embedder;
  try {
    embedder = await mod.createEmbedder();
  } catch {
    return undefined;
  }
  if (!isEmbedder(embedder)) return undefined;
  if (embedder.dim !== opts.expectedDim) return undefined;
  return embedder;
}
export async function resolveEmbedder(opts) {
  if (opts !== undefined) {
    const local = await tryCreateLocalEmbedder(opts);
    if (local !== undefined) return local;
  }
  return createFastEmbedder();
}
/** Raised in place of a vector when this runtime has no working embedder. */
export class EmbedderUnavailableError extends Error {
  constructor(notice) {
    super(notice);
    this.name = "EmbedderUnavailableError";
  }
}
/** An embedder-shaped stand-in that raises the declared degradation on use. */
export function unavailableEmbedder(notice) {
  const refuse = () => {
    throw new EmbedderUnavailableError(notice);
  };
  return {
    dim: BGE_SMALL_DIM,
    async embedDocuments() {
      return refuse();
    },
    async embedQuery() {
      return refuse();
    },
  };
}
/**
 * Resolve like {@link resolveEmbedder}, but ask the native layer first whether
 * the default engine can run here at all. That probe rejects a malformed model
 * without downloading a real one, so a runtime that cannot embed finds out at
 * open time and every consumer gets the declared notice, not a raw first-use
 * error.
 */
export async function resolveEmbedderChecked(opts) {
  if (opts !== undefined) {
    const local = await tryCreateLocalEmbedder(opts);
    if (local !== undefined) return { embedder: local };
  }
  const { available, notice, probe } = await selectNative("onnxruntime");
  if (available) return { embedder: createFastEmbedder() };
  const line =
    notice ?? "natives: on-device embeddings unavailable - note capture and recall are off";
  const detailed = `${line} (${probe.detail ?? "no detail"})`;
  return { embedder: unavailableEmbedder(detailed), notice: detailed };
}
