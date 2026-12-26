import { conversationCutLimits, type ConversationRecord } from "../storage/conversation.ts";
import type { ContextCapacity } from "./capacity.ts";

export const recordBytes = (record: ConversationRecord): number =>
  Buffer.byteLength(JSON.stringify(record.content)) +
  (record.provider?.opaque === undefined
    ? 0
    : Buffer.byteLength(JSON.stringify(record.provider.opaque)));

const totalBytes = (records: readonly ConversationRecord[]): number =>
  records.reduce((sum, record) => sum + recordBytes(record), 0);

/**
 * Where the newest messages that stay word for word begin, and the token cap that decided it.
 * The span starts at a user message so a tool call is never separated from its result.
 */
export function keptSpan(input: {
  readonly records: readonly ConversationRecord[];
  readonly capacity: ContextCapacity;
  readonly keepRecentTokens: number;
}): { readonly activeStart: number; readonly keepFrom: number; readonly keepTokens: number } {
  const { records, capacity } = input;
  const activeStart = records.findLastIndex((record) => record.kind === "user-message");
  // The span leaves half the request cut free: one that keeps nearly every record would be due
  // again at the next turn.
  const dispatch = conversationCutLimits("dispatch");
  const limits = {
    records: Math.floor(dispatch.records / 2),
    bytes: Math.floor(dispatch.bytes / 2),
  };
  // It also takes at most half of the window the instructions leave, so a small window still compacts.
  const historyTokens = Math.ceil(totalBytes(records) / 3);
  const instructionTokens = Math.max(0, (capacity.input.tokens ?? 0) - historyTokens);
  const keepTokens =
    capacity.inputAllowance === null
      ? input.keepRecentTokens
      : Math.min(
          input.keepRecentTokens,
          Math.max(0, Math.floor((capacity.inputAllowance - instructionTokens) / 2)),
        );
  let keepFrom = activeStart;
  if (activeStart >= 0 && keepTokens > 0) {
    let bytes = totalBytes(records.slice(activeStart));
    for (let at = activeStart - 1; at >= 0; at--) {
      bytes += recordBytes(records[at] as ConversationRecord);
      if (records[at]?.kind !== "user-message") continue;
      if (
        Math.ceil(bytes / 3) > keepTokens ||
        records.length - at > limits.records ||
        bytes > limits.bytes
      )
        break;
      keepFrom = at;
    }
  }
  return { activeStart, keepFrom, keepTokens };
}

/** Why a manual summary of `removed` is not worth making; undefined when it is. */
export function notWorthSummarizing(
  span: { readonly activeStart: number; readonly keepFrom: number; readonly keepTokens: number },
  removed: readonly ConversationRecord[],
  retained: readonly ConversationRecord[],
): string | undefined {
  const spared = span.keepTokens.toLocaleString("en-US");
  if (removed.length === 0)
    // Older messages exist only if the newest one is not first: all were kept as protected.
    return span.activeStart > 0
      ? `All of it is within the protected ${spared} tokens.`
      : "Nothing older than the newest message to compact.";
  // shortcut: a summary that would replace under a quarter of what stays protected is not worth its
  // request and the lost cache; measure the real saving if this refuses useful ones.
  if (span.keepFrom >= span.activeStart || totalBytes(removed) * 4 >= totalBytes(retained))
    return undefined;
  return `Nearly all of it is within the protected ${spared} tokens; a summary would save too little.`;
}
