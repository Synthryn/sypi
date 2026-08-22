import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import {
  MAX_TRANSCRIPT_ENTRIES,
  MAX_TRANSCRIPT_ENTRY_CONTENT_LENGTH,
  MAX_TRANSCRIPT_MATERIALIZED,
  type TranscriptController,
  type TranscriptEntry,
  type TranscriptEntryKind,
  type TranscriptKey,
  type TranscriptRole,
} from "@sytui/controllers";
import { fraction, mergeLayout } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { FailureState, LoadingState, EmptyState } from "./states.ts";
import { CodeBlock, Markdown } from "./markdown.ts";

export const DEFAULT_TRANSCRIPT_MATERIALIZED = 128;
export const MAX_TRANSCRIPT_LABEL_LENGTH = 4_096;
export const MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH = 4_096;
const MAX_TRANSCRIPT_SURFACE_BYTES = 16 * 1024 * 1024;

export type TranscriptStatus = "error" | "loading" | "ready";

export interface TranscriptProps extends UICommonProps {
  readonly entries?: readonly TranscriptEntry[];
  readonly controller?: TranscriptController;
  readonly label?: string;
  /** Maximum rows projected into the UI tree for one render. */
  readonly maxMaterialized?: number;
  /** Logical row offset used while follow-tail is disabled. */
  readonly offset?: number;
  readonly followTail?: boolean;
  readonly status?: TranscriptStatus;
  readonly message?: string;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
}

/**
 * A semantic log surface that materializes only a bounded window of keyed
 * entries. Applications own scrolling state through TranscriptController.
 */
export const Transcript = (props: TranscriptProps): UIElement => {
  const {
    children,
    entries: suppliedEntries,
    controller,
    label = "transcript",
    maxMaterialized = DEFAULT_TRANSCRIPT_MATERIALIZED,
    offset = 0,
    followTail: requestedFollowTail,
    status: requestedStatus,
    message,
    emptyLabel = "no messages",
    loadingLabel = "loading messages...",
    errorLabel = "messages unavailable",
    ...rest
  } = props;
  const limit = boundedMaterialized(maxMaterialized);
  const snapshot = controller?.snapshot;
  const sourceEntries = snapshot?.entries ?? suppliedEntries ?? [];
  const bounded = boundedEntries(sourceEntries, snapshot?.bytes);
  const entries = bounded.entries;
  const overflowed = hasOverflow(bounded.overflowed, snapshot?.trimmed);
  const followTail = requestedFollowTail ?? snapshot?.followTail ?? true;
  const window = materialize(entries, limit, offset, followTail);
  const status = resolveStatus(requestedStatus, entries.length);
  const stateChild =
    status === "loading"
      ? LoadingState({ message: boundedMessage(message ?? loadingLabel) })
      : status === "error"
        ? FailureState({ message: boundedMessage(message ?? errorLabel) })
        : status === "ready" && entries.length === 0
          ? EmptyState({ message: boundedMessage(message ?? emptyLabel) })
          : undefined;
  const entryChildren = window.entries.map((entry) => transcriptEntry(entry));
  const content = stateChild === undefined ? entryChildren : [stateChild];
  const logicalCount = sourceEntries.length;
  const value = `${String(logicalCount)} ${logicalCount === 1 ? "entry" : "entries"}`;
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
      semantics: transcriptSemantics(rest.semantics, label, value, status, followTail, overflowed),
    }),
  );
};

function transcriptEntry(entry: TranscriptEntry): UIElement {
  const label = boundedPreview(entry.label ?? entry.role ?? "message");
  const body = entryContent(entry);
  const header =
    entry.role === undefined || entry.label !== undefined
      ? undefined
      : Text({ text: entry.role, tone: "muted" });
  return NativeView(
    cleanProps({
      id: entry.id,
      children: header === undefined ? body : [header, body],
      label,
      style: entryStyle(),
      semantics: {
        role: "listitem",
        name: label,
        value: boundedPreview(entry.content),
      },
    }),
  );
}

function entryContent(entry: TranscriptEntry): UIElement {
  if (entry.kind === "code") {
    return CodeBlock({ code: boundedMessage(entry.content), language: entry.language });
  }
  if (entry.kind === "plain") return Text({ text: boundedMessage(entry.content) });
  return Markdown({
    source: boundedMessage(entry.content),
    label: `${entry.role ?? "message"} content`,
  });
}

interface BoundedEntries {
  readonly entries: readonly TranscriptEntry[];
  readonly overflowed: boolean;
}

function boundedEntries(
  entries: readonly TranscriptEntry[],
  knownBytes: number | undefined,
): BoundedEntries {
  const start = Math.max(0, entries.length - MAX_TRANSCRIPT_ENTRIES);
  const candidates = start === 0 ? entries : entries.slice(start);
  const countOverflowed = candidates.length < entries.length;
  if (knownBytes !== undefined && knownBytes <= MAX_TRANSCRIPT_SURFACE_BYTES) {
    return { entries: candidates, overflowed: countOverflowed };
  }
  let bytes = 0;
  const retained: TranscriptEntry[] = [];
  for (let index = candidates.length - 1; index >= 0; index--) {
    const entry = candidates[index];
    if (entry === undefined) continue;
    const size = surfaceEntryByteLength(entry);
    if (retained.length > 0 && bytes + size > MAX_TRANSCRIPT_SURFACE_BYTES) break;
    retained.push(entry);
    bytes += size;
  }
  retained.reverse();
  return {
    entries: retained.length === candidates.length ? candidates : Object.freeze(retained),
    overflowed: countOverflowed || retained.length < candidates.length,
  };
}

function hasOverflow(surfaceOverflow: boolean, trimmed: number | undefined): boolean {
  if (surfaceOverflow) return true;
  return trimmed !== undefined && trimmed > 0;
}

function materialize(
  entries: readonly TranscriptEntry[],
  limit: number,
  offset: number,
  followTail: boolean,
): { readonly entries: readonly TranscriptEntry[]; readonly end: number; readonly start: number } {
  const total = entries.length;
  const start = followTail
    ? Math.max(0, total - limit)
    : Math.min(Math.max(0, Math.trunc(offset)), Math.max(0, total - limit));
  const end = Math.min(total, start + limit);
  return { entries: entries.slice(start, end), end, start };
}

function resolveStatus(status: TranscriptStatus | undefined, count: number): TranscriptStatus {
  if (status !== undefined) return status;
  return count === 0 ? "ready" : "ready";
}

function transcriptSemantics(
  source: UISemantics | undefined,
  label: string,
  value: string,
  status: TranscriptStatus,
  followTail: boolean,
  overflowed: boolean,
): UISemantics {
  const position = followTail ? "following tail" : "scroll position retained";
  return {
    ...source,
    role: "log",
    name: source?.name ?? label,
    value: source?.value ?? value,
    live: source?.live ?? (status === "error" ? "assertive" : "polite"),
    description:
      source?.description ?? (overflowed ? `${position}; older entries omitted` : position),
  };
}

function entryStyle(): UIStyle {
  return mergeLayout(undefined, {
    direction: "column",
    width: fraction(1),
    overflow: "clip",
  });
}

function boundedMaterialized(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TRANSCRIPT_MATERIALIZED;
  return Math.max(1, Math.min(MAX_TRANSCRIPT_MATERIALIZED, Math.floor(value)));
}

function boundedMessage(value: string): string {
  if (value.length <= MAX_TRANSCRIPT_ENTRY_CONTENT_LENGTH) return value;
  const result = value.slice(0, MAX_TRANSCRIPT_ENTRY_CONTENT_LENGTH);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function boundedPreview(value: string): string {
  const bounded = boundedMessage(value);
  if (bounded.length <= MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH) return bounded;
  const result = bounded.slice(0, MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH);
  const final = result.charCodeAt(result.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? result.slice(0, -1) : result;
}

function surfaceEntryByteLength(entry: TranscriptEntry): number {
  let bytes = boundedUtf8ByteLength(entry.content);
  bytes += boundedUtf8ByteLength(String(entry.id));
  if (entry.kind !== undefined) bytes += boundedUtf8ByteLength(entry.kind);
  if (entry.label !== undefined) bytes += boundedUtf8ByteLength(entry.label);
  if (entry.language !== undefined) bytes += boundedUtf8ByteLength(entry.language);
  if (entry.role !== undefined) bytes += boundedUtf8ByteLength(entry.role);
  return bytes;
}

function boundedUtf8ByteLength(value: string): number {
  const bounded = boundedMessage(value);
  let bytes = 0;
  for (let index = 0; index < bounded.length; index++) {
    const code = bounded.charCodeAt(index);
    const increment =
      code <= 0x7f
        ? 1
        : code <= 0x7ff
          ? 2
          : code >= 0xd800 && code <= 0xdbff && index + 1 < bounded.length
            ? bounded.charCodeAt(index + 1) >= 0xdc00 && bounded.charCodeAt(index + 1) <= 0xdfff
              ? 4
              : 3
            : 3;
    bytes += increment;
    if (increment === 4) index += 1;
  }
  return bytes;
}

export type { TranscriptEntry, TranscriptEntryKind, TranscriptKey, TranscriptRole };
