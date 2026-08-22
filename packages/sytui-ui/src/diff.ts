import { View as NativeView, type UICommonProps, type UIElement, type UIKey } from "@sytui/jsx";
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

export type DiffLineKind = "added" | "removed" | "context" | "hunk" | "meta";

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
  readonly emptyLabel?: string;
}

interface NormalizedDiffLine {
  readonly id: UIKey;
  readonly kind: DiffLineKind;
  readonly content: string;
  readonly oldLine?: number;
  readonly newLine?: number;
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
export const Diff = (props: DiffProps): UIElement => {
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
  const logicalRows = normalizeRows(input);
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

function normalizeRows(input: DiffInput): readonly NormalizedDiffLine[] {
  if (input.rows !== undefined) return normalizeStructuredRows(input.rows);
  if (input.source !== undefined) return normalizePatch(input.source);
  if (input.before !== undefined || input.after !== undefined) {
    return compareSources(input.before ?? "", input.after ?? "");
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
  const content = boundedLine(source.content ?? source.text ?? "");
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
  };
}

function normalizePatch(source: string): readonly NormalizedDiffLine[] {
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
  return Object.freeze(normalized);
}

function compareSources(before: DiffSource, after: DiffSource): readonly NormalizedDiffLine[] {
  const oldLines = sourceLines(before);
  const newLines = sourceLines(after);
  const matrix = lcsMatrix(oldLines, newLines);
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
    const removeScore = canRemove ? (matrix[oldIndex + 1]?.[newIndex] ?? 0) : -1;
    const addScore = canAdd ? (matrix[oldIndex]?.[newIndex + 1] ?? 0) : -1;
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
  if (oldLines.length > MAX_DIFF_COMPARISON_LINES || newLines.length > MAX_DIFF_COMPARISON_LINES) {
    result.push(truncationRow(result.length));
  }
  return Object.freeze(result);
}

const MAX_DIFF_COMPARISON_LINES = 512;

function lcsMatrix(
  oldLines: readonly string[],
  newLines: readonly string[],
): readonly (readonly number[])[] {
  const rows = Math.min(oldLines.length, MAX_DIFF_COMPARISON_LINES);
  const columns = Math.min(newLines.length, MAX_DIFF_COMPARISON_LINES);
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
  const text = formatRow(row, mode, showLineNumbers);
  const textProps: TextProps = {
    text,
    tone: noColor ? "default" : rowTone(row.kind),
  };
  const label = `${row.kind} line`;
  return NativeView(
    cleanProps({
      id: row.id,
      children: Text(textProps),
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
  const marker = rowMarker(row.kind);
  if (!showLineNumbers || mode === "minimal") return `${marker}${row.content}`;
  if (mode === "compact") {
    const line = row.kind === "removed" ? row.oldLine : (row.newLine ?? row.oldLine);
    return `${formatLineNumber(line, 3)} ${marker}${row.content}`;
  }
  if (mode === "standard") {
    return `${formatLineNumber(row.oldLine, 4)} ${formatLineNumber(row.newLine, 4)} ${marker}${row.content}`;
  }
  return `${formatLineNumber(row.oldLine, 5)} ${formatLineNumber(row.newLine, 5)} ${marker} ${row.content}`;
}

function formatLineNumber(value: number | undefined, width: number): string {
  return value === undefined ? " ".repeat(width) : String(value).padStart(width, " ");
}

function rowMarker(kind: DiffLineKind): string {
  switch (kind) {
    case "added":
      return "+";
    case "removed":
      return "-";
    case "hunk":
      return "@";
    case "meta":
      return "!";
    case "context":
      return " ";
  }
}

function rowTone(kind: DiffLineKind): TextProps["tone"] {
  switch (kind) {
    case "added":
      return "success";
    case "removed":
      return "danger";
    case "hunk":
      return "accent";
    case "meta":
      return "muted";
    case "context":
      return "default";
  }
}

function widthMode(columns: number): DiffWidthMode {
  if (columns < 32) return "minimal";
  if (columns < 64) return "compact";
  if (columns < 96) return "standard";
  return "wide";
}

function countRows(rows: readonly NormalizedDiffLine[]): DiffCounts {
  return rows.reduce(
    (counts, row) => {
      if (row.kind === "added") return { ...counts, added: counts.added + 1 };
      if (row.kind === "removed") return { ...counts, removed: counts.removed + 1 };
      if (row.kind === "context") return { ...counts, context: counts.context + 1 };
      return counts;
    },
    { added: 0, removed: 0, context: 0 },
  );
}

function diffSummary(counts: DiffCounts, total: number): string {
  return `${String(counts.added)} additions, ${String(counts.removed)} deletions, ${String(total)} lines`;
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
    sanitized += codePoint <= 0x1f || codePoint === 0x7f ? " " : character;
  }
  return boundedText(sanitized, MAX_DIFF_LINE_LENGTH);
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
  switch (value) {
    case "added":
    case "removed":
    case "context":
    case "hunk":
    case "meta":
      return value;
    case undefined:
      return "context";
    default:
      return "context";
  }
}
