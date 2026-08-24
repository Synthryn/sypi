import type { CatalogueComponent } from "./component-types.ts";
import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import { disableBindings, fraction, mergeInteraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps, scopedView } from "./component-utils.ts";
import { Text, type TextProps } from "./controls.ts";
import { EmptyState, FailureState, LoadingState } from "./states.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const DEFAULT_LOG_VIEWER_MATERIALIZED = 128;
export const MAX_LOG_VIEWER_ENTRIES = 8_192;
export const MAX_LOG_VIEWER_MATERIALIZED = 2_048;
export const MAX_LOG_VIEWER_LINE_LENGTH = 16_384;
export const MAX_LOG_VIEWER_LABEL_LENGTH = 4_096;
export const MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH = 4_096;
export const MAX_LOG_VIEWER_SEARCH_LENGTH = 512;
export const LOG_VIEWER_TRUNCATION_MARKER = "log: older entries omitted";
export const LOG_VIEWER_CONTENT_TRUNCATION_MARKER = "log: entry content truncated";
export const LOG_VIEWER_SEARCH_TRUNCATION_MARKER = "log: search query truncated";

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
  /** Bounded substring filter applied before the materialized window. */
  readonly search?: string;
  /** Alias for callers that name the filter query explicitly. */
  readonly query?: string;
  /** Defaults to case-insensitive matching for terminal-friendly search. */
  readonly caseSensitive?: boolean;
  /** Terminal width used to select the metadata-rich or compact row shape. */
  readonly columns?: number;
  readonly status?: LogViewerStatus;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
  /** Adds keyboard and wheel routes for a caller-controlled scroll offset. */
  readonly navigation?: boolean;
}

/** A bounded semantic log that keeps metadata readable at wide widths. */
export const LogViewer: CatalogueComponent<LogViewerProps> = (props: LogViewerProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => LogViewer(resolvedProps));
  }
  const {
    children,
    entries,
    lines,
    label: sourceLabel = "log",
    maxMaterialized = DEFAULT_LOG_VIEWER_MATERIALIZED,
    offset = 0,
    followTail = true,
    search,
    query,
    caseSensitive = false,
    columns,
    status: requestedStatus,
    emptyLabel = "no log entries",
    loadingLabel = "loading log...",
    errorLabel = "log unavailable",
    navigation = true,
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_LOG_VIEWER_LABEL_LENGTH, "log");
  const limit = boundedCount(maxMaterialized);
  const bounded = boundedRecords(entries, lines);
  const searchSpec = normalizeSearch(search ?? query, caseSensitive);
  const flattened = flattenRecords(bounded.records, searchSpec);
  const physicalLines = flattened.lines;
  const overflowed = bounded.omitted > 0 || flattened.omitted;
  const window = materialize(
    physicalLines,
    overflowed ? Math.max(0, limit - 1) : limit,
    offset,
    followTail,
  );
  const status = resolveStatus(requestedStatus, physicalLines.length);
  const empty = boundedText(
    emptyLabel,
    MAX_LOG_VIEWER_LINE_LENGTH,
    searchSpec.value.length === 0 ? "no log entries" : "no matching log entries",
  );
  const loading = boundedText(loadingLabel, MAX_LOG_VIEWER_LINE_LENGTH, "loading log...");
  const failure = boundedText(errorLabel, MAX_LOG_VIEWER_LINE_LENGTH, "log unavailable");
  const stateChild = logState(status, physicalLines.length, empty, loading, failure);
  const mode = responsiveMode(boundedColumns(columns));
  const rowChildren = window.map((line, index) => logRow(line, mode, rest.id, index));
  const receipt = overflowed ? truncationReceipt(bounded.omitted) : undefined;
  const unavailable = isLogUnavailable(
    physicalLines.length,
    status,
    rest.style?.interaction?.disabled === true,
  );
  const routedBindings = unavailable ? disableBindings(bindings) : bindings;
  const content =
    stateChild === undefined
      ? receipt === undefined
        ? rowChildren
        : [receipt, ...rowChildren]
      : [stateChild];
  const logicalCount = bounded.logicalCount;
  const semanticCount =
    searchSpec.value.length === 0 ? String(logicalCount) : String(flattened.matchedCount);
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? content : [...content, children],
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          width: fraction(1),
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        { disabled: unavailable, focusable: navigation && !unavailable },
      ),
      bindings: logBindings(navigation, label, unavailable, routedBindings),
      semantics: logSemantics(
        rest.semantics,
        label,
        logicalCount,
        semanticCount,
        status,
        followTail,
        overflowed,
        searchSpec,
        unavailable,
      ),
    }),
  );
};

interface PhysicalLogLine {
  readonly id: UIKey;
  readonly text: string;
  readonly timestamp?: string;
  readonly level?: LogViewerLevel;
}

interface BoundedRecords {
  readonly logicalCount: number;
  readonly omitted: number;
  readonly records: readonly LogViewerEntry[];
}

interface FlattenedRecords {
  readonly lines: readonly PhysicalLogLine[];
  readonly omitted: boolean;
  readonly matchedCount: number;
}

interface LogSearchSpec {
  readonly value: string;
  readonly folded: string;
  readonly caseSensitive: boolean;
  readonly truncated: boolean;
}

function logRow(
  line: PhysicalLogLine,
  mode: "wide" | "narrow",
  ownerId: UICommonProps["id"],
  index: number,
): UIElement {
  const text = mode === "wide" ? formatWideLine(line) : line.text;
  const label = boundedText(line.text, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, "log entry");
  const textProps: TextProps = {
    text,
    tone: levelTone(line.level),
  };
  return scopedView(
    {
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
    },
    ownerId,
    "log-entry",
    line.id,
    index,
  );
}

function truncationReceipt(omitted: number): UIElement {
  const text =
    omitted > 0
      ? `${LOG_VIEWER_TRUNCATION_MARKER} (${String(omitted)})`
      : LOG_VIEWER_TRUNCATION_MARKER;
  return Text({
    text,
    tone: "muted",
    semantics: {
      role: "status",
      name: "log truncation",
      value: text,
      live: "polite",
    },
  });
}

function logState(
  status: LogViewerStatus,
  lineCount: number,
  empty: string,
  loading: string,
  failure: string,
): UIElement | undefined {
  if (status === "loading") return LoadingState({ message: loading });
  if (status === "error") return FailureState({ message: failure });
  return lineCount === 0 ? EmptyState({ message: empty }) : undefined;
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
): BoundedRecords {
  if (entries !== undefined) {
    const start = Math.max(0, entries.length - MAX_LOG_VIEWER_ENTRIES);
    return {
      logicalCount: entries.length,
      omitted: entries.length - (entries.length - start),
      records: entries.slice(start),
    };
  }
  const source = lines ?? [];
  const start = Math.max(0, source.length - MAX_LOG_VIEWER_ENTRIES);
  return {
    logicalCount: source.length,
    omitted: source.length - (source.length - start),
    records: source.slice(start).map((line, index) => ({ id: start + index, text: line })),
  };
}

function flattenRecords(
  records: readonly LogViewerEntry[],
  search: LogSearchSpec,
): FlattenedRecords {
  const flattened: PhysicalLogLine[] = [];
  let omitted = false;
  let matchedCount = 0;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) continue;
    const text = recordText(record);
    const lineWindow = splitLines(text);
    const lines = lineWindow.lines;
    omitted ||= lineWindow.truncated;
    const recordId = boundedText(String(record.id ?? index), 96, String(index));
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      if (line === undefined) continue;
      if (!matchesSearch(line, search)) continue;
      matchedCount += 1;
      flattened.push({
        id: `${recordId}:${String(lineIndex)}`,
        text: line,
        ...(record.timestamp === undefined
          ? {}
          : { timestamp: boundedText(record.timestamp, 128, "") }),
        ...(record.level === undefined ? {} : { level: record.level }),
      });
      if (flattened.length >= MAX_LOG_VIEWER_ENTRIES) {
        omitted ||= index < records.length - 1 || lineIndex < lines.length - 1;
        return { lines: flattened, omitted, matchedCount };
      }
    }
  }
  return { lines: flattened, omitted, matchedCount };
}

function normalizeSearch(value: string | undefined, caseSensitive: boolean): LogSearchSpec {
  const bounded = boundedText(value, MAX_LOG_VIEWER_SEARCH_LENGTH, "");
  return {
    value: bounded,
    folded: caseSensitive ? bounded : bounded.toLowerCase(),
    caseSensitive,
    truncated: value !== undefined && bounded.length < value.length,
  };
}

function matchesSearch(value: string, search: LogSearchSpec): boolean {
  if (search.value.length === 0) return true;
  return (search.caseSensitive ? value : value.toLowerCase()).includes(search.folded);
}

function recordText(record: LogViewerEntry): string {
  const source = record.message ?? record.text ?? record.content ?? "";
  const value = boundedText(source, MAX_LOG_VIEWER_LINE_LENGTH, "");
  return value.length === source.length
    ? value
    : `${value}\n${LOG_VIEWER_CONTENT_TRUNCATION_MARKER}`;
}

interface LogLineWindow {
  readonly lines: readonly string[];
  readonly truncated: boolean;
}

function splitLines(value: string): LogLineWindow {
  const lines: string[] = [];
  let start = 0;
  while (lines.length < MAX_LOG_VIEWER_ENTRIES) {
    const newline = value.indexOf("\n", start);
    if (newline < 0) {
      lines.push(value.slice(start));
      return {
        lines: Object.freeze(
          lines.map((line) =>
            boundedText(line.replace(/\r$/u, ""), MAX_LOG_VIEWER_LINE_LENGTH, ""),
          ),
        ),
        truncated: false,
      };
    }
    lines.push(value.slice(start, newline));
    start = newline + 1;
  }
  return {
    lines: Object.freeze(
      lines.map((line) => boundedText(line.replace(/\r$/u, ""), MAX_LOG_VIEWER_LINE_LENGTH, "")),
    ),
    truncated: true,
  };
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
  semanticCount: string,
  status: LogViewerStatus,
  followTail: boolean,
  overflowed: boolean,
  search: LogSearchSpec,
  disabled: boolean,
): UISemantics {
  const value =
    search.value.length === 0
      ? `${semanticCount} ${count === 1 ? "entry" : "entries"}`
      : `${semanticCount} matching ${semanticCount === "1" ? "entry" : "entries"} of ${String(count)}`;
  const searchDescription =
    search.value.length === 0
      ? undefined
      : `${search.truncated ? `${LOG_VIEWER_SEARCH_TRUNCATION_MARKER}; ` : ""}searching for ${search.value}`;
  return {
    ...source,
    role: "log",
    name: boundedText(source?.name, MAX_LOG_VIEWER_LABEL_LENGTH, label),
    value: boundedText(source?.value, MAX_LOG_VIEWER_SEMANTIC_PREVIEW_LENGTH, value),
    ...(disabled ? { state: { ...source?.state, disabled: true } } : {}),
    live: source?.live ?? (status === "error" ? "assertive" : "polite"),
    description:
      source?.description ??
      [
        ...(searchDescription === undefined ? [] : [searchDescription]),
        followTail ? "following tail" : "scroll position retained",
        ...(overflowed ? ["older entries omitted"] : []),
      ].join("; "),
  };
}

function logNavigationBindings(
  label: string,
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  return Object.freeze([
    createActionBinding({
      commandId: "log.previous",
      title: `previous ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.next",
      title: `next ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.page-previous",
      title: `page up ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["PageUp"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.page-next",
      title: `page down ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["PageDown"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.first",
      title: `first ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["Home"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.last",
      title: `last ${label}`,
      disabled,
      keyboardRoutes: [{ keys: ["End"] }],
      pointerRoutes: [],
    }),
    createActionBinding({
      commandId: "log.scroll",
      title: `scroll ${label}`,
      disabled,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
  ]);
}

function logBindings(
  navigation: boolean,
  label: string,
  disabled: boolean,
  source: UICommonProps["bindings"],
): UICommonProps["bindings"] {
  const navigationBindings = navigation ? logNavigationBindings(label, disabled) : [];
  if (source === undefined && navigationBindings.length === 0) return undefined;
  return [...(source ?? []), ...navigationBindings];
}

function isLogUnavailable(
  lineCount: number,
  status: LogViewerStatus,
  styleDisabled: boolean,
): boolean {
  return lineCount === 0 || status !== "ready" || styleDisabled;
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
