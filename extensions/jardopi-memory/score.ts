/**
 * jardopi-memory/score — local hybrid ranking (T-197).
 *
 * The store returns a vector-similarity candidate set; this module reranks it
 * with a tuned blend so a growing store doesn't degrade injection quality. All
 * signals are LOCAL and cheap (no LLM, no API, zero per-turn token cost):
 *
 *   final = (0.7·vector + 0.3·BM25) · sourceWeight · decay + importanceBonus
 *
 * `importanceBonus` (T-221) is an additive nudge from the write-time importance
 * rating: `IMPORTANCE_BONUS · (importance − 0.5)`, so a fact rated above neutral
 * is lifted and one below is demoted. It centers on the neutral default (0.5),
 * meaning pre-T-221 facts with no rating contribute exactly zero and keep their
 * prior ordering. Importance nudges among comparably-relevant facts; it never
 * dominates relevance.
 *
 * BM25 is computed in-memory over the candidate set (lighter than a persisted
 * FTS5 index, and it works for both store backings). Recency decay uses a
 * 7-day half-life on project notes; `global` facts are treated as long-lived
 * and never decay. An opt-in MMR pass trades a little relevance for diversity,
 * dropping near-duplicates — OFF by default so the plain blend order is kept.
 *
 * Constants (0.7/0.3 blend, λ=0.7, 7-day half-life) follow the grok-build doc 13
 * hybrid-scoring recipe (Apache-2.0).
 */
import { GLOBAL_NAMESPACE, type SearchHit } from "./store.ts";

/** Vector/keyword blend weights. Must sum to 1 for a [0,1] blended score. */
export interface HybridWeights {
  vector: number;
  keyword: number;
}

/** Default blend: 70% semantic vector, 30% BM25 keyword. */
export const DEFAULT_HYBRID_WEIGHTS: HybridWeights = { vector: 0.7, keyword: 0.3 };

/** Minimum hybrid score for an auto-injected note (replaces the raw-cosine floor). */
export const HYBRID_FLOOR = 0.35;

/** MMR relevance/diversity trade-off: 0.7 favors relevance, still prunes dupes. */
export const MMR_LAMBDA = 0.7;

/** Recency half-life for project notes: score halves every 7 days of age. */
export const DECAY_HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

/** Importance rating an unrated (pre-T-221) fact is treated as — the bonus's center. */
export const NEUTRAL_IMPORTANCE = 0.5;

/**
 * Additive importance weight (T-221): the bonus spans ±IMPORTANCE_BONUS/2 as
 * importance moves from 0 to 1. Deliberately small so it reorders comparably-
 * relevant facts without letting a "critical" tag surface an irrelevant note.
 */
export const IMPORTANCE_BONUS = 0.2;

/** Per-source multipliers. Project-local notes edge out the shared global bucket. */
export const SOURCE_WEIGHT_PROJECT = 1;
export const SOURCE_WEIGHT_GLOBAL = 0.9;

export interface RankOptions {
  /** How many hits to return after ranking. */
  k: number;
  /** Blend weights (default {@link DEFAULT_HYBRID_WEIGHTS}). */
  weights?: HybridWeights;
  /** Reference time for recency decay (default `Date.now()`). */
  now?: number;
  /** Apply the 7-day recency decay (default true). */
  decay?: boolean;
  /** Recency half-life in ms (default {@link DECAY_HALF_LIFE_MS}). */
  halfLifeMs?: number;
  /** Per-hit source multiplier (default {@link defaultSourceWeight}). */
  sourceWeight?: (hit: SearchHit) => number;
  /** Opt in to MMR diversity reranking (default false — keeps blend order). */
  mmr?: boolean;
  /** MMR trade-off (default {@link MMR_LAMBDA}). */
  mmrLambda?: number;
  /** Drop hits whose final score is below this (default: no floor). */
  floor?: number;
  /** Importance bonus magnitude (default {@link IMPORTANCE_BONUS}). */
  importanceBonus?: number;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

/** Default source multiplier: `global` notes weighted slightly below project notes. */
export function defaultSourceWeight(hit: SearchHit): number {
  return hit.namespace === GLOBAL_NAMESPACE ? SOURCE_WEIGHT_GLOBAL : SOURCE_WEIGHT_PROJECT;
}

/** 0.5^(age/halfLife) for project notes; 1 (undecayed) for long-lived `global` facts. */
function decayMultiplier(hit: SearchHit, now: number, halfLifeMs: number): number {
  if (hit.namespace === GLOBAL_NAMESPACE) return 1;
  const age = Math.max(0, now - hit.createdAt);
  return Math.pow(0.5, age / halfLifeMs);
}

/**
 * Okapi BM25 over an in-memory candidate corpus. Returns one raw score per doc,
 * aligned to `docs`. Standard k1=1.5, b=0.75; idf is the non-negative variant.
 */
export function bm25Scores(docs: readonly string[], query: string): number[] {
  const K1 = 1.5;
  const B = 0.75;
  const docTokens = docs.map(tokenize);
  const n = docTokens.length;
  const lengths = docTokens.map((toks) => toks.length);
  const totalLen = lengths.reduce((sum, len) => sum + len, 0);
  const avgdl = n > 0 ? totalLen / n : 0;
  const df = new Map<string, number>();
  for (const toks of docTokens) {
    for (const term of new Set(toks)) df.set(term, (df.get(term) ?? 0) + 1);
  }
  const queryTerms = [...new Set(tokenize(query))];
  return docTokens.map((toks, i) => {
    const tf = new Map<string, number>();
    for (const term of toks) tf.set(term, (tf.get(term) ?? 0) + 1);
    const len = lengths[i] ?? 0;
    let score = 0;
    for (const term of queryTerms) {
      const f = tf.get(term) ?? 0;
      if (f === 0) continue;
      const dft = df.get(term) ?? 0;
      const idf = Math.log(1 + (n - dft + 0.5) / (dft + 0.5));
      const denom = f + K1 * (1 - B + (avgdl > 0 ? (B * len) / avgdl : 0));
      score += (idf * (f * (K1 + 1))) / denom;
    }
    return score;
  });
}

interface Scored {
  hit: SearchHit;
  score: number;
  tokens: Set<string>;
}

/** Lexical cosine over token sets — MMR's diversity distance (no vectors needed). */
function lexicalSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) if (b.has(token)) intersection += 1;
  return intersection / Math.sqrt(a.size * b.size);
}

/**
 * Greedy Maximal Marginal Relevance rerank. Repeatedly picks the candidate
 * maximizing `λ·relevance − (1−λ)·maxSimToSelected`, so a near-duplicate of an
 * already-chosen note is demoted. Reranks the whole set (caller slices to k).
 */
function mmrRerank(scored: readonly Scored[], lambda: number): Scored[] {
  const remaining = [...scored];
  const selected: Scored[] = [];
  while (remaining.length > 0) {
    let bestIndex = 0;
    let bestValue = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < remaining.length; i += 1) {
      const candidate = remaining[i];
      if (candidate === undefined) continue;
      let maxSim = 0;
      for (const chosen of selected) {
        maxSim = Math.max(maxSim, lexicalSimilarity(candidate.tokens, chosen.tokens));
      }
      const value = lambda * candidate.score - (1 - lambda) * maxSim;
      if (value > bestValue) {
        bestValue = value;
        bestIndex = i;
      }
    }
    const [picked] = remaining.splice(bestIndex, 1);
    if (picked === undefined) break;
    selected.push(picked);
  }
  return selected;
}

/**
 * Rerank a vector candidate set into hybrid order. Returns hits with `score`
 * set to the final hybrid score, highest first, sliced to `opts.k` (after an
 * optional floor filter). MMR is applied only when `opts.mmr` is set.
 */
export function rankHybrid(
  candidates: readonly SearchHit[],
  query: string,
  opts: RankOptions,
): SearchHit[] {
  if (candidates.length === 0) return [];
  const weights = opts.weights ?? DEFAULT_HYBRID_WEIGHTS;
  const now = opts.now ?? Date.now();
  const halfLifeMs = opts.halfLifeMs ?? DECAY_HALF_LIFE_MS;
  const decayOn = opts.decay ?? true;
  const sourceWeight = opts.sourceWeight ?? defaultSourceWeight;
  const importanceBonus = opts.importanceBonus ?? IMPORTANCE_BONUS;

  const bm25 = bm25Scores(
    candidates.map((hit) => hit.text),
    query,
  );
  const maxBm25 = bm25.reduce((max, value) => Math.max(max, value), 0);

  const scored: Scored[] = candidates.map((hit, i) => {
    const vectorScore = clamp01(hit.score);
    const keywordScore = maxBm25 > 0 ? (bm25[i] ?? 0) / maxBm25 : 0;
    const blended = weights.vector * vectorScore + weights.keyword * keywordScore;
    const decay = decayOn ? decayMultiplier(hit, now, halfLifeMs) : 1;
    const importance = clamp01(hit.importance ?? NEUTRAL_IMPORTANCE);
    const bonus = importanceBonus * (importance - NEUTRAL_IMPORTANCE);
    const score = blended * sourceWeight(hit) * decay + bonus;
    return { hit, score, tokens: new Set(tokenize(hit.text)) };
  });
  scored.sort((a, b) => b.score - a.score);

  const ordered = opts.mmr === true ? mmrRerank(scored, opts.mmrLambda ?? MMR_LAMBDA) : scored;
  const floor = opts.floor;
  const filtered = floor === undefined ? ordered : ordered.filter((s) => s.score >= floor);
  return filtered.slice(0, Math.max(0, opts.k)).map((s) => ({ ...s.hit, score: s.score }));
}
