import {
  MAX_TRANSCRIPT_MATERIALIZED,
  type AgentStreamController,
  type AgentStreamEntry,
  type StructuredToolPart,
  type StructuredToolPartController,
} from "@sytui/controllers";
import type { UICommonProps, UIElement, UISemantics } from "@sytui/jsx";

import type { CatalogueComponent } from "./component-types.ts";
import {
  DEFAULT_TRANSCRIPT_MATERIALIZED,
  Transcript,
  type TranscriptStatus,
} from "./transcript.ts";
import { StructuredToolParts } from "./structured-tool-parts.ts";

export interface AgentStreamProps extends UICommonProps {
  readonly controller?: AgentStreamController;
  readonly entries?: readonly AgentStreamEntry[];
  /** Optional structured projection for tool-call details; transcript remains the default. */
  readonly partController?: StructuredToolPartController;
  readonly parts?: readonly StructuredToolPart[];
  readonly label?: string;
  readonly maxMaterialized?: number;
  readonly followTail?: boolean;
  readonly offset?: number;
  readonly status?: TranscriptStatus;
  readonly message?: string;
  readonly emptyLabel?: string;
  readonly loadingLabel?: string;
  readonly errorLabel?: string;
}

/** Maps agent/tool lifecycle rows onto the bounded Markdown/Diff transcript. */
export const AgentStream: CatalogueComponent<AgentStreamProps> = (
  props: AgentStreamProps,
): UIElement => {
  const {
    controller,
    entries: suppliedEntries,
    partController,
    parts,
    label = "agent stream",
    maxMaterialized,
    followTail,
    offset,
    status,
    message,
    emptyLabel,
    loadingLabel,
    errorLabel,
    ...rest
  } = props;
  if (partController !== undefined || parts !== undefined) {
    return StructuredToolParts({
      ...rest,
      controller: partController,
      parts,
      entries: suppliedEntries,
      label,
      maxMaterialized,
      offset,
      followTail,
    });
  }
  const snapshot = controller?.snapshot;
  const sourceEntries = snapshot?.entries ?? suppliedEntries ?? [];
  const resolvedFollowTail = followTail ?? true;
  const resolvedOffset = offset ?? 0;
  const resolvedLimit = boundedMaterialized(maxMaterialized);
  const window =
    status === "loading" || status === "error"
      ? []
      : controller === undefined
        ? materialize(sourceEntries, resolvedLimit, resolvedOffset, resolvedFollowTail)
        : controller.materialize(resolvedLimit, resolvedOffset, resolvedFollowTail).entries;
  const semantics = streamSemantics(
    rest.semantics,
    sourceEntries.length,
    window.length,
    resolvedFollowTail,
    snapshot?.trimmed ?? 0,
    status,
  );
  return Transcript({
    ...rest,
    entries: window.map(toTranscriptEntry),
    label,
    maxMaterialized: resolvedLimit,
    ...(followTail === undefined ? {} : { followTail }),
    ...(offset === undefined ? {} : { offset }),
    ...(status === undefined ? {} : { status }),
    ...(message === undefined ? {} : { message }),
    ...(emptyLabel === undefined ? {} : { emptyLabel }),
    ...(loadingLabel === undefined ? {} : { loadingLabel }),
    ...(errorLabel === undefined ? {} : { errorLabel }),
    ...(semantics === undefined ? {} : { semantics }),
  });
};

function materialize(
  entries: readonly AgentStreamEntry[],
  limit: number,
  offset: number,
  followTail: boolean,
): readonly AgentStreamEntry[] {
  const total = entries.length;
  const start = followTail
    ? Math.max(0, total - limit)
    : Math.min(Math.max(0, Math.trunc(offset)), Math.max(0, total - limit));
  return entries.slice(start, start + limit);
}

function boundedMaterialized(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_TRANSCRIPT_MATERIALIZED;
  return Math.max(1, Math.min(MAX_TRANSCRIPT_MATERIALIZED, Math.floor(value)));
}

function streamSemantics(
  source: UICommonProps["semantics"],
  logicalCount: number,
  materializedCount: number,
  followTail: boolean,
  trimmed: number,
  status: TranscriptStatus | undefined,
): UISemantics | undefined {
  if (logicalCount <= materializedCount && trimmed === 0) return source;
  if (status === "loading" || status === "error") return source;
  const position = followTail ? "following tail" : "scroll position retained";
  const description = `${position}; older entries omitted`;
  return {
    ...source,
    role: source?.role ?? "log",
    ...(source?.value === undefined
      ? { value: `${String(logicalCount)} ${logicalCount === 1 ? "entry" : "entries"}` }
      : {}),
    ...(source?.description === undefined ? { description } : {}),
  };
}

function toTranscriptEntry(entry: AgentStreamEntry) {
  const status = statusLabel(entry.status);
  const content = entry.error === undefined ? entry.content : `${entry.content}\n${entry.error}`;
  return {
    id: entry.id,
    content: `${status}: ${content}`,
    kind: entry.kind === "tool" ? ("plain" as const) : ("markdown" as const),
    label: `${status} · ${entry.title ?? entry.tool ?? entry.kind}`,
    role:
      entry.kind === "assistant"
        ? ("assistant" as const)
        : entry.kind === "tool"
          ? ("tool" as const)
          : ("system" as const),
  };
}

function statusLabel(status: AgentStreamEntry["status"]): string {
  return status === "queued"
    ? "queued"
    : status === "running"
      ? "running"
      : status === "completed"
        ? "completed"
        : status === "failed"
          ? "failed"
          : "cancelled";
}
