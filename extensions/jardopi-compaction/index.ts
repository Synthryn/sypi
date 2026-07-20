/**
 * jardopi-compaction — adaptive context management (PLAN ext #11, C1a/b/c/f/h).
 *
 * One shared compaction path behind config flags: a threshold trigger (C1a)
 * that calls `ctx.compact({ customInstructions })` (C1b), an emergency ceiling
 * that fires even mid-compaction (C1c), and a circuit breaker that stops
 * compaction loops (C1f). Tool output is kept in check two ways (C1h): the
 * `context` hook smart-prunes stale spew across the whole message list (T-216,
 * `prune.ts`), and a per-result fallback truncates a lone oversized block only
 * when jardopi-toolresult isn't handling it reversibly. Compaction summaries use
 * a fixed schema (T-216, `summary.ts`). C1d/e/g deferred.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { activeProfile, contextFillPercent, readProfile, stateDir } from "../../core/index.ts";
import { DEFAULT_PRUNE_OPTIONS, pruneToolOutput } from "./prune.ts";
import {
  type CompactionRulesFile,
  EMPTY_RULES,
  resolveCompactionRule,
  ruleTriggers,
  validateRulesFile,
} from "./rules.ts";
import { type SegmentMessage, withSegmentPointers } from "./segments.ts";
import { buildTemplatedInstructions } from "./summary.ts";

/** Component flags — the pieces share the compaction path, so they live here. Code-default fallbacks. */
const AUTO_COMPACT_ENABLED: boolean = true;
const TRUNCATE_TOOL_RESULTS_ENABLED: boolean = true;

/** C1a: compact when used/contextWindow reaches this ratio (code-default fallback). */
export const COMPACT_THRESHOLD = 0.8;
/** C1c: hard ceiling — force compaction even if one is already pending (code-default fallback). */
export const EMERGENCY_THRESHOLD = 0.95;
/** C1h: max chars a single text tool-result block may occupy (code-default fallback). */
export const MAX_TOOL_RESULT_CHARS = 8000;
/**
 * T-216 ordering resolution: jardopi-toolresult (T-213) registers this tool as
 * its reversible-restore surface. When it's active, toolresult owns oversized
 * single-result handling (it stashes the TRUE original FIRST), so our per-result
 * fallback truncation defers entirely — it must never shorten a block before
 * toolresult can stash it. Detection is by tool name (feature-detect, not an
 * import: L1 independence holds).
 */
export const TOOLRESULT_SENTINEL_TOOL = "unfold";
/** C1f: ≥ this many attempts inside the window trips the breaker (code-default fallback). */
const BREAKER_MAX_ATTEMPTS = 3;
const BREAKER_WINDOW_MS = 120_000;

/** C1b: default summarize-from-here instructions for auto compactions. */
const COMPACT_INSTRUCTIONS =
  "Preserve the current goal, recent decisions, file paths, and unfinished work; " +
  "summarize older exchanges tersely.";

/** T-190: fill percent at which the model gets ONE self-compact nudge (below the auto cut). */
export const NUDGE_PERCENT = 85;
/** The session-entry customType of the one-time self-compact nudge (L1 contract). */
export const NUDGE_TYPE = "jardopi.compaction.nudge";
/**
 * The nudge body injected once into model context (never repeated per-N%).
 * Advisory framing (T-216): compacting is *recommended, not required* at this
 * fill — it's the model's call based on the task, never forced.
 */
const NUDGE_TEXT =
  "Context is ~85% full. Compacting now is recommended but not required — it's " +
  "your call based on where the task stands. At a natural stopping point (between " +
  'tasks, after a step) call `compact` (op:"request_condensation") to ' +
  "summarize-from-here so nothing in-flight is clipped. Ignore this if you're " +
  "mid-task; a hard backstop compacts automatically if it fills further.";

/** Where the per-model rule engine reads its config (L3: `jardopi/compaction.json`). */
function rulesFilePath(): string {
  return join(stateDir("."), "compaction.json");
}

/** Seed an empty `compaction.json` (write-if-absent; a hand-edit is never clobbered). */
function seedRulesFile(): void {
  const path = rulesFilePath();
  if (!existsSync(path)) writeFileSync(path, `${JSON.stringify(EMPTY_RULES, null, 2)}\n`);
}

/**
 * Load + validate the whole rule file. A missing file is the safe default (no
 * rules); a present-but-malformed file also falls back to no rules and flags
 * `invalid` so the caller can surface a startup diagnostic (Part 1.5 §5).
 */
export function loadCompactionRules(): { file: CompactionRulesFile; invalid: boolean } {
  const path = rulesFilePath();
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return { file: EMPTY_RULES, invalid: false };
  }
  try {
    const validated = validateRulesFile(JSON.parse(raw));
    if (validated !== undefined) return { file: validated, invalid: false };
  } catch {
    // present but unparseable — fall through to the safe default + diagnostic
  }
  return { file: EMPTY_RULES, invalid: true };
}

/**
 * The self-compact tool the model triggers at a natural boundary (T-190). Two
 * ops (T-216): `now` compacts immediately; `request_condensation` is the model
 * signalling it judges this a good moment to condense — same summarize-from-here
 * effect, framed as advisory ("your call"), which pairs with the ~85% nudge.
 */
const COMPACT_TOOL_PARAMS = Type.Object({
  op: Type.Union([Type.Literal("now"), Type.Literal("request_condensation")], {
    description:
      '"now": compact immediately. "request_condensation": signal you judge it a ' +
      "good moment to condense — same effect, your call based on the task.",
  }),
  instructions: Type.Optional(
    Type.String({ description: "Optional custom guidance for what the summary must keep." }),
  ),
});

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
  /** T-201: segments recovery mode — persist per-segment markdown + summary pointers. */
  const segmentsEnabled = compaction?.segments ?? false;
  const breaker = new CircuitBreaker(
    compaction?.breakerMaxAttempts ?? BREAKER_MAX_ATTEMPTS,
    compaction?.breakerWindowMs ?? BREAKER_WINDOW_MS,
  );
  /** True between our compact() call and the next session_compact event. */
  let compactionPending = false;
  /** T-190: whether the one-time ~85% nudge has already fired this fill cycle. */
  let nudged = false;
  /** Per-model rule engine (T-190), loaded on session_start; empty until then. */
  let rules: CompactionRulesFile = loadCompactionRules().file;

  pi.on("session_start", (_event, ctx) => {
    seedRulesFile();
    const loaded = loadCompactionRules();
    rules = loaded.file;
    if (loaded.invalid) {
      ctx.ui.notify(
        "jardopi-compaction: compaction.json is malformed — using no per-model rules",
        "warning",
      );
    }
  });

  // T-190: the model self-triggers a summarize-from-here at its own boundary.
  pi.registerTool({
    name: "compact",
    label: "Compact",
    description:
      "Summarize the conversation-so-far and free context. Call at a natural stopping " +
      "point (between tasks, after a step) when the context-fill % runs high — you pick " +
      "the boundary, so nothing in-flight is clipped mid-task.",
    parameters: COMPACT_TOOL_PARAMS,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      // Model-supplied guidance wins as-is; otherwise fold in the fixed schema
      // (T-216) so a self-compaction still carries the load-bearing fields.
      const custom =
        params.instructions !== undefined && params.instructions.trim() !== ""
          ? params.instructions.trim()
          : buildTemplatedInstructions(COMPACT_INSTRUCTIONS);
      compactionPending = true;
      nudged = false;
      summarizeFromHere(ctx, custom);
      const text =
        params.op === "request_condensation" ? "condensation requested" : "compaction started";
      return { content: [{ type: "text", text }], details: undefined };
    },
  });

  // Before each LLM call: run the auto-compaction decision (side effects only),
  // then smart-prune stale tool output and hand the pruned message list back.
  pi.on("context", (event, ctx) => {
    // C1a/C1b/C1c/C1f — the auto cut point is the per-model rule (first-match:
    // exact > regex > version), falling back to the profile/code threshold; the
    // ~85% nudge (T-190) fires once BELOW that cut. Nested so its early returns
    // don't short-circuit the pruning pass below.
    const maybeAutoCompact = (): void => {
      if (!autoCompactEnabled) return;
      const usage = ctx.getContextUsage();
      if (usage === undefined || usage.tokens === null) return;
      const rule = resolveCompactionRule(rules.rules, ctx.model?.id ?? "");
      const triggers = ruleTriggers(usage.tokens, usage.contextWindow, rule, compactThreshold);
      if (!triggers) {
        // Below the auto cut. Fire ONE late-zone nudge (~85%), reset once fill
        // drops back under the zone so a later re-fill can nudge again.
        const percent = contextFillPercent(usage) ?? 0;
        if (percent < NUDGE_PERCENT) {
          nudged = false;
        } else if (!nudged && !compactionPending) {
          nudged = true;
          pi.sendMessage({
            customType: NUDGE_TYPE,
            content: NUDGE_TEXT,
            display: false,
            details: undefined,
          });
        }
        breaker.reset();
        compactionPending = false;
        return;
      }
      // At/over the auto cut — the hard backstop path. Allow a fresh nudge after.
      nudged = false;
      const now = Date.now();
      if (breaker.tripped(now)) return;
      const emergency = shouldCompact(usage.tokens, usage.contextWindow, emergencyThreshold);
      if (compactionPending && !emergency) return;
      compactionPending = true;
      breaker.record(now);
      // T-201: in segments mode, persist the pre-compaction transcript to global
      // state and carry the segment file pointers into the summary instructions.
      // T-216: the base is the templated schema so load-bearing fields survive.
      const segMessages: SegmentMessage[] = event.messages.map((message) => {
        const role = (message as { role?: unknown }).role;
        return {
          role: typeof role === "string" ? role : "message",
          content: (message as { content?: unknown }).content,
        };
      });
      const instructions = withSegmentPointers(
        buildTemplatedInstructions(COMPACT_INSTRUCTIONS),
        segmentsEnabled,
        ctx.sessionManager.getSessionFile() ?? "",
        segMessages,
      );
      summarizeFromHere(ctx, instructions);
    };

    maybeAutoCompact();

    // T-216 smart-pruning: drop STALE tool-output spew (aggregate-gated, last two
    // turns + skill/goal/memory protected) and hand the pruned list back to Pi.
    // Gated by the shared tool-output switch (`truncateToolResults`).
    if (!truncateEnabled || event.messages.length === 0) return undefined;
    const pruned = pruneToolOutput(event.messages, DEFAULT_PRUNE_OPTIONS);
    return pruned.changed ? { messages: pruned.messages } : undefined;
  });

  pi.on("session_compact", () => {
    compactionPending = false;
  });

  // C1h — per-result FALLBACK: trim a single huge text block before it lands in
  // context. T-216: this defers ENTIRELY to jardopi-toolresult when it's active —
  // that extension shortens oversized results reversibly (it stashes the true
  // original FIRST), so truncating here would irreversibly clobber what it stashes
  // (an ordering bug). It only fires as a safety net when toolresult is absent;
  // the primary mechanism is now the aggregate smart-prune in the context hook.
  pi.on("tool_result", (event) => {
    if (!truncateEnabled) return undefined;
    if (toolresultActive(pi)) return undefined;
    let changed = false;
    const content = event.content.map((item) => {
      if (item.type !== "text" || item.text.length <= maxToolResultChars) return item;
      changed = true;
      return { ...item, text: truncateToolResult(item.text, maxToolResultChars) };
    });
    return changed ? { content } : undefined;
  });
}

/**
 * Is jardopi-toolresult live in this session? Detected by its reversible-restore
 * tool (`unfold`) being active — a name check, not an import (L1). Feature-detect
 * defensively (host-version drift): a missing/throwing `getActiveTools` reads as
 * "not active", so the fallback truncation still runs.
 */
function toolresultActive(pi: ExtensionAPI): boolean {
  if (typeof pi.getActiveTools !== "function") return false;
  try {
    return pi.getActiveTools().includes(TOOLRESULT_SENTINEL_TOOL);
  } catch {
    return false;
  }
}
