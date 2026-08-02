/**
 * sypi-core/subagents/stream — reading a child's `--mode json` stdout.
 *
 * A subagent child prints one JSON session event per line, so the parent learns
 * what it is doing for free: no extra tokens, no second channel. Each
 * `message_end` assistant event carries `content: (TextContent | ThinkingContent
 * | ToolCall)[]`, and these turn that into readable activity lines and the final
 * answer. Everything here is UNTRUSTED input — Typebox-gated, never throwing;
 * an unknown block type is skipped rather than rejecting the whole line.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
const AssistantEnvelope = Type.Object({
  type: Type.Literal("message_end"),
  message: Type.Object({
    role: Type.Literal("assistant"),
    content: Type.Array(Type.Unknown()),
  }),
});

/** Extract assistant text from one untrusted JSON-mode event line. */
export function extractAssistantText(line: string): string | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!Check(AssistantEnvelope, parsed)) return undefined;
  const parts: string[] = [];
  for (const block of parsed.message.content) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record["type"] !== "text") continue;
    const text = record["text"];
    if (typeof text === "string" && text.trim() !== "") parts.push(text);
  }
  const joined = parts.join("\n").trim();
  return joined === "" ? undefined : joined;
}

// The final answer is the same assistant event whoever spawned the child, so
// the reader lives in one module and both callers share it.

/** nf-fa chevron-right (U+F054) — the tail's tool-action bullet. Load-bearing
 *  between the two sides: {@link extractTailLines} writes it and the manager
 *  counts tool calls by it, so the two must agree byte for byte. */
export const TAIL_BULLET = "";

/** Longest single tail/task line kept; a render clamp trims further. */
const MAX_LINE = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Flatten whitespace, trim, and cap so a tail line stays one readable row. */
export function collapse(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_LINE ? `${flat.slice(0, MAX_LINE - 1)}…` : flat;
}

/** First non-empty string argument that names what a tool acted on. */
function toolTarget(args: unknown): string {
  if (!isRecord(args)) return "";
  for (const key of ["path", "file", "command", "pattern", "query", "url"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim() !== "") return collapse(value);
  }
  return "";
}

/** A child `message_end` assistant envelope — content validated loosely so an
 *  unknown block type (thinking, images) is skipped, never rejecting the line. */
const TailEnvelope = Type.Object({
  type: Type.Literal("message_end"),
  message: Type.Object({
    role: Type.Literal("assistant"),
    content: Type.Array(Type.Unknown()),
  }),
});

/**
 * Parse one child JSON-mode stdout line into readable activity lines: a bullet +
 * name + target per tool call, and the assistant's text. `[]` for the session
 * header, non-assistant events, and malformed lines.
 */
export function extractTailLines(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!Check(TailEnvelope, parsed)) return [];
  const out: string[] = [];
  for (const block of parsed.message.content) {
    if (!isRecord(block)) continue;
    const kind = block["type"];
    if (kind === "toolCall") {
      const name = block["name"];
      if (typeof name !== "string" || name === "") continue;
      const target = toolTarget(block["arguments"]);
      out.push(target === "" ? `${TAIL_BULLET} ${name}` : `${TAIL_BULLET} ${name} ${target}`);
    } else if (kind === "text") {
      const text = block["text"];
      if (typeof text !== "string") continue;
      const oneLine = collapse(text);
      if (oneLine !== "") out.push(oneLine);
    }
  }
  return out;
}
