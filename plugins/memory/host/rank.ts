import { compareMemoryIds, type MemoryRecord } from "../src/protocol.ts";

const DAY = 86_400_000;
const K1 = 1.2;
const B = 0.75;
const STOP = new Set(
  "a about an and are as at be but by did do does for from has have how i if in is it its my of on or so that the their then there this to was we were what when which will with you your".split(
    " ",
  ),
);

/** Plural folding only ("memories" and "memory" meet, "uses" and "use" meet); no language model. */
const fold = (word: string) =>
  word.length > 4 && word.endsWith("ies")
    ? `${word.slice(0, -3)}y`
    : word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
      ? word.slice(0, -1)
      : word;

export const tokenize = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !STOP.has(word))
    .map(fold);

export interface RankSettings {
  /** How much a brand-new memory gains: score x (1 + recencyWeight x recency). */
  readonly recencyWeight: number;
  /** Days for the recency factor to halve. */
  readonly recencyHalfLifeDays: number;
  /** Extra factor for pinned memories: score x (1 + pinBoost). */
  readonly pinBoost: number;
}
/** Cosine similarities from a local embedding model, blended with the keyword score. */
export interface Semantic {
  /** Per memory id, 0 to 1. */
  readonly similarity: ReadonlyMap<string, number>;
  /** Share of the blended relevance that comes from similarity (the rest is BM25). */
  readonly weight: number;
  /** A memory with no keyword match still ranks when it is at least this similar. */
  readonly minSimilarity: number;
}
export interface Ranked {
  readonly record: MemoryRecord;
  readonly score: number;
  /** BM25 relevance scaled so the best match is 1; blended with similarity when that is on. */
  readonly relevance: number;
  /** Cosine similarity to the query; absent when semantic recall is off or unavailable. */
  readonly similarity?: number;
  /** 1 for a memory written now, halving every half-life; 0 when its age is unknown. */
  readonly recency: number;
  readonly pinned: boolean;
  /** Query words the memory contains. */
  readonly matched: readonly string[];
}

/**
 * Local BM25 over each memory's id, source label and text, scaled by recency and pins. Without
 * `semantic`, a memory that shares no word with the query never ranks, however pinned or new;
 * `minCoverage` also drops matches that hold too small a share of the query's words. With it,
 * relevance blends BM25 and similarity, and a memory with no shared word ranks when similar enough.
 */
export function rank(
  records: readonly MemoryRecord[],
  query: string,
  settings: RankSettings,
  pinned: ReadonlySet<string>,
  now: number,
  minCoverage = 0,
  semantic?: Semantic,
): Ranked[] {
  const terms = [...new Set(tokenize(query))];
  if ((!terms.length && !semantic) || !records.length) return [];
  const docs = records.map((record) =>
    tokenize(`${record.id} ${record.source.label} ${record.text}`),
  );
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1;
  const frequency = new Map<string, number>();
  for (const doc of docs)
    for (const term of new Set(doc)) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  const scored = docs.map((doc, index) => {
    const counts = new Map<string, number>();
    for (const word of doc) counts.set(word, (counts.get(word) ?? 0) + 1);
    const matched = terms.filter((term) => counts.has(term));
    let raw = 0;
    for (const term of matched) {
      const f = counts.get(term) ?? 0;
      const n = frequency.get(term) ?? 0;
      const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
      raw += (idf * f * (K1 + 1)) / (f + K1 * (1 - B + (B * doc.length) / average));
    }
    return { record: records[index] as MemoryRecord, raw, matched };
  });
  const best = Math.max(...scored.map(({ raw }) => raw));
  const similarityOf = (id: string) => semantic?.similarity.get(id) ?? 0;
  return scored
    .filter(
      ({ record, raw, matched }) =>
        (raw > 0 && matched.length / terms.length >= minCoverage) ||
        (semantic !== undefined && similarityOf(record.id) >= semantic.minSimilarity),
    )
    .map(({ record, raw, matched }) => {
      const written = record.writtenBy.writtenAt;
      const age = written === undefined ? Infinity : Math.max(0, now - written);
      const recency =
        written === undefined ? 0 : 0.5 ** (age / (settings.recencyHalfLifeDays * DAY));
      const isPinned = pinned.has(record.id);
      const similarity = semantic ? similarityOf(record.id) : undefined;
      const keyword = best > 0 ? raw / best : 0;
      const relevance =
        semantic && similarity !== undefined
          ? (1 - semantic.weight) * keyword + semantic.weight * similarity
          : keyword;
      const score =
        relevance * (1 + settings.recencyWeight * recency + (isPinned ? settings.pinBoost : 0));
      return {
        record,
        score,
        relevance,
        ...(similarity === undefined ? {} : { similarity }),
        recency,
        pinned: isPinned,
        matched,
      };
    })
    .toSorted((a, b) => b.score - a.score || compareMemoryIds(a.record.id, b.record.id));
}
