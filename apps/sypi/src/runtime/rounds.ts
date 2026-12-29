import type { BlockEntity } from "../state/entities.ts";
import type { UiEvent } from "../state/events.ts";

/**
 * A row still running is a reply joined mid-stream: it is live like one built from progress, so later
 * progress, round rows and the saved row take over from it.
 */
export function trackReply(
  running: boolean,
  messageId: string,
  blockId: string,
  liveBlocks: Set<string>,
  liveReplies: Set<string>,
): void {
  if (!running) liveBlocks.delete(blockId);
  else {
    liveBlocks.add(blockId);
    liveReplies.add(messageId);
  }
}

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
  const spent = streamed.endsWith(content) || content.startsWith(streamed);
  if (streamed === "" || !liveBlocks.has(blockId) || !spent) return undefined;
  return {
    type: "block.delta",
    messageId: messageOfReply,
    blockId,
    kind: "text",
    text: "",
    replace: true,
  };
}
