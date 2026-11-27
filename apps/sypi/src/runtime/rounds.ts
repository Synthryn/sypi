import type { BlockEntity } from "../state/entities.ts";
import type { UiEvent } from "../state/events.ts";

/**
 * A round's text row (`segment-<turn>-<n>`) seen for the first time takes over from the live reply that
 * streamed it: the event that empties that reply so the next round's text starts a fresh one. Nothing
 * when the row was seen before, the reply holds other text (a later round already streaming) or none.
 */
export function spentReply(
  messageId: string,
  content: string,
  seen: Set<string>,
  liveBlocks: ReadonlySet<string>,
  blocks: Readonly<Record<string, BlockEntity>>,
): Omit<Extract<UiEvent, { type: "block.delta" }>, "sessionId" | "seq"> | undefined {
  const round = /^segment-(.+)-\d+$/u.exec(messageId);
  if (round === null || seen.has(messageId)) return undefined;
  seen.add(messageId);
  const messageOfReply = `assistant-${round[1]}`;
  const blockId = `${messageOfReply}:text`;
  const streamed = blocks[blockId]?.text ?? "";
  if (streamed === "" || !liveBlocks.has(blockId) || !streamed.endsWith(content)) return undefined;
  return {
    type: "block.delta",
    messageId: messageOfReply,
    blockId,
    kind: "text",
    text: "",
    replace: true,
  };
}
