import { buildLineBreakClusters } from "./line-break-grapheme.ts";
import { classifyBoundaries, isMandatoryCluster } from "./line-break-rules.ts";
import {
  LINE_BREAK_PROFILE,
  type LineBreakAnalysis,
  type LineBreakBoundary,
  type LineBreakClass,
  type LineBreakCluster,
  type LineBreakOpportunity,
  type LineBreakProfile,
  type LineBreakRequest,
  type LineWrapRequest,
  type WrappedLine,
} from "./line-break-types.ts";

const MAX_TEXT_UNITS = 1_000_000;
const MAX_COLUMNS = 32_768;

export { LINE_BREAK_PROFILE };
export type {
  LineBreakAnalysis,
  LineBreakBoundary,
  LineBreakClass,
  LineBreakCluster,
  LineBreakOpportunity,
  LineBreakProfile,
  LineBreakRequest,
  LineWrapRequest,
  WrappedLine,
};

/**
 * Applies the deterministic, terminal-relevant subset of UAX #14.
 *
 * It reports every boundary between grapheme clusters, so callers can choose
 * their own layout policy without splitting a combining sequence, flag, or
 * ZWJ emoji. Hard line terminators are marked mandatory; spaces and common
 * punctuation are marked as opportunities.
 *
 * This is intentionally a terminal-focused subset, not a full UAX #14
 * conformance claim. A bounded set of Unicode 17 LineBreakTest vectors covers
 * the supported terminal rules; dictionary and locale-specific tailoring stay
 * outside this deterministic core.
 */
export function analyzeLineBreaks(input: string | LineBreakRequest): LineBreakAnalysis {
  const request = typeof input === "string" ? { text: input } : input;
  validateText(request.text);
  const ambiguousWidth = request.ambiguousWidth ?? 1;
  const clusters = buildLineBreakClusters(request.text, ambiguousWidth);
  return analyzeLineBreakClusters(clusters);
}

function analyzeLineBreakClusters(clusters: readonly LineBreakCluster[]): LineBreakAnalysis {
  const boundaries: LineBreakBoundary[] = [];
  const boundaryKinds = classifyBoundaries(clusters);
  for (let index = 0; index < clusters.length - 1; index += 1) {
    const left = clusters[index];
    const right = clusters[index + 1];
    if (left === undefined || right === undefined) continue;
    const kind = boundaryKinds[index] ?? "prohibited";
    boundaries.push(
      Object.freeze({
        offset: left.sourceEnd,
        kind,
        leftClusterIndex: index,
        rightClusterIndex: index + 1,
        leftClass: left.lineBreakClass,
        rightClass: right.lineBreakClass,
      }),
    );
  }
  const last = clusters[clusters.length - 1];
  if (last !== undefined) {
    boundaries.push(
      Object.freeze({
        offset: last.sourceEnd,
        kind: "mandatory",
        leftClusterIndex: clusters.length - 1,
        rightClusterIndex: null,
        leftClass: last.lineBreakClass,
        rightClass: null,
      }),
    );
  }
  return Object.freeze({
    profile: LINE_BREAK_PROFILE,
    clusters: Object.freeze(clusters),
    boundaries: Object.freeze(boundaries),
  });
}

/**
 * Greedily wraps text at the last fitting UAX #14 opportunity. A long word is
 * split only at grapheme boundaries when no opportunity fits the viewport.
 */
export function wrapLineBreaks(request: LineWrapRequest): readonly WrappedLine[] {
  validateText(request.text);
  validateColumns(request.columns);
  const analysis = analyzeLineBreaks(request);
  return wrapAnalyzedLineBreaks(request, analysis);
}

/**
 * Wraps an already segmented sequence. The Unicode renderer has already
 * paid for grapheme segmentation and supplies the same source ranges here;
 * rebuilding a second grapheme sequence would make every text render do the
 * work twice.
 */
export function wrapLineBreaksFromClusters(
  request: LineWrapRequest,
  clusters: readonly LineBreakCluster[],
): readonly WrappedLine[] {
  validateText(request.text);
  validateColumns(request.columns);
  return wrapAnalyzedLineBreaks(request, analyzeLineBreakClusters(clusters));
}

/** Wraps an admitted cluster sequence without materializing per-line text. */
export function wrapLineBreakRangesFromClusters(
  request: LineWrapRequest,
  clusters: readonly LineBreakCluster[],
): readonly WrappedLine[] {
  validateText(request.text);
  validateColumns(request.columns);
  return wrapAnalyzedLineBreaks(request, analyzeLineBreakClusters(clusters), false);
}

function wrapAnalyzedLineBreaks(
  request: LineWrapRequest,
  analysis: LineBreakAnalysis,
  includeText = true,
): readonly WrappedLine[] {
  const clusters = analysis.clusters;
  const clusterWidths = validateClusterWidths(clusters, request.clusterWidths);
  const initialColumn = request.initialColumn ?? 0;
  validateInitialColumn(initialColumn, request.columns);
  const tabSize = request.tabSize;
  if (tabSize !== undefined) validateTabSize(tabSize);
  if (clusters.length === 0) return Object.freeze([]);

  const boundaryKinds = new Map<number, LineBreakOpportunity>();
  for (const boundary of analysis.boundaries) {
    if (boundary.rightClusterIndex !== null && boundary.leftClusterIndex !== null) {
      boundaryKinds.set(boundary.leftClusterIndex, boundary.kind);
    }
  }

  const lines: WrappedLine[] = [];
  let cursor = 0;
  let lineStart = 0;
  let width = 0;
  let lineInitialColumn = initialColumn;
  let lastAllowed = -1;
  let widthAtLastAllowed = 0;

  while (cursor < clusters.length) {
    const cluster = clusters[cursor];
    if (cluster === undefined) break;
    if (isMandatoryCluster(cluster)) {
      appendLine(
        lines,
        clusters,
        lineStart,
        cursor,
        width,
        true,
        lineInitialColumn + width > request.columns,
        includeText,
      );
      cursor += 1;
      lineStart = cursor;
      width = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      widthAtLastAllowed = 0;
      continue;
    }

    const nextWidth =
      width + widthForCluster(cluster, cursor, lineInitialColumn + width, clusterWidths, tabSize);
    if (
      lineInitialColumn + nextWidth > request.columns &&
      (lineStart < cursor || lineInitialColumn > 0)
    ) {
      if (lastAllowed >= lineStart) {
        appendLine(
          lines,
          clusters,
          lineStart,
          lastAllowed + 1,
          widthAtLastAllowed,
          false,
          lineInitialColumn + widthAtLastAllowed > request.columns,
          includeText,
        );
        cursor = lastAllowed + 1;
      } else if (lineStart < cursor) {
        appendLine(
          lines,
          clusters,
          lineStart,
          cursor,
          width,
          false,
          lineInitialColumn + width > request.columns,
          includeText,
        );
      } else {
        appendLine(lines, clusters, lineStart, cursor, 0, false, false, includeText);
      }
      lineStart = cursor;
      width = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      widthAtLastAllowed = 0;
      continue;
    }

    width = nextWidth;
    const kind = boundaryKinds.get(cursor);
    if (kind === "allowed") {
      lastAllowed = cursor;
      widthAtLastAllowed = width;
    } else if (kind === "mandatory") {
      appendLine(lines, clusters, lineStart, cursor + 1, width, true, false, includeText);
      cursor += 1;
      lineStart = cursor;
      width = 0;
      lineInitialColumn = 0;
      lastAllowed = -1;
      widthAtLastAllowed = 0;
      continue;
    }
    cursor += 1;
  }

  if (lineStart < clusters.length) {
    appendLine(
      lines,
      clusters,
      lineStart,
      clusters.length,
      width,
      false,
      lineInitialColumn + width > request.columns,
      includeText,
    );
  } else if (clusters.length > 0 && isMandatoryCluster(clusters[clusters.length - 1])) {
    appendLine(lines, clusters, clusters.length, clusters.length, 0, false, false, includeText);
  }
  return Object.freeze(lines);
}

function appendLine(
  lines: WrappedLine[],
  clusters: readonly LineBreakCluster[],
  start: number,
  end: number,
  width: number,
  hardBreak: boolean,
  overflow: boolean,
  includeText: boolean,
): void {
  const first = clusters[start];
  const last = end > start ? clusters[end - 1] : undefined;
  const sourceStart = first?.sourceStart ?? last?.sourceEnd ?? clusters[start - 1]?.sourceEnd ?? 0;
  const sourceEnd = last?.sourceEnd ?? sourceStart;
  const text = includeText
    ? end - start === 1
      ? (first?.text ?? "")
      : clusters
          .slice(start, end)
          .map((cluster) => cluster.text)
          .join("")
    : "";
  lines.push(
    Object.freeze({
      text,
      sourceStart,
      sourceEnd,
      width,
      hardBreak,
      overflow,
    }),
  );
}

function validateText(text: string): void {
  if (typeof text !== "string") throw new TypeError("line-break text must be a string");
  if (text.length > MAX_TEXT_UNITS)
    throw new RangeError("line-break text exceeds 1000000 UTF-16 units");
}

function validateColumns(columns: number): void {
  if (!Number.isSafeInteger(columns) || columns < 1 || columns > MAX_COLUMNS) {
    throw new RangeError("line-break columns must be a positive safe integer no larger than 32768");
  }
}

function validateInitialColumn(initialColumn: number, columns: number): void {
  if (!Number.isSafeInteger(initialColumn) || initialColumn < 0 || initialColumn > columns) {
    throw new RangeError("line-break initial column must be within the viewport");
  }
}

function validateTabSize(tabSize: number): void {
  if (!Number.isSafeInteger(tabSize) || tabSize < 1 || tabSize > MAX_COLUMNS) {
    throw new RangeError("line-break tab size must be a positive safe integer");
  }
}

function validateClusterWidths(
  clusters: readonly LineBreakCluster[],
  clusterWidths: readonly number[] | undefined,
): readonly number[] | undefined {
  if (clusterWidths === undefined) return undefined;
  if (clusterWidths.length !== clusters.length) {
    throw new RangeError("line-break cluster widths must match grapheme cluster count");
  }
  for (const width of clusterWidths) {
    if (!Number.isSafeInteger(width) || width < 0 || width > MAX_COLUMNS) {
      throw new RangeError("line-break cluster widths must be bounded safe integers");
    }
  }
  return clusterWidths;
}

function widthForCluster(
  cluster: LineBreakCluster,
  index: number,
  column: number,
  clusterWidths: readonly number[] | undefined,
  tabSize: number | undefined,
): number {
  if (cluster.text === "\t" && tabSize !== undefined) {
    return tabSize - (column % tabSize || 0);
  }
  return clusterWidths?.[index] ?? cluster.width;
}
