import type { ConversationRecord, ConversationRequestCut } from "../storage/conversation.ts";
import { userImages } from "../sessions/image-parts.ts";
import { isObject } from "./request-records.ts";

/** What snapcompact would draw: a prior text checkpoint, then each removed record, with attached images left out. */
export function snapSource(
  cut: ConversationRequestCut,
  removed: readonly ConversationRecord[],
): string {
  const prior = cut.checkpoint;
  const lines =
    prior === undefined || prior.plan.method === "snapcompact"
      ? []
      : [`PRIOR SUMMARY: ${prior.text}`];
  for (const record of removed) {
    const content = record.content;
    const raw = isObject(content) ? content["text"] : undefined;
    const text = typeof raw === "string" ? (userImages(raw)?.text ?? raw) : JSON.stringify(content);
    lines.push(
      `${record.kind === "user-message" ? "USER" : record.kind === "assistant-message" ? "ASSISTANT" : "TOOL RESULT"}: ${text}`,
    );
  }
  return lines.join("\n");
}

/** Heads the user prompts a summary or truncation keeps verbatim; the prompts follow as one JSON line. */
const PROMPTS_MARK = "\n\n[User prompts from the compacted history, verbatim, oldest first";
/** The most bytes of kept prompts, and the stored bound of a non-snapcompact checkpoint. */
const RETAINED_PROMPT_BYTES = 16_000;
/** Why a turn stopped when compaction could not get the conversation under its record limit. */
export const RECORD_LIMIT_BLOCKED =
  "The conversation is at its record limit. Hand off or fork; compacting again will not help.";
/** Why a turn stopped when the person declined the compaction the record limit asked for. */
export const RECORD_LIMIT_DECLINED =
  "The conversation is at its record limit and compaction was declined. Run /compact to go on.";
export const RECORD_LIMIT_REASONS: ReadonlySet<string> = new Set([
  RECORD_LIMIT_BLOCKED,
  RECORD_LIMIT_DECLINED,
]);
const CHECKPOINT_TEXT_BYTES = 65_536;

/** A checkpoint's text without its kept prompts, and those prompts. */
export function splitPrompts(text: string): { text: string; prompts: string[] } {
  const at = text.lastIndexOf(PROMPTS_MARK);
  if (at < 0) return { text, prompts: [] };
  try {
    const parsed: unknown = JSON.parse(text.slice(text.indexOf("]\n", at) + 2));
    if (Array.isArray(parsed) && parsed.every((prompt) => typeof prompt === "string"))
      return { text: text.slice(0, at), prompts: parsed };
  } catch {
    // Text that only looks like the mark stays as it is.
  }
  return { text, prompts: [] };
}

const jsonBytes = (prompt: string): number => Buffer.byteLength(JSON.stringify(prompt));

/** `text` with the newest user prompts (prior kept ones, then the removed records') that fit the budget, cutting the oldest kept one short. */
export function withPrompts(
  text: string,
  prior: readonly string[],
  removed: readonly ConversationRecord[],
): string {
  const all = [...prior];
  for (const record of removed) {
    const raw = isObject(record.content) ? record.content["text"] : undefined;
    const prompt = typeof raw === "string" ? (userImages(raw)?.text ?? raw).trim() : "";
    if (record.kind === "user-message" && prompt !== "") all.push(prompt);
  }
  let room = Math.min(
    RETAINED_PROMPT_BYTES,
    CHECKPOINT_TEXT_BYTES - Buffer.byteLength(text) - Buffer.byteLength(PROMPTS_MARK) - 64,
  );
  const kept: string[] = [];
  let cut = false;
  for (let at = all.length - 1; at >= 0 && room > 2; at--) {
    let prompt = all[at] as string;
    if (jsonBytes(prompt) > room) {
      cut = true;
      while (prompt !== "" && jsonBytes(prompt) > room)
        prompt = prompt
          .slice(0, Math.floor((prompt.length * room) / jsonBytes(prompt)) - 1)
          .replace(/[\uD800-\uDBFF]$/u, "");
      if (prompt !== "") kept.push(prompt);
      break;
    }
    kept.push(prompt);
    room -= jsonBytes(prompt) + 1;
  }
  if (kept.length < all.length) cut = true;
  if (kept.length === 0) return text;
  return `${text}${PROMPTS_MARK}${cut ? "; older prompts cut to fit" : ""}]\n${JSON.stringify(kept.toReversed())}`;
}

export function recordText(cut: ConversationRequestCut, sequences: ReadonlySet<string>): string {
  return JSON.stringify(
    cut.records
      .filter((record) => sequences.has(record.sequence))
      .map((record) => ({
        sourceSequence: record.sequence,
        kind: record.kind,
        content: record.content,
      })),
  );
}
export function historyKey(provider: string): "input" | "contents" | "messages" {
  return provider === "responses" || provider === "xai-responses" || provider === "azure-responses"
    ? "input"
    : provider === "generate-content"
      ? "contents"
      : "messages";
}

/** The turn's failure when the record limit, not the request, is what stopped it. */
export function recordLimitFailure(status: string, reason: string | undefined) {
  return status === "context-unavailable" && reason && RECORD_LIMIT_REASONS.has(reason)
    ? { rejection: status, detail: reason }
    : undefined;
}
