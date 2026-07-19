/**
 * jardopi-tool-pair-guard — strip unpaired tool messages (PLAN ext #18).
 *
 * Providers 400 on a broken tool pair in either direction:
 *   - a `toolResult` whose `toolCallId` has no originating assistant `toolCall`
 *     (an orphan result — compaction and tree edits can leave these behind);
 *   - an assistant `toolCall` with no matching `toolResult` (a dangling call —
 *     an interrupt mid-turn leaves one behind, routine in long solo sessions).
 * This hook drops both non-destructively. Pure logic in `stripOrphans` (results)
 * and `stripDanglingCalls` (calls).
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

/** Collect the toolCallId of every tool result present in the message list. */
export function collectToolResultIds(messages: readonly MessageLike[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role !== "toolResult") continue;
    const id = toolCallIdOf(message);
    if (id !== undefined) ids.add(id);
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

/**
 * Drop assistant tool-call parts whose id has no matching tool result. If a call
 * was the message's only content, the now-empty assistant message is dropped too
 * (providers reject an empty assistant turn just as they reject the dangling call).
 */
export function stripDanglingCalls<T extends MessageLike>(messages: readonly T[]): T[] {
  const resolved = collectToolResultIds(messages);
  const kept: T[] = [];
  for (const message of messages) {
    const content = contentOf(message);
    if (message.role !== "assistant" || !Array.isArray(content)) {
      kept.push(message);
      continue;
    }
    const parts = content.filter(
      (part) =>
        !(
          typeof part === "object" &&
          part !== null &&
          (part as { type?: unknown }).type === "toolCall" &&
          typeof (part as { id?: unknown }).id === "string" &&
          !resolved.has((part as { id: string }).id)
        ),
    );
    if (parts.length === content.length) kept.push(message);
    else if (parts.length > 0) kept.push({ ...message, content: parts });
  }
  return kept;
}

/** True when two message lists hold the same elements in order (by reference). */
function sameMessages(a: readonly MessageLike[], b: readonly MessageLike[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export default function (pi: ExtensionAPI): void {
  pi.on("context", async (event, _ctx) => {
    const cleaned = stripDanglingCalls(stripOrphans(event.messages));
    if (sameMessages(event.messages, cleaned)) return undefined;
    return { messages: cleaned };
  });
}
