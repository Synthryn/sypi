import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";

export interface HistoryPart {
  readonly id: string;
  readonly messageId: string;
  readonly kind: "user" | "assistant";
  readonly content: string;
}
export interface HistoryPosition {
  readonly sequence: string;
  readonly end: number | null;
}
export interface HistoryRead {
  readonly entries: readonly HistoryPart[];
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
      Object.keys(part).toSorted().join() !== "content,id,kind,messageId" ||
      ![part.id, part.messageId].every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 512 && !id.includes("\0"),
      ) ||
      seen.has(part.id) ||
      (part.kind !== "user" && part.kind !== "assistant") ||
      typeof part.content !== "string" ||
      new TextEncoder().encode(part.content).length > 4096 ||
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
