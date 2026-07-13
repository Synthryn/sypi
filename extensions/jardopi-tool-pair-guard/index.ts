/**
 * jardopi-tool-pair-guard — strip orphan tool-result messages (PLAN ext #18).
 *
 * A `toolResult` message whose `toolCallId` has no matching assistant `toolCall`
 * is an orphan — providers reject a tool result with no originating tool call
 * (a 400). Compaction and tree edits can leave such orphans behind. This hook
 * drops them from the context non-destructively. Pure logic in `stripOrphans`.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface MessageLike {
  role: string;
}

function contentOf(message: MessageLike): unknown {
  return "content" in message ? (message as { content: unknown }).content : undefined;
}

function toolCallIdOf(message: MessageLike): string | undefined {
  if ("toolCallId" in message) {
    const id = (message as { toolCallId: unknown }).toolCallId;
    if (typeof id === "string") return id;
  }
  return undefined;
}

/** Collect the ids of every tool call produced by assistant messages. */
export function collectToolCallIds(messages: readonly MessageLike[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const content = contentOf(message);
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "toolCall" &&
        typeof (part as { id?: unknown }).id === "string"
      ) {
        ids.add((part as { id: string }).id);
      }
    }
  }
  return ids;
}

/** Drop tool-result messages whose toolCallId has no originating tool call. */
export function stripOrphans<T extends MessageLike>(messages: readonly T[]): T[] {
  const known = collectToolCallIds(messages);
  return messages.filter((message) => {
    if (message.role !== "toolResult") return true;
    const id = toolCallIdOf(message);
    return id !== undefined && known.has(id);
  });
}

export default function (pi: ExtensionAPI): void {
  pi.on("context", async (event, _ctx) => {
    const cleaned = stripOrphans(event.messages);
    if (cleaned.length === event.messages.length) return undefined;
    return { messages: cleaned };
  });
}
