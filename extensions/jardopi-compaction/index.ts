/**
 * jardopi-compaction — adaptive context management (PLAN ext #11, C1a/b/c/f/h).
 *
 * No tool. One shared compaction path behind config flags: a threshold trigger
 * (C1a) that calls `ctx.compact({ customInstructions })` (C1b), an emergency
 * ceiling that fires even mid-compaction (C1c), a circuit breaker that stops
 * compaction loops (C1f), and tool-result truncation that trims huge outputs
 * before they hit the context (C1h). C1d/e/g deferred.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { activeProfile, readProfile } from "../../core/index.ts";

/** Component flags — the pieces share the compaction path, so they live here. Code-default fallbacks. */
const AUTO_COMPACT_ENABLED: boolean = true;
const TRUNCATE_TOOL_RESULTS_ENABLED: boolean = true;

/** C1a: compact when used/contextWindow reaches this ratio (code-default fallback). */
export const COMPACT_THRESHOLD = 0.8;
/** C1c: hard ceiling — force compaction even if one is already pending (code-default fallback). */
export const EMERGENCY_THRESHOLD = 0.95;
/** C1h: max chars a single text tool-result block may occupy (code-default fallback). */
export const MAX_TOOL_RESULT_CHARS = 8000;
/** C1f: ≥ this many attempts inside the window trips the breaker (code-default fallback). */
const BREAKER_MAX_ATTEMPTS = 3;
const BREAKER_WINDOW_MS = 120_000;

/** C1b: default summarize-from-here instructions for auto compactions. */
const COMPACT_INSTRUCTIONS =
  "Preserve the current goal, recent decisions, file paths, and unfinished work; " +
  "summarize older exchanges tersely.";

/** C1a — pure threshold check. */
export function shouldCompact(tokens: number, contextWindow: number, threshold: number): boolean {
  if (contextWindow <= 0) return false;
  return tokens / contextWindow >= threshold;
}

/** C1b — the one compaction call site: summarize-from-here via customInstructions. */
export function summarizeFromHere(
  ctx: Pick<ExtensionContext, "compact">,
  customInstructions?: string,
): void {
  ctx.compact(customInstructions === undefined ? {} : { customInstructions });
}

/**
 * C1f — deterministic sliding-window circuit breaker. Callers pass timestamps
 * explicitly; the breaker trips when `maxAttempts` compactions land inside
 * `windowMs` (a compaction that shrank usage resets it via `reset()`).
 */
export class CircuitBreaker {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private attempts: number[] = [];

  constructor(maxAttempts: number = BREAKER_MAX_ATTEMPTS, windowMs: number = BREAKER_WINDOW_MS) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  record(now: number): void {
    this.attempts.push(now);
  }

  tripped(now: number): boolean {
    this.attempts = this.attempts.filter((t) => now - t <= this.windowMs);
    return this.attempts.length >= this.maxAttempts;
  }

  reset(): void {
    this.attempts = [];
  }
}

/** C1h — pure middle-out truncation: keep head + tail around a marker. */
export function truncateToolResult(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.ceil(max / 2);
  const tail = max - head;
  const removed = text.length - max;
  return `${text.slice(0, head)}\n…[${removed} chars truncated]…\n${text.slice(text.length - tail)}`;
}

export default function (pi: ExtensionAPI): void {
  const compaction = readProfile(activeProfile())?.compaction;
  const autoCompactEnabled = compaction?.autoCompact ?? AUTO_COMPACT_ENABLED;
  const truncateEnabled = compaction?.truncateToolResults ?? TRUNCATE_TOOL_RESULTS_ENABLED;
  const compactThreshold = compaction?.threshold ?? COMPACT_THRESHOLD;
  const emergencyThreshold = compaction?.emergencyThreshold ?? EMERGENCY_THRESHOLD;
  const maxToolResultChars = compaction?.maxToolResultChars ?? MAX_TOOL_RESULT_CHARS;
  const breaker = new CircuitBreaker(
    compaction?.breakerMaxAttempts ?? BREAKER_MAX_ATTEMPTS,
    compaction?.breakerWindowMs ?? BREAKER_WINDOW_MS,
  );
  /** True between our compact() call and the next session_compact event. */
  let compactionPending = false;

  // C1a/C1b/C1c/C1f — check usage before each LLM call.
  pi.on("context", (_event, ctx) => {
    if (!autoCompactEnabled) return;
    const usage = ctx.getContextUsage();
    if (usage === undefined || usage.tokens === null) return;
    if (!shouldCompact(usage.tokens, usage.contextWindow, compactThreshold)) {
      // Usage dropped back under the threshold — clean slate (C1f reset).
      breaker.reset();
      compactionPending = false;
      return;
    }
    const now = Date.now();
    if (breaker.tripped(now)) return;
    const emergency = shouldCompact(usage.tokens, usage.contextWindow, emergencyThreshold);
    if (compactionPending && !emergency) return;
    compactionPending = true;
    breaker.record(now);
    summarizeFromHere(ctx, COMPACT_INSTRUCTIONS);
  });

  pi.on("session_compact", () => {
    compactionPending = false;
  });

  // C1h — trim huge text tool outputs before they land in context.
  pi.on("tool_result", (event) => {
    if (!truncateEnabled) return undefined;
    let changed = false;
    const content = event.content.map((item) => {
      if (item.type !== "text" || item.text.length <= maxToolResultChars) return item;
      changed = true;
      return { ...item, text: truncateToolResult(item.text, maxToolResultChars) };
    });
    return changed ? { content } : undefined;
  });
}
