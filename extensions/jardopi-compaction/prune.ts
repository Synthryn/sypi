/**
 * jardopi-compaction — smart tool-output pruning (T-216, OpenCode model).
 *
 * The old per-result path blind-truncated EVERY text block over ~8000 chars —
 * mangling a fresh tool_result exactly like stale spew. This replaces that with
 * an aggregate, recency-aware prune that runs over the whole message list before
 * an LLM call. It fires ONLY when the total tool output in context exceeds a
 * ceiling AND enough of it sits outside the recent window; it never touches the
 * last N turns (still load-bearing), and it never touches skill / goal / memory
 * results (never spew). Pruned output is replaced by a one-line marker telling
 * the model to re-run the tool if it needs the detail again.
 *
 * Everything here is pure + host-call-free so it unit-tests without Pi; the
 * `context` hook adapts `event.messages` to it and returns the pruned list.
 */

/** Total tool output (chars) must exceed this before any pruning happens. */
export const PRUNE_AGGREGATE_THRESHOLD = 40_000;
/** …and at least this many prunable chars must exist, or it's not worth it. */
export const PRUNE_MIN_PRUNABLE = 20_000;
/** Tool results in the last N user-turns are protected (never pruned). */
export const PRUNE_PROTECT_TURNS = 2;

/** Tool names whose results are load-bearing and MUST survive pruning. */
export const PROTECTED_TOOL_PATTERN = /skill|memory|goal|recall|unfold/i;

/** Marker tag embedded in a pruned result — also the idempotency sentinel. */
const PRUNE_TAG = "pruned to save context";

/** The minimal message shape pruning needs: a role, optional toolName, content. */
export interface PrunableMessage {
  role: string;
  toolName?: string;
  content?: unknown;
}

/** Pruning knobs (all three are fixed requirements, exposed for tests). */
export interface PruneOptions {
  aggregateThreshold: number;
  minPrunable: number;
  protectTurns: number;
}

/** Code-default thresholds — the shape the `context` hook passes. */
export const DEFAULT_PRUNE_OPTIONS: PruneOptions = {
  aggregateThreshold: PRUNE_AGGREGATE_THRESHOLD,
  minPrunable: PRUNE_MIN_PRUNABLE,
  protectTurns: PRUNE_PROTECT_TURNS,
};

/** Outcome of a prune pass. `changed` is false when nothing was pruned. */
export interface PruneResult<T> {
  readonly messages: T[];
  readonly changed: boolean;
  readonly prunedCount: number;
  readonly freedChars: number;
}

/** The one-line replacement left in place of a pruned tool result. */
export function pruneMarker(toolName: string, removedChars: number): string {
  return (
    `[jardopi: ${removedChars} chars of earlier \`${toolName}\` output ${PRUNE_TAG} — ` +
    `re-run the tool if you need that detail again.]`
  );
}

/** True when text is already one of our prune markers (so we never re-prune it). */
export function isPrunedMarker(text: string): boolean {
  return text.startsWith("[jardopi:") && text.includes(PRUNE_TAG);
}

/** Normalize a message's content into a list of blocks (string → one text block). */
function contentBlocks(content: unknown): unknown[] {
  if (Array.isArray(content)) return content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return [];
}

/** The text of a block, or undefined for a non-text block (e.g. an image). */
function blockText(block: unknown): string | undefined {
  if (
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "text" &&
    typeof (block as { text?: unknown }).text === "string"
  ) {
    return (block as { text: string }).text;
  }
  return undefined;
}

/** Sum of text-block lengths in a tool result's content. */
function toolResultTextSize(content: unknown): number {
  let size = 0;
  for (const block of contentBlocks(content)) {
    const text = blockText(block);
    if (text !== undefined) size += text.length;
  }
  return size;
}

/** Whether this result already carries a prune marker (idempotency guard). */
function alreadyPruned(content: unknown): boolean {
  for (const block of contentBlocks(content)) {
    const text = blockText(block);
    if (text !== undefined && isPrunedMarker(text)) return true;
  }
  return false;
}

/** Is this tool's output load-bearing (skill / goal / memory) and thus protected? */
export function isProtectedTool(toolName: string | undefined): boolean {
  return toolName !== undefined && PROTECTED_TOOL_PATTERN.test(toolName);
}

/** Replace a result's text with the marker; keep any non-text (image) blocks. */
function prunedContent(content: unknown, toolName: string, removed: number): unknown[] {
  const images = contentBlocks(content).filter((block) => blockText(block) === undefined);
  return [{ type: "text", text: pruneMarker(toolName, removed) }, ...images];
}

/**
 * Prune stale tool output from `messages`. Returns the (possibly rewritten) list
 * plus how much was freed. No-op — `changed:false`, a copy of the input — unless
 * BOTH gates hold: aggregate tool output > `aggregateThreshold` AND prunable
 * chars ≥ `minPrunable`. Tool results in the last `protectTurns` user-turns, and
 * skill/goal/memory results anywhere, are never touched.
 */
export function pruneToolOutput<T extends PrunableMessage>(
  messages: readonly T[],
  options: PruneOptions = DEFAULT_PRUNE_OPTIONS,
): PruneResult<T> {
  const { aggregateThreshold, minPrunable, protectTurns } = options;

  // Turn boundaries are the real user prompts; the last `protectTurns` of them
  // fence off the recent window. Fewer than that → protect everything (too early
  // to prune), which `protectedFrom = 0` yields since no index is < 0.
  const userIndices: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === "user") userIndices.push(index);
  });
  const protectedFrom =
    userIndices.length >= protectTurns ? (userIndices[userIndices.length - protectTurns] ?? 0) : 0;

  let aggregate = 0;
  let prunable = 0;
  const eligible = new Set<number>();
  messages.forEach((message, index) => {
    if (message.role !== "toolResult") return;
    const size = toolResultTextSize(message.content);
    aggregate += size;
    if (alreadyPruned(message.content)) return;
    if (index >= protectedFrom) return;
    if (isProtectedTool(message.toolName)) return;
    if (size === 0) return;
    eligible.add(index);
    prunable += size;
  });

  if (aggregate <= aggregateThreshold || prunable < minPrunable) {
    return { messages: messages.slice(), changed: false, prunedCount: 0, freedChars: 0 };
  }

  let freedChars = 0;
  const out = messages.map((message, index) => {
    if (!eligible.has(index)) return message;
    const size = toolResultTextSize(message.content);
    freedChars += size;
    // Spread preserves every field; only `content` is replaced. This is sound,
    // but TS can't track a spread over a generic, so the result is re-asserted T.
    return {
      ...message,
      content: prunedContent(message.content, message.toolName ?? "tool", size),
    } as T;
  });
  return { messages: out, changed: true, prunedCount: eligible.size, freedChars };
}
