import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { estimateTokens as estimateTextTokens, type Usage } from "@synthryn/sypi-ai";
import { type AssistantMessage } from "@synthryn/sypi-ai/compat";
import {
  type ContextUsageEstimate,
  type CompactionSettings,
  type CutPointResult,
  PROTECTED_RECENT_TOKENS,
} from "./types.ts";
import { type SessionEntry, sessionEntryToContextMessages } from "../session-manager.ts";

/**
 * Calculate total context tokens from usage.
 * Uses the native totalTokens field when available, falls back to computing from components.
 */
export function calculateContextTokens(usage: Usage): number {
  return usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/**
 * Get usage from an assistant message if available.
 * Skips aborted, error, and all-zero usage messages as they don't have valid usage data.
 */
function getAssistantUsage(msg: AgentMessage): Usage | undefined {
  if (msg.role === "assistant" && "usage" in msg) {
    const assistantMsg = msg as AssistantMessage;
    if (
      assistantMsg.stopReason !== "aborted" &&
      assistantMsg.stopReason !== "error" &&
      assistantMsg.usage &&
      calculateContextTokens(assistantMsg.usage) > 0
    ) {
      return assistantMsg.usage;
    }
  }
  return undefined;
}

/**
 * Find the last valid assistant message usage from session entries.
 */
export function getLastAssistantUsage(entries: SessionEntry[]): Usage | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type === "message") {
      const usage = getAssistantUsage(entry.message);
      if (usage) return usage;
    }
  }
  return undefined;
}

function getLastAssistantUsageInfo(
  messages: AgentMessage[],
): { usage: Usage; index: number } | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message) continue;
    const usage = getAssistantUsage(message);
    if (usage) return { usage, index: i };
  }
  return undefined;
}

/**
 * Estimate context tokens from messages, using the last assistant usage when available.
 * If there are messages after the last usage, estimate their tokens with estimateTokens.
 */
export function estimateContextTokens(messages: AgentMessage[]): ContextUsageEstimate {
  const usageInfo = getLastAssistantUsageInfo(messages);

  if (!usageInfo) {
    let estimated = 0;
    for (const message of messages) {
      estimated += estimateTokens(message);
    }
    return {
      tokens: estimated,
      usageTokens: 0,
      trailingTokens: estimated,
      lastUsageIndex: null,
    };
  }

  const usageTokens = calculateContextTokens(usageInfo.usage);
  let trailingTokens = 0;
  for (let i = usageInfo.index + 1; i < messages.length; i++) {
    const message = messages[i];
    if (message) trailingTokens += estimateTokens(message);
  }

  return {
    tokens: usageTokens + trailingTokens,
    usageTokens,
    trailingTokens,
    lastUsageIndex: usageInfo.index,
  };
}

/**
 * Check if compaction should trigger based on context usage.
 */
export function shouldCompact(
  contextTokens: number,
  contextWindow: number,
  settings: CompactionSettings,
): boolean {
  if (!settings.enabled) return false;
  return contextTokens > contextWindow - settings.reserveTokens;
}

const ESTIMATED_IMAGE_CHARS = 4800;

function estimateTextAndImageContentTokens(
  content: string | Array<{ type: string; text?: string }>,
): number {
  if (typeof content === "string") {
    return estimateTextTokens(content);
  }

  let tokens = 0;
  for (const block of content) {
    if (block.type === "text" && block.text) {
      tokens += estimateTextTokens(block.text);
    } else if (block.type === "image") {
      tokens += estimateTextTokens(".".repeat(ESTIMATED_IMAGE_CHARS));
    }
  }
  return tokens;
}

/** Estimate token count for a message through shared per-family accounting. */
export function estimateTokens(message: AgentMessage): number {
  switch (message.role) {
    case "user": {
      return estimateTextAndImageContentTokens(
        (message as { content: string | Array<{ type: string; text?: string }> }).content,
      );
    }
    case "assistant": {
      const assistant = message as AssistantMessage;
      let tokens = 0;
      for (const block of assistant.content) {
        if (block.type === "text") {
          tokens += estimateTextTokens(block.text);
        } else if (block.type === "thinking") {
          tokens += estimateTextTokens(block.thinking);
        } else if (block.type === "toolCall") {
          tokens += estimateTextTokens(block.name + JSON.stringify(block.arguments));
        }
      }
      return tokens;
    }
    case "custom":
    case "toolResult": {
      return estimateTextAndImageContentTokens(message.content);
    }
    case "bashExecution": {
      return estimateTextTokens(message.command + message.output);
    }
    case "branchSummary":
    case "compactionSummary": {
      return estimateTextTokens(message.summary);
    }
  }
}

function isCutPointMessage(message: AgentMessage): boolean {
  switch (message.role) {
    case "user":
    case "assistant":
    case "bashExecution":
    case "custom":
    case "branchSummary":
    case "compactionSummary":
      return true;
    case "toolResult":
      return false;
  }
}

function isTurnStartMessage(message: AgentMessage): boolean {
  switch (message.role) {
    case "user":
    case "bashExecution":
    case "custom":
    case "branchSummary":
    case "compactionSummary":
      return true;
    case "assistant":
    case "toolResult":
      return false;
  }
}

function isTurnStartEntry(entry: SessionEntry): boolean {
  if (entry.type === "compaction") {
    return false;
  }
  return sessionEntryToContextMessages(entry).some(isTurnStartMessage);
}

/**
 * Find valid cut points: indices of context-visible user-like or assistant messages.
 * Never cut at tool results (they must follow their tool call).
 * When we cut at an assistant message with tool calls, its tool results follow it
 * and will be kept.
 */
function findValidCutPoints(
  entries: SessionEntry[],
  startIndex: number,
  endIndex: number,
): number[] {
  const cutPoints: number[] = [];
  for (let i = startIndex; i < endIndex; i++) {
    const entry = entries[i];
    if (!entry) continue;
    if (entry.type === "compaction") {
      continue;
    }
    if (sessionEntryToContextMessages(entry).some(isCutPointMessage)) {
      cutPoints.push(i);
    }
  }
  return cutPoints;
}

/**
 * Find the context-visible user-role message that starts the turn containing the given entry index.
 * Returns -1 if no turn start found before the index.
 */
export function findTurnStartIndex(
  entries: SessionEntry[],
  entryIndex: number,
  startIndex: number,
): number {
  for (let i = entryIndex; i >= startIndex; i--) {
    const entry = entries[i];
    if (entry && isTurnStartEntry(entry)) {
      return i;
    }
  }
  return -1;
}

/** First turn needed to retain the newest protected tool/custom output. */
function protectedContextStartIndex(
  entries: SessionEntry[],
  startIndex: number,
  endIndex: number,
  protectedRecentTokens: number,
): number | undefined {
  let protectedTokens = 0;
  let protectedStart: number | undefined;
  for (let i = endIndex - 1; i >= startIndex; i--) {
    const entry = entries[i];
    if (!entry) continue;
    const messages = sessionEntryToContextMessages(entry);
    const protectedPlan = messages.some(
      (message) => message.role === "custom" && message.customType === "sypi.plan",
    );
    const protectedMessage =
      protectedPlan ||
      messages.some((message) => message.role === "toolResult" || message.role === "bashExecution");
    if (!protectedMessage) continue;
    protectedTokens += messages.reduce((sum, message) => sum + estimateTokens(message), 0);
    // A plan is a custom-message cut point, but its protected turn starts at
    // the user request before it rather than at the plan entry itself.
    const turnStart = findTurnStartIndex(entries, protectedPlan ? i - 1 : i, startIndex);
    protectedStart = turnStart >= startIndex ? turnStart : i;
    if (protectedTokens < protectedRecentTokens) continue;
    return protectedStart;
  }
  return protectedStart;
}

/**
 * Find the cut point in session entries that keeps approximately `keepRecentTokens`.
 *
 * Algorithm: Walk backwards from newest, accumulating estimated message sizes.
 * Stop when we've accumulated >= keepRecentTokens. Cut at that point.
 *
 * Can cut at user OR assistant messages (never tool results). When cutting at an
 * assistant message with tool calls, its tool results come after and will be kept.
 *
 * Returns CutPointResult with:
 * - firstKeptEntryIndex: the entry index to start keeping from
 * - turnStartIndex: if cutting mid-turn, the user message that started that turn
 * - isSplitTurn: whether we're cutting in the middle of a turn
 *
 * Only considers entries between `startIndex` and `endIndex` (exclusive).
 */
export function findCutPoint(
  entries: SessionEntry[],
  startIndex: number,
  endIndex: number,
  keepRecentTokens: number,
  protectedRecentTokens = PROTECTED_RECENT_TOKENS,
): CutPointResult {
  const cutPoints = findValidCutPoints(entries, startIndex, endIndex);

  if (cutPoints.length === 0) {
    return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
  }

  // Walk backwards from newest, accumulating estimated message sizes
  let accumulatedTokens = 0;
  const firstCutPoint = cutPoints[0];
  if (firstCutPoint === undefined)
    return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
  let cutIndex = firstCutPoint; // Default: keep from first message (not header)

  for (let i = endIndex - 1; i >= startIndex; i--) {
    const entry = entries[i];
    if (!entry) continue;
    const messageTokens = sessionEntryToContextMessages(entry).reduce(
      (sum, message) => sum + estimateTokens(message),
      0,
    );
    if (messageTokens === 0) continue;
    accumulatedTokens += messageTokens;

    // Check if we've exceeded the budget
    if (accumulatedTokens >= keepRecentTokens) {
      // Find the closest valid cut point at or after this entry
      for (let c = 0; c < cutPoints.length; c++) {
        const candidate = cutPoints[c];
        if (candidate !== undefined && candidate >= i) {
          cutIndex = candidate;
          break;
        }
      }
      break;
    }
  }

  // Scan backwards from cutIndex to include adjacent metadata entries that do not affect context.
  while (cutIndex > startIndex) {
    const prevEntry = entries[cutIndex - 1];
    if (!prevEntry) break;
    // Stop at compaction boundaries or context-visible entries.
    if (prevEntry.type === "compaction" || sessionEntryToContextMessages(prevEntry).length > 0) {
      break;
    }
    cutIndex--;
  }

  // Determine if this is a split turn
  const cutEntry = entries[cutIndex];
  if (!cutEntry) return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
  const startsTurn = isTurnStartEntry(cutEntry);
  const turnStartIndex = startsTurn ? -1 : findTurnStartIndex(entries, cutIndex, startIndex);
  const protectedStart = protectedContextStartIndex(
    entries,
    startIndex,
    endIndex,
    protectedRecentTokens,
  );
  if (protectedStart !== undefined && protectedStart < cutIndex) {
    return { firstKeptEntryIndex: protectedStart, turnStartIndex: -1, isSplitTurn: false };
  }

  return {
    firstKeptEntryIndex: cutIndex,
    turnStartIndex,
    isSplitTurn: !startsTurn && turnStartIndex !== -1,
  };
}
