import { segmentUnicode } from "@sytui/core";
import type { UIKey } from "@sytui/jsx";

import type { DiffSpan, DiffSpanKind } from "./diff.ts";
import { MAX_DIFF_LINE_LENGTH, MAX_DIFF_SPANS_PER_LINE, normalizeSpans } from "./diff-spans.ts";

export const MAX_DIFF_INTRA_LINE_GRAPHEMES = 2_048;
/** Aggregate grapheme segmentation and dynamic-programming work per Diff surface. */
export const MAX_DIFF_INTRA_LINE_WORK = 4_000_000;
const MAX_DIFF_INTRA_LINE_OPERATIONS = 32_768;
/** Maximum dynamic-programming cells admitted for one intraline pair. */
const MAX_DIFF_INTRA_LINE_MATRIX_CELLS = 1_048_576;
/** Keep pathological long lines from consuming the whole render transaction. */
const MAX_DIFF_INTRA_LINE_LONG_SEGMENTATIONS = 2;
const MAX_DIFF_INTRA_LINE_LONG_SEGMENT_LENGTH = MAX_DIFF_INTRA_LINE_GRAPHEMES;
const MAX_DIFF_INTRA_LINE_CACHE_ENTRIES = 16;

export type IntralineBudget = {
  workRemaining: number;
  operationsRemaining: number;
  spansRemaining: number;
};

export type ExplicitSpanAdmission = Readonly<{ fallback: boolean; spans?: readonly DiffSpan[] }>;

export function createIntralineBudget(): IntralineBudget {
  return {
    workRemaining: MAX_DIFF_INTRA_LINE_WORK,
    operationsRemaining: MAX_DIFF_INTRA_LINE_OPERATIONS,
    spansRemaining: MAX_DIFF_INTRA_LINE_OPERATIONS,
  };
}

/** Admit explicit spans only while the component's bounded paint budget remains. */
export function admitExplicitSpans(
  spans: readonly DiffSpan[] | undefined,
  content: string | undefined,
  budget: IntralineBudget,
): ExplicitSpanAdmission {
  if (spans === undefined) return { fallback: false };
  const overflowed = !Array.isArray(spans) || spans.length > MAX_DIFF_SPANS_PER_LINE;
  const work = estimateExplicitSpanWork(spans, content);
  // Keep malformed but bounded arrays on the normal validation path so callers
  // receive the existing structured-span error instead of a silent fallback.
  if (work === null && !overflowed) return { fallback: false, spans: normalizeSpans(spans) };
  const exceeded =
    overflowed ||
    work === null ||
    spans.length > budget.spansRemaining ||
    work > budget.workRemaining;
  if (work !== null) budget.workRemaining = Math.max(0, budget.workRemaining - work);
  if (exceeded) {
    budget.spansRemaining = 0;
    return { fallback: true };
  }
  budget.spansRemaining -= spans.length;
  return { fallback: false, spans: normalizeSpans(spans) };
}

function estimateExplicitSpanWork(
  spans: readonly DiffSpan[],
  content: string | undefined,
): number | null {
  if (!Array.isArray(spans)) return null;
  let work = spans.length;
  const limit = Math.min(spans.length, MAX_DIFF_SPANS_PER_LINE);
  for (let index = 0; index < limit; index += 1) {
    const candidate: unknown = spans[index];
    if (!isRecord(candidate) || typeof candidate.text !== "string") return null;
    const textLength =
      content === undefined
        ? MAX_DIFF_LINE_LENGTH
        : Math.min(candidate.text.length, MAX_DIFF_LINE_LENGTH);
    work += textLength * 3 + 1;
  }
  return work;
}

export function withIntralineSpans(
  rows: readonly NormalizedDiffLine[],
  enabled: boolean,
  budget: IntralineBudget = createIntralineBudget(),
): readonly NormalizedDiffLine[] {
  const result = [...rows];
  if (!enabled || rows.length < 2 || budget.spansRemaining <= 0) return Object.freeze(result);
  const segmentation = createGraphemeSegmentationState();
  for (let index = 0; index + 1 < result.length; index += 1) {
    if (budget.workRemaining <= 0 || budget.operationsRemaining <= 0) break;
    const removed = result[index];
    const added = result[index + 1];
    if (
      removed === undefined ||
      added === undefined ||
      removed.kind !== "removed" ||
      added.kind !== "added" ||
      removed.spans !== undefined ||
      added.spans !== undefined
    ) {
      continue;
    }
    const pair = intralinePair(removed.content, added.content, budget, segmentation);
    if (pair === null) continue;
    const pairSpanCount = pair.value.removed.length + pair.value.added.length;
    if (pairSpanCount > budget.spansRemaining) break;
    budget.spansRemaining -= pairSpanCount;
    result[index] = { ...removed, spans: pair.value.removed };
    result[index + 1] = { ...added, spans: pair.value.added };
  }
  return Object.freeze(result);
}

interface NormalizedDiffLine {
  readonly id: UIKey;
  readonly kind: "added" | "removed" | "context" | "hunk" | "meta";
  readonly content: string;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly spans?: readonly DiffSpan[];
}

interface IntralinePair {
  readonly removed: readonly DiffSpan[];
  readonly added: readonly DiffSpan[];
}

interface IntralinePairResult {
  readonly value: IntralinePair;
}

interface IntralineOperation {
  readonly kind: DiffSpanKind;
  readonly text: string;
}

interface GraphemeSegmentationState {
  readonly cache: Map<string, readonly string[] | null>;
  longSegmentationsRemaining: number;
}

function createGraphemeSegmentationState(): GraphemeSegmentationState {
  return {
    cache: new Map<string, readonly string[] | null>(),
    longSegmentationsRemaining: MAX_DIFF_INTRA_LINE_LONG_SEGMENTATIONS,
  };
}

function intralinePair(
  before: string,
  after: string,
  budget: IntralineBudget,
  segmentation: GraphemeSegmentationState,
): IntralinePairResult | null {
  if (before.length + after.length > budget.operationsRemaining) budget.operationsRemaining = 0;
  if (budget.operationsRemaining === 0) return null;
  const estimatedWork = intralineWorkEstimate(before.length, after.length);
  if (estimatedWork > budget.workRemaining) budget.workRemaining = 0;
  if (budget.workRemaining === 0) return null;
  budget.workRemaining -= estimatedWork;
  let oldClusters: readonly string[] | null;
  let newClusters: readonly string[] | null;
  try {
    oldClusters = graphemeParts(before, segmentation);
    newClusters = graphemeParts(after, segmentation);
  } catch (cause: unknown) {
    if (cause instanceof RangeError || cause instanceof TypeError) return null;
    throw cause;
  }
  if (
    oldClusters === null ||
    newClusters === null ||
    oldClusters.length > MAX_DIFF_INTRA_LINE_GRAPHEMES ||
    newClusters.length > MAX_DIFF_INTRA_LINE_GRAPHEMES
  ) {
    return null;
  }
  const work = (oldClusters.length + 1) * (newClusters.length + 1);
  const operationEstimate = oldClusters.length + newClusters.length;
  if (work > estimatedWork || work > MAX_DIFF_INTRA_LINE_MATRIX_CELLS) return null;
  if (operationEstimate > budget.operationsRemaining) budget.operationsRemaining = 0;
  if (budget.operationsRemaining === 0) return null;
  const operations = alignGraphemes(oldClusters, newClusters, budget);
  if (operations === null) return null;
  return {
    value: {
      removed: Object.freeze(
        operations
          .filter((operation) => operation.kind !== "added")
          .map((operation) => ({ kind: operation.kind, text: operation.text })),
      ),
      added: Object.freeze(
        operations
          .filter((operation) => operation.kind !== "removed")
          .map((operation) => ({ kind: operation.kind, text: operation.text })),
      ),
    },
  };
}

function intralineWorkEstimate(beforeLength: number, afterLength: number): number {
  return (beforeLength + 1) * (afterLength + 1) + beforeLength + afterLength;
}

function graphemeParts(
  value: string,
  segmentation: GraphemeSegmentationState,
): readonly string[] | null {
  if (segmentation.cache.has(value)) return segmentation.cache.get(value) ?? null;
  const isLong = value.length > MAX_DIFF_INTRA_LINE_LONG_SEGMENT_LENGTH;
  if (isLong) {
    if (segmentation.longSegmentationsRemaining <= 0) return null;
    segmentation.longSegmentationsRemaining -= 1;
  }
  const result = segmentUnicode({ text: value });
  if (!result.ok) {
    cacheGraphemeParts(segmentation, value, null);
    return null;
  }
  const clusters = result.value.clusters;
  if (clusters.some((cluster) => cluster.kind === "hard-break" || cluster.text.length === 0)) {
    cacheGraphemeParts(segmentation, value, null);
    return null;
  }
  const parts = clusters.map((cluster) => cluster.text);
  const valid = parts.join("") === value ? parts : null;
  cacheGraphemeParts(segmentation, value, valid);
  return valid;
}

function cacheGraphemeParts(
  segmentation: GraphemeSegmentationState,
  value: string,
  parts: readonly string[] | null,
): void {
  if (segmentation.cache.size >= MAX_DIFF_INTRA_LINE_CACHE_ENTRIES) return;
  segmentation.cache.set(value, parts);
}

function alignGraphemes(
  oldClusters: readonly string[],
  newClusters: readonly string[],
  budget: IntralineBudget,
): readonly IntralineOperation[] | null {
  const columns = newClusters.length + 1;
  let matrix: Uint16Array;
  try {
    matrix = new Uint16Array((oldClusters.length + 1) * columns);
  } catch (error: unknown) {
    if (error instanceof RangeError) return null;
    throw error;
  }
  for (let oldIndex = oldClusters.length - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newClusters.length - 1; newIndex >= 0; newIndex -= 1) {
      const index = oldIndex * columns + newIndex;
      const nextOld = (oldIndex + 1) * columns + newIndex;
      const nextNew = oldIndex * columns + newIndex + 1;
      matrix[index] =
        oldClusters[oldIndex] === newClusters[newIndex]
          ? (matrix[nextOld + 1] ?? 0) + 1
          : Math.max(matrix[nextOld] ?? 0, matrix[nextNew] ?? 0);
    }
  }
  const operations: IntralineOperation[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldClusters.length || newIndex < newClusters.length) {
    const oldValue = oldClusters[oldIndex];
    const newValue = newClusters[newIndex];
    if (oldValue !== undefined && newValue !== undefined && oldValue === newValue) {
      if (!appendOperation(operations, { kind: "equal", text: oldValue }, budget)) return null;
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    const canRemove = oldValue !== undefined;
    const canAdd = newValue !== undefined;
    const removeScore = canRemove ? (matrix[(oldIndex + 1) * columns + newIndex] ?? 0) : -1;
    const addScore = canAdd ? (matrix[oldIndex * columns + newIndex + 1] ?? 0) : -1;
    if (canRemove && (!canAdd || removeScore >= addScore)) {
      if (!appendOperation(operations, { kind: "removed", text: oldValue }, budget)) return null;
      oldIndex += 1;
    } else if (canAdd) {
      if (!appendOperation(operations, { kind: "added", text: newValue }, budget)) return null;
      newIndex += 1;
    }
  }
  return Object.freeze(operations);
}

function appendOperation(
  operations: IntralineOperation[],
  operation: IntralineOperation,
  budget: IntralineBudget,
): boolean {
  if (budget.operationsRemaining <= 0) return false;
  budget.operationsRemaining -= 1;
  const previous = operations[operations.length - 1];
  if (previous?.kind === operation.kind) {
    operations[operations.length - 1] = {
      kind: previous.kind,
      text: previous.text + operation.text,
    };
    return true;
  }
  if (operations.length >= MAX_DIFF_SPANS_PER_LINE) return false;
  operations.push(operation);
  return true;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
