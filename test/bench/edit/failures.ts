/**
 * What a failed call actually was: the arguments as sent, the rejection
 * verbatim, and the assistant text and reasoning just before it. A count cannot
 * separate malformed arguments from a schema rejection from a model that could
 * not do the task, and the fat-union question turns on that separation. The
 * bounds below and the reasoning behind them are in the README.
 */

const MAX_ARGS_CHARS = 1500;
const MAX_ERROR_CHARS = 800;
const MAX_CONTEXT_LINES = 12;
const MAX_CONTEXT_CHARS = 800;

/** Kept per case. `failedCalls` still counts every one, so no total is lost. */
export const MAX_RECORDED_FAILURES = 10;

/** Why one call was rejected, kept only for calls that were. */
export interface CallFailure {
  /** The arguments as sent, before validation - which is where a malformed call dies. */
  args: string;
  /** The rejection verbatim: a validation message, a tool error, or a wrapped throw. */
  error: string;
  /** Assistant text and reasoning immediately before the call; empty when there was none. */
  context: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function clipHead(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n... +${text.length - limit} chars`;
}

function clipTail(text: string, limit: number): string {
  return text.length <= limit ? text : `... +${text.length - limit} chars\n${text.slice(-limit)}`;
}

function stringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // Tool arguments arrive as decoded JSON, so a cycle should be impossible;
    // losing the whole record to one if it is not would defeat the point.
    return String(value);
  }
}

/**
 * The arguments the model sent, not the ones a tool received: these come off
 * `tool_execution_start`, which fires before validation, so a call that never
 * reached a tool is still recorded as the model formed it.
 */
export function serializeArgs(args: unknown): string {
  return args === undefined ? "" : clipHead(stringify(args), MAX_ARGS_CHARS);
}

function textOf(block: unknown): string | undefined {
  if (!isRecord(block)) return undefined;
  const text = block["text"];
  if (block["type"] === "text" && typeof text === "string") return text;
  const thinking = block["thinking"];
  if (block["type"] === "thinking" && typeof thinking === "string") return thinking;
  return undefined;
}

function joinText(blocks: readonly unknown[]): string {
  return blocks
    .map(textOf)
    .filter((part): part is string => part !== undefined)
    .join("\n");
}

/**
 * Argument validation, a tool's own error and an exception the loop wrapped all
 * arrive the same way - text content on a result flagged `isError` - so one
 * reader covers every rejection path.
 */
export function errorText(result: unknown): string {
  const content = isRecord(result) ? result["content"] : undefined;
  const text = Array.isArray(content) ? joinText(content) : "";
  return clipHead(text.trim() === "" ? stringify(result) : text, MAX_ERROR_CHARS);
}

/**
 * Read off the assistant message the call came from, cut at the call itself:
 * blocks after it belong to a sibling call in the same message.
 */
export function precedingText(message: unknown, toolCallId: string): string {
  const content = isRecord(message) ? message["content"] : undefined;
  if (!Array.isArray(content)) return "";
  const index = content.findIndex(
    (block) => isRecord(block) && block["type"] === "toolCall" && block["id"] === toolCallId,
  );
  const lines = joinText(index === -1 ? content : content.slice(0, index))
    .split("\n")
    .filter((line) => line.trim() !== "");
  return clipTail(lines.slice(-MAX_CONTEXT_LINES).join("\n"), MAX_CONTEXT_CHARS);
}
