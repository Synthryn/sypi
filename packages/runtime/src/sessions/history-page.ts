import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";

export interface HistoryPart {
  readonly id: string;
  readonly messageId: string;
  readonly kind: "user" | "assistant";
  readonly content: string;
  /** The calls that ran after this message, in order; on its last part only. */
  readonly tools?: readonly HistoryTool[];
}
/** One tool call of a saved turn, as its card shows it; long arguments and output are cut. */
export interface HistoryTool {
  readonly id: string;
  readonly status: "completed" | "failed" | "cancelled" | "unknown" | "running";
  readonly title: string;
  readonly content: string;
  readonly tool?: string;
  readonly input?: string;
  readonly exitCode?: number;
  readonly refused?: true;
  readonly noResult?: true;
  readonly original?: { readonly submissionId: string; readonly effectId: string };
}
/** A part with its place in the conversation record, which stays inside the runtime. */
export interface HistoryRecordPart extends HistoryPart {
  readonly record: {
    readonly clientId: string;
    readonly submissionId: string;
    readonly sequence: string;
    /** The next message of the same turn; `null` after its last. */
    readonly until: string | null;
    /** The part ends the message. */
    readonly last: boolean;
  };
}
export interface HistoryPosition {
  readonly sequence: string;
  readonly end: number | null;
}
export interface HistoryRead {
  readonly entries: readonly HistoryRecordPart[];
  readonly before: HistoryPosition | null;
  readonly from: HistoryPosition;
}
export interface SessionHistoryPage {
  readonly entries: readonly HistoryPart[];
  readonly identity: EventHistoryIdentity;
  readonly profileId: string;
  readonly cursor: string;
  readonly nextCursor: string | null;
}

export function historyIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes("\0") &&
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      new TextEncoder().encode(value),
    ) === value
  );
}

export function historyMessageIdentifier(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const prefix = value.startsWith("user-") ? 5 : value.startsWith("assistant-") ? 10 : 0;
  return prefix > 0 && historyIdentifier(value.slice(prefix));
}

const toolStatuses = new Set(["completed", "failed", "cancelled", "unknown", "running"]);
const boundedText = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit;

function historyTool(value: unknown): value is HistoryTool {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const {
    id,
    status,
    title,
    content,
    tool,
    input,
    exitCode,
    refused,
    noResult,
    original,
    ...rest
  } = value as Record<string, unknown>;
  const { submissionId, effectId, ...other } = (original ?? {}) as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    boundedText(id, 1024) &&
    id.length > 0 &&
    typeof status === "string" &&
    toolStatuses.has(status) &&
    boundedText(title, 65_536) &&
    boundedText(content, 65_536) &&
    (tool === undefined || boundedText(tool, 1024)) &&
    (input === undefined || boundedText(input, 65_536)) &&
    (exitCode === undefined || Number.isSafeInteger(exitCode)) &&
    (refused === undefined || refused === true) &&
    (noResult === undefined || noResult === true) &&
    (original === undefined ||
      (historyIdentifier(submissionId) &&
        historyIdentifier(effectId) &&
        Object.keys(other).length === 0))
  );
}

function cursor(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9-]{1,128}$/u.test(value);
}
export function parseSessionHistoryPage(value: unknown): SessionHistoryPage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (Object.keys(row).toSorted().join() !== "cursor,entries,identity,nextCursor,profileId")
    return undefined;
  const identity = row["identity"] as Record<string, unknown> | null;
  if (
    !identity ||
    Object.keys(identity).toSorted().join() !== "historyId,runtimeId,sessionId" ||
    ![identity["runtimeId"], identity["historyId"], identity["sessionId"], row["profileId"]].every(
      historyIdentifier,
    )
  )
    return undefined;
  if (
    !cursor(row["cursor"]) ||
    (row["nextCursor"] !== null && !cursor(row["nextCursor"])) ||
    row["nextCursor"] === row["cursor"]
  )
    return undefined;
  if (!Array.isArray(row["entries"]) || row["entries"].length > 8) return undefined;
  const seen = new Set<string>();
  for (const part of row["entries"]) {
    if (
      !part ||
      typeof part !== "object" ||
      Object.keys(part)
        .filter((key) => key !== "tools")
        .toSorted()
        .join() !== "content,id,kind,messageId" ||
      (part.tools !== undefined &&
        (!Array.isArray(part.tools) || !part.tools.every(historyTool))) ||
      ![part.id, part.messageId].every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 512 && !id.includes("\0"),
      ) ||
      seen.has(part.id) ||
      (part.kind !== "user" && part.kind !== "assistant") ||
      typeof part.content !== "string" ||
      new TextEncoder().encode(part.content).length > 32_768 ||
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        new TextEncoder().encode(part.content),
      ) !== part.content
    )
      return undefined;
    seen.add(part.id);
  }
  if (row["entries"].length === 0 && row["nextCursor"] !== null) return undefined;
  return value as SessionHistoryPage;
}
