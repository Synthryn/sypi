import type { ConversationSegment, ToolCard } from "../storage/conversation.ts";

interface SegmentEntry {
  readonly id: string;
  readonly kind: "assistant";
  readonly status: "completed";
  readonly title: "assistant";
  readonly content: string;
}

/**
 * One submission's transcript rows between its prompt and its closing reply: the text the model
 * wrote before each tool round, in the place it was written, and the tool calls it ran. `tools` are
 * in the order they ran; a tool's place is its result's position in the conversation record, and a
 * call without a recorded result (one still in flight) follows everything recorded. With
 * `dropClosing`, a closing reply (assistant text no tool result follows) is left out, because the
 * caller shows it as the turn's own reply. An imported call has no effect to list in `tools`;
 * `cardRow` draws the card its result carries, in the result's place.
 */
/** The call a tool row is of; a refused call's card has no original, only its id. */
export const rowCall = (
  submissionId: string,
  row: { readonly id: string; readonly original?: { readonly effectId: string } },
): string => row.original?.effectId ?? row.id.slice(`tool-${submissionId}-`.length);

export function interleaveRounds<
  T extends { readonly id: string; readonly original?: { readonly effectId: string } },
>(
  submissionId: string,
  tools: readonly T[],
  segments: readonly ConversationSegment[],
  maxText: number,
  dropClosing: boolean,
  cardRow?: (effectId: string, card: ToolCard) => T,
): (T | SegmentEntry)[] {
  const placed = new Map<string, bigint>();
  let lastResult = -1n;
  let lastText = -1n;
  for (const segment of segments) {
    const sequence = BigInt(segment.sequence);
    if (segment.kind === "assistant-message") {
      if (sequence > lastText) lastText = sequence;
      continue;
    }
    placed.set(segment.effectId, sequence);
    if (sequence > lastResult) lastResult = sequence;
  }
  const rows: { readonly at: bigint | undefined; readonly row: T | SegmentEntry }[] = [];
  for (const segment of segments) {
    if (segment.kind !== "assistant-message") {
      if (segment.card !== undefined && cardRow !== undefined)
        rows.push({ at: BigInt(segment.sequence), row: cardRow(segment.effectId, segment.card) });
      continue;
    }
    const at = BigInt(segment.sequence);
    // Only the last text can be the closing reply: a plugin may have kept the turn going after an earlier one.
    if (dropClosing && at > lastResult && at === lastText) continue;
    rows.push({
      at,
      row: {
        id: `segment-${submissionId}-${segment.sequence}`,
        kind: "assistant",
        status: "completed",
        title: "assistant",
        content: segment.text.slice(0, maxText),
      },
    });
  }
  for (const tool of tools) rows.push({ at: placed.get(rowCall(submissionId, tool)), row: tool });
  // `toSorted` is stable: calls without a place keep the order they ran in, after everything placed.
  return rows
    .toSorted((left, right) => {
      if (left.at === right.at) return 0;
      if (left.at === undefined) return 1;
      if (right.at === undefined) return -1;
      return left.at < right.at ? -1 : 1;
    })
    .map(({ row }) => row);
}
