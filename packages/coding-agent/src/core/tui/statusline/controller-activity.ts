import { activityMessage } from "../../../extension-api.ts";
import { WORKING_MAX_COLUMNS } from "./statusline-state.ts";

/** Cumulative output-token count from a (possibly streaming) assistant message. */
export function messageOutput(message: unknown): number | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const usage = (message as Record<string, unknown>)["usage"];
  if (typeof usage !== "object" || usage === null) return undefined;
  const output = (usage as Record<string, unknown>)["output"];
  return typeof output === "number" ? output : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Describe the observable phase of a streamed assistant message. */
export function assistantWorkingPhase(message: unknown): string | undefined {
  if (!isRecord(message) || message["role"] !== "assistant") return undefined;
  const content = message["content"];
  if (!Array.isArray(content)) return undefined;

  let toolName: string | undefined;
  let hasThinking = false;
  let hasText = false;
  for (const block of content) {
    if (!isRecord(block)) continue;
    const type = block["type"];
    if (type === "toolCall") {
      const name = block["name"];
      if (typeof name === "string" && name.trim() !== "") toolName = name.trim();
    } else if (type === "thinking") {
      const thinking = block["thinking"];
      if (typeof thinking === "string" && thinking.trim() !== "") hasThinking = true;
    } else if (type === "text") {
      const text = block["text"];
      if (typeof text === "string" && text.trim() !== "") hasText = true;
    }
  }

  if (toolName !== undefined) {
    const detail = activityMessage(
      { verb: "preparing", subject: toolName },
      Math.max(1, WORKING_MAX_COLUMNS - 11),
    );
    return `thinking · ${detail}`;
  }
  if (hasThinking) return "thinking · receiving reasoning";
  if (hasText) return "thinking · receiving response";
  return undefined;
}
