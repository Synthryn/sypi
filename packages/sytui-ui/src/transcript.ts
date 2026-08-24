import type { CatalogueComponent } from "./component-types.ts";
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
import { cleanProps, scopedView } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { FailureState, LoadingState, EmptyState } from "./states.ts";
import { CodeBlock, Markdown } from "./markdown.ts";
import { Diff } from "./diff.ts";

export const DEFAULT_TRANSCRIPT_MATERIALIZED = 128;
export const MAX_TRANSCRIPT_LABEL_LENGTH = 4_096;
export const MAX_TRANSCRIPT_SEMANTIC_PREVIEW_LENGTH = 4_096;
const MAX_TRANSCRIPT_SURFACE_BYTES = 16 * 1024 * 1024;
export const TRANSCRIPT_TRUNCATION_MARKER = "transcript: older entries omitted";
const TRANSCRIPT_ENTRY_TRUNCATION_MARKER = "transcript: entry content truncated";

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
export const Transcript: CatalogueComponent<TranscriptProps> = (
  props: TranscriptProps,
): UIElement => {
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
  const receipt = overflowReceipt(overflowed, bounded.omitted, snapshot?.trimmed);
  const windowLimit = materializedLimit(limit, receipt);
  const window =
    controller !== undefined && requestedFollowTail === undefined && windowLimit > 0
      ? controller.materialize(windowLimit, offset)
      : materialize(entries, windowLimit, offset, followTail);
  const status = resolveStatus(requestedStatus, entries.length);
  const stateChild = transcriptState(
    status,
    entries.length,
    message,
    emptyLabel,
    loadingLabel,
    errorLabel,
  );
  const content = transcriptContent(stateChild, receipt, window.entries, rest.id);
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

function transcriptEntry(
  entry: TranscriptEntry,
  ownerId: UICommonProps["id"],
  index: number,
): UIElement {
  const label = boundedPreview(entry.label ?? entry.role ?? "message");
  const body = entryContent(entry);
  const header =
    entry.role === undefined || entry.label !== undefined
      ? undefined
      : Text({ text: entry.role, tone: "muted" });
  return scopedView(
    {
      children: header === undefined ? body : [header, body],
      label,
      style: entryStyle(),
      semantics: {
        role: "listitem",
        name: label,
        value: boundedPreview(entry.content),
      },
    },
    ownerId,
    "transcript-entry",
    entry.id,
    index,
  );
}

function entryContent(entry: TranscriptEntry): UIElement {
  const content = boundedEntryContent(entry.content);
  if (entry.kind === "code") {
    return CodeBlock({
      code: content.value,
      language: entry.language,
      truncated: content.truncated,
    });
  }
  if (entry.kind === "diff")
    return Diff({ source: content.value, label: `${entry.role ?? "message"} diff` });
  if (entry.kind === "plain") {
    return Text({
      text: content.value,
      ...(content.truncated
        ? {
            semantics: {
              role: "status" as const,
              name: "transcript entry truncation",
              value: TRANSCRIPT_ENTRY_TRUNCATION_MARKER,
              live: "polite" as const,
            },
          }
        : {}),
    });
  }
  return Markdown({
    source: content.value,
    label: `${entry.role ?? "message"} content`,
    ...(content.truncated
      ? { semantics: { role: "document" as const, live: "polite" as const } }
      : {}),
  });
}

interface BoundedEntries {
  readonly entries: readonly TranscriptEntry[];
  readonly omitted: number;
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
    return {
      entries: candidates,
      omitted: entries.length - candidates.length,
      overflowed: countOverflowed,
    };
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
    omitted: entries.length - retained.length,
    overflowed: countOverflowed || retained.length < candidates.length,
  };
}

function hasOverflow(surfaceOverflow: boolean, trimmed: number | undefined): boolean {
  if (surfaceOverflow) return true;
  return trimmed !== undefined && trimmed > 0;
}

function overflowReceipt(
  overflowed: boolean,
  omitted: number,
  trimmed: number | undefined,
): UIElement | undefined {
  return overflowed ? truncationReceipt(omitted, trimmed) : undefined;
}

function materializedLimit(limit: number, receipt: UIElement | undefined): number {
  return receipt === undefined ? limit : Math.max(0, limit - 1);
}

function transcriptState(
  status: TranscriptStatus,
  entryCount: number,
  message: string | undefined,
  emptyLabel: string,
  loadingLabel: string,
  errorLabel: string,
): UIElement | undefined {
  if (status === "loading")
    return LoadingState({ message: boundedMessage(message ?? loadingLabel) });
  if (status === "error") return FailureState({ message: boundedMessage(message ?? errorLabel) });
  if (entryCount === 0) return EmptyState({ message: boundedMessage(message ?? emptyLabel) });
  return undefined;
}

function transcriptContent(
  state: UIElement | undefined,
  receipt: UIElement | undefined,
  entries: readonly TranscriptEntry[],
  ownerId: UICommonProps["id"],
): readonly UIElement[] {
  if (state !== undefined) return [state];
  const entryChildren = entries.map((entry, index) => transcriptEntry(entry, ownerId, index));
  return receipt === undefined ? entryChildren : [receipt, ...entryChildren];
}

function truncationReceipt(omitted: number, trimmed: number | undefined): UIElement {
  const count = Math.max(omitted, trimmed ?? 0);
  const text =
    count > 0 ? `${TRANSCRIPT_TRUNCATION_MARKER} (${String(count)})` : TRANSCRIPT_TRUNCATION_MARKER;
  return Text({
    text,
    tone: "muted",
    semantics: {
      role: "status",
      name: "transcript truncation",
      value: text,
      live: "polite",
    },
  });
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

function boundedEntryContent(value: string): {
  readonly truncated: boolean;
  readonly value: string;
} {
  const bounded = boundedMessage(value);
  return bounded.length === value.length
    ? { truncated: false, value: bounded }
    : { truncated: true, value: `${bounded}\n${TRANSCRIPT_ENTRY_TRUNCATION_MARKER}` };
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
