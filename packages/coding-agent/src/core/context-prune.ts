import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { ImageContent, TextContent } from "@synthryn/sypi-ai/compat";

/** Aggregate context budget before stale tool output may be replaced. */
export const CONTEXT_PRUNE_AGGREGATE_CHARS = 40_000;
/** Worthwhile stale output budget. Small edits must retain their detail. */
export const CONTEXT_PRUNE_MIN_CHARS = 20_000;
/** Most recent user turns always retain complete tool output. */
export const CONTEXT_PRUNE_PROTECT_TURNS = 2;

const PRUNE_TAG = "pruned to save context";
const protectedTool = /skill|memory|goal|recall|unfold/i;

function textBlocks(content: unknown): readonly string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) =>
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "text" &&
    typeof (block as { text?: unknown }).text === "string"
      ? [(block as { text: string }).text]
      : [],
  );
}

function textSize(content: unknown): number {
  return textBlocks(content).reduce((size, text) => size + text.length, 0);
}

function isPruned(content: unknown): boolean {
  return textBlocks(content).some((text) => text.startsWith("[sypi:") && text.includes(PRUNE_TAG));
}

function prunedContent(
  content: readonly (TextContent | ImageContent)[],
  toolName: string,
  removedChars: number,
): (TextContent | ImageContent)[] {
  const nonText = content.filter((block): block is ImageContent => block.type !== "text");
  return [
    {
      type: "text",
      text: `[sypi: ${removedChars} chars of earlier \`${toolName}\` output ${PRUNE_TAG} — re-run the tool if you need that detail again.]`,
    },
    ...nonText,
  ];
}

/**
 * Bound provider context without touching recent or load-bearing tool output.
 * This runs after optional transforms, so an extension cannot reintroduce old
 * output after the package applies its session policy.
 */
export function pruneStaleToolOutput(messages: readonly AgentMessage[]): AgentMessage[] {
  const userIndices = messages.flatMap((message, index) =>
    message.role === "user" ? [index] : [],
  );
  const protectedFrom =
    userIndices.length >= CONTEXT_PRUNE_PROTECT_TURNS
      ? (userIndices[userIndices.length - CONTEXT_PRUNE_PROTECT_TURNS] ?? 0)
      : 0;
  let aggregate = 0;
  let prunable = 0;
  const eligible = new Set<number>();

  for (const [index, message] of messages.entries()) {
    if (message.role !== "toolResult") continue;
    const size = textSize(message.content);
    aggregate += size;
    if (
      index >= protectedFrom ||
      size === 0 ||
      isPruned(message.content) ||
      protectedTool.test(message.toolName)
    ) {
      continue;
    }
    eligible.add(index);
    prunable += size;
  }

  if (aggregate <= CONTEXT_PRUNE_AGGREGATE_CHARS || prunable < CONTEXT_PRUNE_MIN_CHARS) {
    return [...messages];
  }

  return messages.map((message, index) => {
    if (message.role !== "toolResult" || !eligible.has(index)) return message;
    const removedChars = textSize(message.content);
    return {
      ...message,
      content: prunedContent(message.content, message.toolName, removedChars),
    };
  });
}
