import type { CatalogueComponent } from "./component-types.ts";
import { segmentUnicode } from "@sytui/core";
import {
  View as NativeView,
  type StyleClassName,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text, type TextProps } from "./controls.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";

export const DEFAULT_DIFF_MAX_LINES = 512;
export const MAX_DIFF_LINES = 8_192;
export const MAX_DIFF_MATERIALIZED = 2_048;
export const MAX_DIFF_LINE_LENGTH = 16_384;
export const MAX_DIFF_SOURCE_LENGTH = 4 * 1024 * 1024;
export const MAX_DIFF_LABEL_LENGTH = 4_096;
export const MAX_DIFF_SEMANTIC_PREVIEW_LENGTH = 4_096;
export const MAX_DIFF_INTRA_LINE_GRAPHEMES = 2_048;
export const MAX_DIFF_SPANS_PER_LINE = 512;
/** Aggregate grapheme segmentation and dynamic-programming work per Diff surface. */
export const MAX_DIFF_INTRA_LINE_WORK = 4_000_000;
const MAX_DIFF_INTRA_LINE_OPERATIONS = 32_768;
/** Maximum dynamic-programming cells admitted for one intraline pair. */
const MAX_DIFF_INTRA_LINE_MATRIX_CELLS = 1_048_576;

export type DiffLineKind = "added" | "removed" | "context" | "hunk" | "meta";

export type DiffSpanKind = "added" | "removed" | "equal";

/** A grapheme-safe changed or unchanged segment within one diff row. */
export interface DiffSpan {
  readonly kind: DiffSpanKind;
  readonly text: string;
}

/** A line in an already-normalized unified diff. */
export interface DiffLine {
  readonly id?: UIKey;
  readonly kind?: DiffLineKind;
  /** Alias accepted for callers that use patch terminology. */
  readonly type?: DiffLineKind;
  readonly content?: string;
  /** Alias accepted for callers that already model text rows. */
  readonly text?: string;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly oldLineNumber?: number;
  readonly newLineNumber?: number;
  /** Optional renderer-neutral intraline segments covering `content`. */
  readonly spans?: readonly DiffSpan[];
}

export type DiffLineInput = DiffLine | string;
export type DiffSource = string | readonly string[];

export interface DiffProps extends UICommonProps {
  /** Structured rows take precedence over source/before/after inputs. */
  readonly lines?: readonly DiffLineInput[];
  /** A complete unified patch, including optional file headers and hunks. */
  readonly source?: string;
  /** Alias for source, useful when the value came from a patch loader. */
  readonly patch?: string;
  /** OpenTUI-compatible alias for a complete unified patch string. */
  readonly diff?: string;
  /** Original and updated text used to produce a bounded unified diff. */
  readonly before?: DiffSource;
  readonly after?: DiffSource;
  readonly old?: DiffSource;
  readonly new?: DiffSource;
  readonly oldText?: string;
  readonly newText?: string;
  readonly oldLines?: readonly string[];
  readonly newLines?: readonly string[];
  readonly label?: string;
  /** Terminal width used to choose the line-number and content layout. */
  readonly columns?: number;
  /** Maximum physical rows projected into the UI tree. */
  readonly maxLines?: number;
  /** Alias for callers that use the same budget as log/transcript surfaces. */
  readonly maxMaterialized?: number;
  readonly showLineNumbers?: boolean;
  /** Omits paint hints while retaining the textual +/- markers. */
  readonly noColor?: boolean;
  /** Compute bounded grapheme-safe spans for adjacent removed/added rows. */
  readonly intraline?: boolean;
  readonly emptyLabel?: string;
}

interface NormalizedDiffLine {
  readonly id: UIKey;
  readonly kind: DiffLineKind;
  readonly content: string;
  readonly oldLine?: number;
  readonly newLine?: number;
  readonly spans?: readonly DiffSpan[];
}

interface DiffCounts {
  readonly added: number;
  readonly removed: number;
  readonly context: number;
}

type DiffWidthMode = "minimal" | "compact" | "standard" | "wide";

/**
 * Render a bounded unified diff. The component accepts structured rows,
 * patches, or before/after text while keeping all parsing and materialization
 * work inside explicit limits.
 */
export const Diff: CatalogueComponent<DiffProps> = (props: DiffProps): UIElement => {
  const {
    children,
    lines,
    source,
    patch,
    diff,
    before,
    after,
    old,
    new: updated,
    oldText,
    newText,
    oldLines,
    newLines,
    label: sourceLabel = "diff",
    columns,
    maxLines,
    maxMaterialized,
    showLineNumbers = true,
    noColor = false,
    intraline = true,
    emptyLabel = "no changes",
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_DIFF_LABEL_LENGTH, "diff");
  const input = resolveInput({
    rows: lines,
    source: source ?? patch ?? diff,
    before: before ?? old ?? oldText ?? oldLines,
    after: after ?? updated ?? newText ?? newLines,
  });
  const logicalRows = normalizeRows(input, intraline);
  const limit = boundedMaterialized(maxLines ?? maxMaterialized);
  const visibleRows = materializeRows(logicalRows, limit);
  const mode = widthMode(boundedColumns(columns));
  const counts = countRows(logicalRows);
  const rowChildren = visibleRows.map((row) => diffRow(row, mode, showLineNumbers, noColor));
  const safeEmptyLabel = boundedText(emptyLabel, MAX_DIFF_LINE_LENGTH, "no changes");
  const content =
    rowChildren.length === 0
      ? [
          Text({
            text: safeEmptyLabel,
            tone: "muted",
            semantics: { role: "status", name: label, value: safeEmptyLabel },
          }),
        ]
      : rowChildren;
  const summary = diffSummary(counts, logicalRows.length);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? content : [...content, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "column",
        width: fraction(1),
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: {
        ...rest.semantics,
        role: "list",
        name: rest.semantics?.name ?? label,
        value: rest.semantics?.value ?? summary,
      },
    }),
  );
};

interface DiffInput {
  readonly rows?: readonly DiffLineInput[];
  readonly source?: string;
  readonly before?: DiffSource;
  readonly after?: DiffSource;
}

function resolveInput(input: DiffInput): DiffInput {
  if (input.rows !== undefined) return input;
  if (input.source !== undefined) return { source: input.source };
  if (input.before !== undefined || input.after !== undefined) {
    return { before: input.before ?? "", after: input.after ?? "" };
  }
  return {};
}

function normalizeRows(input: DiffInput, intraline: boolean): readonly NormalizedDiffLine[] {
  if (input.rows !== undefined)
    return withIntralineSpans(normalizeStructuredRows(input.rows), intraline);
  if (input.source !== undefined) return normalizePatch(input.source, intraline);
  if (input.before !== undefined || input.after !== undefined) {
    return compareSources(input.before ?? "", input.after ?? "", intraline);
  }
  return [];
}

function normalizeStructuredRows(rows: readonly DiffLineInput[]): readonly NormalizedDiffLine[] {
  const normalized: NormalizedDiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  const limit = Math.min(rows.length, MAX_DIFF_LINES - 1);
  for (let index = 0; index < limit; index += 1) {
    const source = rows[index];
    if (source === undefined) continue;
    const row = normalizeStructuredRow(source, index, oldLine, newLine);
    normalized.push(row);
    if (row.oldLine !== undefined) oldLine = row.oldLine + 1;
    else if (row.kind === "removed" || row.kind === "context") oldLine += 1;
    if (row.newLine !== undefined) newLine = row.newLine + 1;
    else if (row.kind === "added" || row.kind === "context") newLine += 1;
  }
  if (rows.length > limit) normalized.push(truncationRow(normalized.length));
  return Object.freeze(normalized);
}

function normalizeStructuredRow(
  source: DiffLineInput,
  index: number,
  oldLine: number,
  newLine: number,
): NormalizedDiffLine {
  if (typeof source === "string") {
    return {
      id: index,
      kind: "context",
      content: boundedLine(source),
      oldLine,
      newLine,
    };
  }
  const kind = normalizeKind(source.kind ?? source.type);
  const sourceContent = source.content ?? source.text;
  const providedSpans = source.spans === undefined ? undefined : normalizeSpans(source.spans);
  const content = boundedLine(
    sourceContent ?? (providedSpans === undefined ? "" : spansText(providedSpans)),
  );
  const spans =
    providedSpans === undefined ? undefined : requireSpansContent(providedSpans, content);
  const explicitOld = safeLineNumber(source.oldLine ?? source.oldLineNumber);
  const explicitNew = safeLineNumber(source.newLine ?? source.newLineNumber);
  return {
    id: source.id ?? index,
    kind,
    content,
    ...(kind === "removed" || kind === "context"
      ? { oldLine: explicitOld ?? oldLine }
      : explicitOld === undefined
        ? {}
        : { oldLine: explicitOld }),
    ...(kind === "added" || kind === "context"
      ? { newLine: explicitNew ?? newLine }
      : explicitNew === undefined
        ? {}
        : { newLine: explicitNew }),
    ...(spans === undefined ? {} : { spans }),
  };
}

function normalizePatch(source: string, intraline: boolean): readonly NormalizedDiffLine[] {
  const bounded = boundedText(source, MAX_DIFF_SOURCE_LENGTH);
  const lines = splitSourceLines(bounded);
  const normalized: NormalizedDiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let inHunk = false;
  let truncated = false;
  for (let index = 0; index < lines.length && normalized.length < MAX_DIFF_LINES - 1; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const hunk = parseHunkHeader(line);
    if (hunk !== null) {
      oldLine = hunk.oldStart;
      newLine = hunk.newStart;
      inHunk = true;
      normalized.push({ id: index, kind: "hunk", content: boundedLine(line) });
      continue;
    }
    if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff ")) {
      normalized.push({ id: index, kind: "meta", content: boundedLine(line) });
      continue;
    }
    if (line.startsWith("+")) {
      normalized.push({
        id: index,
        kind: "added",
        content: boundedLine(line.slice(1)),
        newLine,
      });
      newLine += 1;
      continue;
    }
    if (line.startsWith("-")) {
      normalized.push({
        id: index,
        kind: "removed",
        content: boundedLine(line.slice(1)),
        oldLine,
      });
      oldLine += 1;
      continue;
    }
    if (line.startsWith(" ") && inHunk) {
      normalized.push({
        id: index,
        kind: "context",
        content: boundedLine(line.slice(1)),
        oldLine,
        newLine,
      });
      oldLine += 1;
      newLine += 1;
      continue;
    }
    if (line.startsWith("\\")) {
      normalized.push({ id: index, kind: "meta", content: boundedLine(line) });
      continue;
    }
    normalized.push({ id: index, kind: "meta", content: boundedLine(line) });
  }
  if (lines.length > MAX_DIFF_LINES - 1 || bounded.length < source.length) truncated = true;
  if (truncated) normalized.push(truncationRow(normalized.length));
  return withIntralineSpans(normalized, intraline);
}

function compareSources(
  before: DiffSource,
  after: DiffSource,
  intraline: boolean,
): readonly NormalizedDiffLine[] {
  const oldLines = sourceLines(before);
  const newLines = sourceLines(after);
  const matrix = lcsMatrix(oldLines, newLines);
  const alignmentSimplified = matrix === null;
  const alignment = matrix ?? [];
  const result: NormalizedDiffLine[] = [];
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldLines.length || newIndex < newLines.length) {
    const oldValue = oldLines[oldIndex];
    const newValue = newLines[newIndex];
    if (oldValue !== undefined && newValue !== undefined && oldValue === newValue) {
      result.push({
        id: result.length,
        kind: "context",
        content: oldValue,
        oldLine: oldIndex + 1,
        newLine: newIndex + 1,
      });
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    const canAdd = newIndex < newLines.length;
    const canRemove = oldIndex < oldLines.length;
    const removeScore = canRemove ? (alignment[oldIndex + 1]?.[newIndex] ?? 0) : -1;
    const addScore = canAdd ? (alignment[oldIndex]?.[newIndex + 1] ?? 0) : -1;
    if (canRemove && (!canAdd || removeScore >= addScore)) {
      result.push({
        id: result.length,
        kind: "removed",
        content: oldValue ?? "",
        oldLine: oldIndex + 1,
      });
      oldIndex += 1;
    } else if (canAdd) {
      result.push({
        id: result.length,
        kind: "added",
        content: newValue ?? "",
        newLine: newIndex + 1,
      });
      newIndex += 1;
    }
    if (result.length >= MAX_DIFF_LINES - 1) break;
  }
  if (
    alignmentSimplified ||
    oldLines.length > MAX_DIFF_COMPARISON_LINES ||
    newLines.length > MAX_DIFF_COMPARISON_LINES
  ) {
    result.push(truncationRow(result.length));
  }
  return withIntralineSpans(result, intraline);
}

const MAX_DIFF_COMPARISON_LINES = 512;
const MAX_DIFF_LCS_CELLS = 1_024;

function lcsMatrix(
  oldLines: readonly string[],
  newLines: readonly string[],
): readonly (readonly number[])[] | null {
  const rows = Math.min(oldLines.length, MAX_DIFF_COMPARISON_LINES);
  const columns = Math.min(newLines.length, MAX_DIFF_COMPARISON_LINES);
  const cells = rows * columns;
  if (cells > MAX_DIFF_LCS_CELLS) return null;
  const matrix: number[][] = Array.from({ length: rows + 1 }, () =>
    Array<number>(columns + 1).fill(0),
  );
  for (let oldIndex = rows - 1; oldIndex >= 0; oldIndex -= 1) {
    const row = matrix[oldIndex];
    const nextRow = matrix[oldIndex + 1];
    if (row === undefined || nextRow === undefined) continue;
    for (let newIndex = columns - 1; newIndex >= 0; newIndex -= 1) {
      row[newIndex] =
        oldLines[oldIndex] === newLines[newIndex]
          ? (nextRow[newIndex + 1] ?? 0) + 1
          : Math.max(nextRow[newIndex] ?? 0, row[newIndex + 1] ?? 0);
    }
  }
  return matrix;
}

function sourceLines(source: DiffSource): readonly string[] {
  if (typeof source === "string")
    return splitSourceLines(boundedText(source, MAX_DIFF_SOURCE_LENGTH));
  const limit = Math.min(source.length, MAX_DIFF_COMPARISON_LINES + 1);
  const rows: string[] = [];
  for (let index = 0; index < limit; index += 1) {
    const value = source[index];
    if (value !== undefined) rows.push(boundedLine(value));
  }
  return rows;
}

function splitSourceLines(source: string): readonly string[] {
  const lines = source.split("\n", MAX_DIFF_LINES + 1);
  if (source.endsWith("\n")) lines.pop();
  return lines.map((line) => boundedLine(line));
}

function materializeRows(
  rows: readonly NormalizedDiffLine[],
  limit: number,
): readonly NormalizedDiffLine[] {
  if (rows.length <= limit) return rows;
  if (limit === 1) return Object.freeze([truncationRow(0, rows.length - 1)]);
  return Object.freeze([
    ...rows.slice(0, limit - 1),
    truncationRow(limit - 1, rows.length - limit + 1),
  ]);
}

function diffRow(
  row: NormalizedDiffLine,
  mode: DiffWidthMode,
  showLineNumbers: boolean,
  noColor: boolean,
): UIElement {
  const children =
    row.spans === undefined
      ? Text({
          text: formatRow(row, mode, showLineNumbers),
          tone: noColor ? "default" : rowTone(row.kind),
        })
      : [
          Text({
            text: formatRowPrefix(row, mode, showLineNumbers),
            tone: noColor ? "default" : rowTone(row.kind),
          }),
          ...row.spans.map((span) =>
            Text(
              noColor
                ? { text: span.text }
                : { text: span.text, className: spanClassName(span.kind) },
            ),
          ),
        ];
  const label = `${row.kind} line`;
  return NativeView(
    cleanProps({
      id: row.id,
      children,
      label,
      style: mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
      semantics: {
        role: "listitem",
        name: label,
        value: boundedText(row.content, MAX_DIFF_SEMANTIC_PREVIEW_LENGTH),
      },
    }),
  );
}

function formatRow(row: NormalizedDiffLine, mode: DiffWidthMode, showLineNumbers: boolean): string {
  return `${formatRowPrefix(row, mode, showLineNumbers)}${row.content}`;
}

function formatRowPrefix(
  row: NormalizedDiffLine,
  mode: DiffWidthMode,
  showLineNumbers: boolean,
): string {
  const marker = rowMarker(row.kind);
  if (!showLineNumbers || mode === "minimal") return marker;
  if (mode === "compact") {
    const line = row.kind === "removed" ? row.oldLine : (row.newLine ?? row.oldLine);
    return `${formatLineNumber(line, 3)} ${marker}`;
  }
  if (mode === "standard") {
    return `${formatLineNumber(row.oldLine, 4)} ${formatLineNumber(row.newLine, 4)} ${marker}`;
  }
  return `${formatLineNumber(row.oldLine, 5)} ${formatLineNumber(row.newLine, 5)} ${marker} `;
}

function formatLineNumber(value: number | undefined, width: number): string {
  return value === undefined ? " ".repeat(width) : String(value).padStart(width, " ");
}

function rowMarker(kind: DiffLineKind): string {
  return DIFF_ROW_MARKERS[kind];
}

const DIFF_ROW_MARKERS: Readonly<Record<DiffLineKind, string>> = Object.freeze({
  added: "+",
  removed: "-",
  hunk: "@",
  meta: "!",
  context: " ",
});

function rowTone(kind: DiffLineKind): TextProps["tone"] {
  return DIFF_ROW_TONES[kind];
}

const DIFF_ROW_TONES: Readonly<Record<DiffLineKind, TextProps["tone"]>> = Object.freeze({
  added: "success",
  removed: "danger",
  hunk: "accent",
  meta: "muted",
  context: "default",
});

function widthMode(columns: number): DiffWidthMode {
  return columns < 32 ? "minimal" : columns < 64 ? "compact" : columns < 96 ? "standard" : "wide";
}

function countRows(rows: readonly NormalizedDiffLine[]): DiffCounts {
  let added = 0;
  let removed = 0;
  let context = 0;
  for (const row of rows) {
    if (row.kind === "added") added += 1;
    else if (row.kind === "removed") removed += 1;
    else if (row.kind === "context") context += 1;
  }
  return { added, removed, context };
}

function diffSummary(counts: DiffCounts, total: number): string {
  return `${String(counts.added)} additions, ${String(counts.removed)} deletions, ${String(total)} lines`;
}

const DIFF_SPAN_CLASS_NAMES: Readonly<Record<DiffSpanKind, StyleClassName>> = Object.freeze({
  equal: "fg-text",
  added: "bg-success fg-text",
  removed: "bg-danger fg-text",
});

function spanClassName(kind: DiffSpanKind): StyleClassName {
  return DIFF_SPAN_CLASS_NAMES[kind];
}

function withIntralineSpans(
  rows: readonly NormalizedDiffLine[],
  enabled: boolean,
): readonly NormalizedDiffLine[] {
  const result = [...rows];
  let spanBudget = MAX_DIFF_INTRA_LINE_OPERATIONS;
  for (let index = 0; index < result.length; index += 1) {
    const row = result[index];
    if (row?.spans === undefined) continue;
    if (row.spans.length > spanBudget) {
      result[index] = { ...row, spans: undefined };
      continue;
    }
    spanBudget -= row.spans.length;
  }
  if (!enabled || rows.length < 2 || spanBudget <= 0) return Object.freeze(result);
  const budget: IntralineBudget = {
    workRemaining: MAX_DIFF_INTRA_LINE_WORK,
    operationsRemaining: MAX_DIFF_INTRA_LINE_OPERATIONS,
  };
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
    const pair = intralinePair(removed.content, added.content, budget);
    if (pair === null) continue;
    const pairSpanCount = pair.value.removed.length + pair.value.added.length;
    if (pairSpanCount > spanBudget) break;
    spanBudget -= pairSpanCount;
    result[index] = { ...removed, spans: pair.value.removed };
    result[index + 1] = { ...added, spans: pair.value.added };
  }
  return Object.freeze(result);
}

interface IntralinePair {
  readonly removed: readonly DiffSpan[];
  readonly added: readonly DiffSpan[];
}

interface IntralinePairResult {
  readonly value: IntralinePair;
}

interface IntralineBudget {
  workRemaining: number;
  operationsRemaining: number;
}

interface IntralineOperation {
  readonly kind: DiffSpanKind;
  readonly text: string;
}

function intralinePair(
  before: string,
  after: string,
  budget: IntralineBudget,
): IntralinePairResult | null {
  if (before.length + after.length > budget.operationsRemaining) budget.operationsRemaining = 0;
  if (budget.operationsRemaining === 0) return null;
  const estimatedWork = intralineWorkEstimate(before.length, after.length);
  if (estimatedWork > budget.workRemaining) budget.workRemaining = 0;
  if (budget.workRemaining === 0) return null;
  budget.workRemaining -= estimatedWork;
  const oldClusters = graphemeParts(before);
  const newClusters = graphemeParts(after);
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

function graphemeParts(value: string): readonly string[] | null {
  const result = segmentUnicode({ text: value });
  if (!result.ok) return null;
  const clusters = result.value.clusters;
  if (clusters.some((cluster) => cluster.kind === "hard-break" || cluster.text.length === 0)) {
    return null;
  }
  const parts = clusters.map((cluster) => cluster.text);
  return parts.join("") === value ? parts : null;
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

function normalizeSpans(spans: readonly DiffSpan[]): readonly DiffSpan[] {
  if (!Array.isArray(spans)) throw new RangeError("diff spans must be an array");
  if (spans.length > MAX_DIFF_SPANS_PER_LINE) {
    throw new RangeError(`diff accepts at most ${String(MAX_DIFF_SPANS_PER_LINE)} spans per line`);
  }
  const normalized: DiffSpan[] = [];
  for (let index = 0; index < spans.length; index += 1) {
    const candidate: unknown = spans[index];
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new RangeError(`diff span ${String(index)} must be an object`);
    }
    const value = candidate as { readonly kind?: unknown; readonly text?: unknown };
    const kind = spanKind(value.kind);
    if (typeof value.text !== "string")
      throw new RangeError(`diff span ${String(index)} must contain text`);
    const text = boundedLine(value.text);
    if (text.length === 0) continue;
    appendSpan(normalized, { kind, text });
  }
  return Object.freeze(normalized);
}

function requireSpansContent(spans: readonly DiffSpan[], content: string): readonly DiffSpan[] {
  if (spansText(spans) !== content)
    throw new RangeError("diff spans must cover the line content exactly");
  return spans;
}

function appendSpan(spans: DiffSpan[], span: DiffSpan): void {
  const previous = spans[spans.length - 1];
  if (previous?.kind === span.kind) {
    spans[spans.length - 1] = { kind: span.kind, text: previous.text + span.text };
    return;
  }
  spans.push(span);
}

function spansText(spans: readonly DiffSpan[]): string {
  return spans.map((span) => span.text).join("");
}

function spanKind(value: unknown): DiffSpanKind {
  switch (value) {
    case "added":
    case "removed":
    case "equal":
      return value;
    default:
      throw new RangeError("diff span kind must be added, removed, or equal");
  }
}

function parseHunkHeader(
  line: string,
): { readonly oldStart: number; readonly newStart: number } | null {
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
  if (match === null) return null;
  const oldStart = safeLineNumber(Number(match[1]));
  const newStart = safeLineNumber(Number(match[2]));
  return oldStart === undefined || newStart === undefined ? null : { oldStart, newStart };
}

function safeLineNumber(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function boundedMaterialized(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) return DEFAULT_DIFF_MAX_LINES;
  return Math.max(1, Math.min(MAX_DIFF_MATERIALIZED, value));
}

function boundedLine(value: string): string {
  let sanitized = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    const replacement = codePoint <= 0x1f || codePoint === 0x7f ? " " : character;
    if (sanitized.length + replacement.length > MAX_DIFF_LINE_LENGTH) break;
    sanitized += replacement;
    if (sanitized.length === MAX_DIFF_LINE_LENGTH) break;
  }
  return sanitized;
}

function boundedText(value: string, maximum: number, fallback?: string): string {
  const source = fallback !== undefined && value.trim().length === 0 ? fallback : value;
  if (source.length <= maximum) return source;
  const result = source.slice(0, maximum);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function truncationRow(id: UIKey, remaining = 0): NormalizedDiffLine {
  const suffix = remaining > 0 ? ` (${String(remaining)} more)` : "";
  return { id, kind: "meta", content: `... diff truncated${suffix}` };
}

function normalizeKind(value: DiffLineKind | undefined): DiffLineKind {
  return value !== undefined && DIFF_LINE_KINDS.has(value) ? value : "context";
}

const DIFF_LINE_KINDS: ReadonlySet<DiffLineKind> = new Set<DiffLineKind>([
  "added",
  "removed",
  "context",
  "hunk",
  "meta",
]);
