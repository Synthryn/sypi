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

interface PruneCandidate {
  readonly content: readonly (TextContent | ImageContent)[];
  readonly size: number;
}

function summarizeTextContent(content: unknown): {
  readonly size: number;
  readonly pruned: boolean;
} {
  if (typeof content === "string") {
    return {
      size: content.length,
      pruned: content.startsWith("[sypi:") && content.includes(PRUNE_TAG),
    };
  }
  if (!Array.isArray(content)) return { size: 0, pruned: false };

  let size = 0;
  let pruned = false;
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as { type?: unknown; text?: unknown };
    if (record.type !== "text") continue;
    const text = record.text;
    if (typeof text !== "string") continue;
    size += text.length;
    if (!pruned && text.startsWith("[sypi:") && text.includes(PRUNE_TAG)) pruned = true;
  }
  return { size, pruned };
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
  let protectedFrom = 0;
  let userTurns = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role !== "user") continue;
    userTurns += 1;
    if (userTurns === CONTEXT_PRUNE_PROTECT_TURNS) {
      protectedFrom = index;
      break;
    }
  }
  let aggregate = 0;
  let prunable = 0;
  const eligible: Array<PruneCandidate | undefined> = [];

  for (const [index, message] of messages.entries()) {
    if (message.role !== "toolResult") continue;
    const summary = summarizeTextContent(message.content);
    const size = summary.size;
    aggregate += size;
    if (
      index >= protectedFrom ||
      size === 0 ||
      summary.pruned ||
      protectedTool.test(message.toolName)
    ) {
      continue;
    }
    eligible[index] = { content: message.content, size };
    prunable += size;
  }

  if (aggregate <= CONTEXT_PRUNE_AGGREGATE_CHARS || prunable < CONTEXT_PRUNE_MIN_CHARS) {
    return [...messages];
  }

  return messages.map((message, index) => {
    const candidate = eligible[index];
    if (message.role !== "toolResult" || candidate === undefined) return message;
    return {
      ...message,
      content: prunedContent(candidate.content, message.toolName, candidate.size),
    };
  });
}
