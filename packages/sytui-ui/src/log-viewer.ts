import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text, type TextProps } from "./controls.ts";
import { EmptyState, FailureState, LoadingState } from "./states.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";

export const DEFAULT_LOG_VIEWER_MATERIALIZED = 128;
export const MAX_LOG_VIEWER_ENTRIES = 8_192;
export const MAX_LOG_VIEWER_MATERIALIZED = 2_048;
export const MAX_LOG_VIEWER_LINE_LENGTH = 16_384;
export const MAX_LOG_VIEWER_LABEL_LENGTH = 4_096;
export const MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH = 4_096;

export type LogViewerLevel = "debug" | "info" | "warn" | "error";

/** A single log record; message, text, and content are accepted aliases. */
export interface LogViewerEntry {
  readonly id?: UIKey;
  readonly message?: string;
  readonly text?: string;
  readonly content?: string;
  readonly timestamp?: string;
  readonly level?: LogViewerLevel;
}

export type LogViewerStatus = "error" | "loading" | "ready";

export interface LogViewerProps extends UICommonProps {
  readonly entries?: readonly LogViewerEntry[];
  /** Convenience input for callers that already have plain lines. */
  readonly lines?: readonly string[];
  readonly label?: string;
  /** Maximum physical rows projected into the UI tree. */
  readonly maxMaterialized?: number;
  readonly offset?: number;
  readonly followTail?: boolean;
  /** Terminal width used to select the metadata-rich or compact row shape. */
  readonly columns?: number;
  readonly status?: LogViewerStatus;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
}

/** A bounded semantic log that keeps metadata readable at wide widths. */
export const LogViewer = (props: LogViewerProps): UIElement => {
  const {
    children,
    entries,
    lines,
    label: sourceLabel = "log",
    maxMaterialized = DEFAULT_LOG_VIEWER_MATERIALIZED,
    offset = 0,
    followTail = true,
    columns,
    status: requestedStatus,
    emptyLabel = "no log entries",
    loadingLabel = "loading log...",
    errorLabel = "log unavailable",
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_LOG_VIEWER_LABEL_LENGTH, "log");
  const limit = boundedCount(maxMaterialized);
  const records = boundedRecords(entries, lines);
  const physicalLines = flattenRecords(records);
  const window = materialize(physicalLines, limit, offset, followTail);
  const status = resolveStatus(requestedStatus, physicalLines.length);
  const empty = boundedText(emptyLabel, MAX_LOG_VIEWER_LINE_LENGTH, "no log entries");
  const loading = boundedText(loadingLabel, MAX_LOG_VIEWER_LINE_LENGTH, "loading log...");
  const failure = boundedText(errorLabel, MAX_LOG_VIEWER_LINE_LENGTH, "log unavailable");
  const stateChild =
    status === "loading"
      ? LoadingState({ message: loading })
      : status === "error"
        ? FailureState({ message: failure })
        : status === "ready" && physicalLines.length === 0
          ? EmptyState({ message: empty })
          : undefined;
  const mode = responsiveMode(boundedColumns(columns));
  const rowChildren = window.map((line) => logRow(line, mode));
  const content = stateChild === undefined ? rowChildren : [stateChild];
  const logicalCount = records.length;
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
      semantics: logSemantics(rest.semantics, label, logicalCount, status, followTail),
    }),
  );
};

interface PhysicalLogLine {
  readonly id: UIKey;
  readonly text: string;
  readonly timestamp?: string;
  readonly level?: LogViewerLevel;
}

function logRow(line: PhysicalLogLine, mode: "wide" | "narrow"): UIElement {
  const text = mode === "wide" ? formatWideLine(line) : line.text;
  const label = boundedText(line.text, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, "log entry");
  const textProps: TextProps = {
    text,
    tone: levelTone(line.level),
  };
  return NativeView(
    cleanProps({
      id: line.id,
      children: Text(textProps),
      label,
      style: mergeLayout(undefined, {
        direction: "row",
        width: fraction(1),
        overflow: "clip",
      }),
      semantics: {
        role: "listitem",
        name: label,
        value: boundedText(line.text, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, "log entry"),
      },
    }),
  );
}

function formatWideLine(line: PhysicalLogLine): string {
  const timestamp = line.timestamp === undefined ? "" : `[${line.timestamp}] `;
  const level = line.level === undefined ? "" : `${line.level.toUpperCase()} `;
  return `${timestamp}${level}${line.text}`;
}

function levelTone(level: LogViewerLevel | undefined): TextProps["tone"] {
  switch (level) {
    case "debug":
      return "muted";
    case "warn":
      return "accent";
    case "error":
      return "danger";
    case "info":
    case undefined:
      return "default";
  }
}

function boundedRecords(
  entries: readonly LogViewerEntry[] | undefined,
  lines: readonly string[] | undefined,
): readonly LogViewerEntry[] {
  if (entries !== undefined) {
    const start = Math.max(0, entries.length - MAX_LOG_VIEWER_ENTRIES);
    return entries.slice(start);
  }
  const source = lines ?? [];
  const start = Math.max(0, source.length - MAX_LOG_VIEWER_ENTRIES);
  return source.slice(start).map((line, index) => ({ id: start + index, text: line }));
}

function flattenRecords(records: readonly LogViewerEntry[]): readonly PhysicalLogLine[] {
  const flattened: PhysicalLogLine[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) continue;
    const text = recordText(record);
    const lines = splitLines(text);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      if (line === undefined) continue;
      flattened.push({
        id: `${String(record.id ?? index)}:${String(lineIndex)}`,
        text: line,
        ...(record.timestamp === undefined
          ? {}
          : { timestamp: boundedText(record.timestamp, 128, "") }),
        ...(record.level === undefined ? {} : { level: record.level }),
      });
      if (flattened.length >= MAX_LOG_VIEWER_ENTRIES) return flattened;
    }
  }
  return flattened;
}

function recordText(record: LogViewerEntry): string {
  const value = record.message ?? record.text ?? record.content ?? "";
  return boundedText(value, MAX_LOG_VIEWER_LINE_LENGTH, "");
}

function splitLines(value: string): readonly string[] {
  const lines = value.split("\n", MAX_LOG_VIEWER_ENTRIES + 1);
  const visible = lines.slice(0, MAX_LOG_VIEWER_ENTRIES);
  return visible.map((line) =>
    boundedText(line.replace(/\r$/u, ""), MAX_LOG_VIEWER_LINE_LENGTH, ""),
  );
}

function materialize(
  lines: readonly PhysicalLogLine[],
  limit: number,
  offset: number,
  followTail: boolean,
): readonly PhysicalLogLine[] {
  const start = followTail
    ? Math.max(0, lines.length - limit)
    : Math.min(Math.max(0, Math.trunc(offset)), Math.max(0, lines.length - limit));
  return lines.slice(start, start + limit);
}

function resolveStatus(status: LogViewerStatus | undefined, count: number): LogViewerStatus {
  if (status !== undefined) return status;
  return count === 0 ? "ready" : "ready";
}

function logSemantics(
  source: UISemantics | undefined,
  label: string,
  count: number,
  status: LogViewerStatus,
  followTail: boolean,
): UISemantics {
  const value = `${String(count)} ${count === 1 ? "entry" : "entries"}`;
  return {
    ...source,
    role: "log",
    name: boundedText(source?.name, MAX_LOG_VIEWER_LABEL_LENGTH, label),
    value: boundedText(source?.value, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, value),
    live: source?.live ?? (status === "error" ? "assertive" : "polite"),
    description:
      source?.description ?? (followTail ? "following tail" : "scroll position retained"),
  };
}

function boundedCount(value: number): number {
  if (!Number.isSafeInteger(value)) return DEFAULT_LOG_VIEWER_MATERIALIZED;
  return Math.max(1, Math.min(MAX_LOG_VIEWER_MATERIALIZED, value));
}

function boundedText(value: string | undefined, maximum: number, fallback: string): string {
  const source = value ?? fallback;
  if (source.length <= maximum) return source;
  const bounded = source.slice(0, maximum);
  return isLeadingSurrogate(bounded.charCodeAt(bounded.length - 1))
    ? bounded.slice(0, -1)
    : bounded;
}

function isLeadingSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
