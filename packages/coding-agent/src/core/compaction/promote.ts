/**
 * Verbatim request promotion across compaction.
 *
 * Compaction distills every discarded turn through the summarizer, so the
 * exact wording of the user's asks (paths, commands, constraints) survives
 * only when the model happens to reproduce it. Promotion extracts
 * turn-opening user messages verbatim and appends them to the durable
 * summary before the discards land, making preservation independent of
 * summarizer fidelity.
 *
 * The budget mirrors the summarizer's output cap: only the oldest asks fit
 * (the session goal has priority), and the newest content stays in the
 * protected context zone anyway, so promotion cannot defeat compaction.
 */

import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { estimateTokens } from "./compaction.ts";
import { truncateForSummary } from "./utils.ts";

/** Heading of the verbatim section appended to compaction summaries. */
export const PROMOTED_REQUESTS_HEADING = "## Preserved Requests";

/** Characters of text assumed per token when bounding a truncated request. */
const CHARS_PER_TOKEN = 4;

/** User content of an ask, whether plain string or content blocks. */
function requestText(message: AgentMessage): string {
  const content = (message as { content: string | Array<{ type: string; text?: string }> }).content;
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === "text" && block.text) parts.push(block.text);
  }
  return parts.join("\n");
}

/**
 * Format turn-opening user messages as a verbatim section, oldest first,
 * stopping when the token budget is spent. One message may be truncated at
 * the budget edge; its head and a truncation marker are kept. Returns ""
 * when there is nothing worth promoting.
 */
export function buildPromotedRequests(messages: AgentMessage[], maxTokens: number): string {
  const budget = Math.max(1, Math.floor(maxTokens));
  const preserved: string[] = [];
  let used = 0;

  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = requestText(message).trim();
    if (text.length === 0) continue;

    const tokens = estimateTokens(message);
    if (used + tokens <= budget) {
      preserved.push(text);
      used += tokens;
      continue;
    }
    const remaining = budget - used;
    if (remaining > 0) {
      preserved.push(truncateForSummary(text, remaining * CHARS_PER_TOKEN));
      used = budget;
    }
    break;
  }

  if (preserved.length === 0) return "";
  const body = preserved.map((text, i) => `### Request ${i + 1}\n${text}`).join("\n\n");
  return `\n\n${PROMOTED_REQUESTS_HEADING}\n\n${body}`;
}
