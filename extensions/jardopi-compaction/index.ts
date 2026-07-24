/**
 * Adaptive context management: threshold/emergency compaction behind a circuit
 * breaker, smart tool-output pruning (`prune.ts`), and templated summaries
 * (`summary.ts`).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  activeProfile,
  contextFillPercent,
  genericToolCard,
  isEnabled,
  readProfile,
  stateDir,
  toolCardRenderers,
} from "../../core/index.ts";
import { middleOut } from "../../core/bounder.ts";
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

/** Compact when used/contextWindow reaches this ratio (code-default fallback). */
export const COMPACT_THRESHOLD = 0.8;
/** Hard ceiling — force compaction even if one is already pending (code-default fallback). */
export const EMERGENCY_THRESHOLD = 0.95;
/** Max chars a single text tool-result block may occupy (code-default fallback). */
export const MAX_TOOL_RESULT_CHARS = 8000;
/**
 * Ordering resolution: jardopi-toolresult also hooks `tool_result` and hard-
 * truncates an oversized result, spilling the TRUE original to a recovery file
 * first. `tool_result` handlers chain in extension load order and toolresult
 * loads after this extension, so truncating here would hand it already-shortened
 * text to spill — the recovery file would preserve our truncation, not the
 * original. So our per-result fallback truncation defers entirely whenever
 * toolresult is live, and only fires as a safety net when it is not.
 *
 * Live means installed alongside us AND enabled by the active profile's
 * extension gate — a path-and-name contract, never an import (L1 holds: delete
 * that directory or gate it off and the fallback below re-enables itself).
 * It replaces an older check for an `unfold` tool in `pi.getActiveTools()`:
 * toolresult now registers zero tools, and its truncation note only lands after
 * this hook has already run, so neither a tool name nor a per-result marker can
 * see it.
 */
export const TOOLRESULT_EXTENSION = "jardopi-toolresult";
const TOOLRESULT_INDEX = fileURLToPath(
  new URL(`../${TOOLRESULT_EXTENSION}/index.ts`, import.meta.url),
);
/** ≥ this many attempts inside the window trips the breaker (code-default fallback). */
const BREAKER_MAX_ATTEMPTS = 3;
const BREAKER_WINDOW_MS = 120_000;

/** Default summarize-from-here instructions for auto compactions. */
const COMPACT_INSTRUCTIONS =
  "Preserve the current goal, recent decisions, file paths, and unfinished work; " +
  "summarize older exchanges tersely.";

/** Fill percent at which the model gets ONE self-compact nudge (below the auto cut). */
export const NUDGE_PERCENT = 85;
/** The session-entry customType of the one-time self-compact nudge (L1 contract). */
export const NUDGE_TYPE = "jardopi.compaction.nudge";
/**
 * The nudge body injected once into model context (never repeated per-N%).
 * Advisory framing: compacting is *recommended, not required* at this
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
 * `invalid` so the caller can surface a startup diagnostic.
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

export function shouldCompact(tokens: number, contextWindow: number, threshold: number): boolean {
  if (contextWindow <= 0) return false;
  return tokens / contextWindow >= threshold;
}

export function summarizeFromHere(
  ctx: Pick<ExtensionContext, "compact">,
  customInstructions?: string,
): void {
  ctx.compact(customInstructions === undefined ? {} : { customInstructions });
}

/**
 * Deterministic sliding-window circuit breaker. Callers pass timestamps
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

/**
 * Pure middle-out truncation: keep head + tail around a marker. Delegates
 * to core's `middleOut`; the marker text is pinned here because
 * jardopi-context parses the `[N chars truncated]` shape to tally saved tokens.
 */
export function truncateToolResult(text: string, max: number): string {
  return middleOut(text, max, {
    sizeMarker: (removed) => `…[${removed} chars truncated]…`,
  }).text;
}

export default function (pi: ExtensionAPI): void {
  const compaction = readProfile(activeProfile())?.compaction;
  const autoCompactEnabled = compaction?.autoCompact ?? AUTO_COMPACT_ENABLED;
  const truncateEnabled = compaction?.truncateToolResults ?? TRUNCATE_TOOL_RESULTS_ENABLED;
  const compactThreshold = compaction?.threshold ?? COMPACT_THRESHOLD;
  const emergencyThreshold = compaction?.emergencyThreshold ?? EMERGENCY_THRESHOLD;
  const maxToolResultChars = compaction?.maxToolResultChars ?? MAX_TOOL_RESULT_CHARS;
  const segmentsEnabled = compaction?.segments ?? false;
  const breaker = new CircuitBreaker(
    compaction?.breakerMaxAttempts ?? BREAKER_MAX_ATTEMPTS,
    compaction?.breakerWindowMs ?? BREAKER_WINDOW_MS,
  );
  /** True between our compact() call and the next session_compact event. */
  let compactionPending = false;
  /** Whether the one-time ~85% nudge has already fired this fill cycle. */
  let nudged = false;
  /** Per-model rule engine, loaded on session_start; empty until then. */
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

  pi.registerTool({
    ...toolCardRenderers("compact", genericToolCard()),
    name: "compact",
    label: "Compact",
    description:
      "Summarize the conversation-so-far and free context. Call at a natural stopping " +
      "point (between tasks, after a step) when the context-fill % runs high — you pick " +
      "the boundary, so nothing in-flight is clipped mid-task.",
    parameters: COMPACT_TOOL_PARAMS,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      // Model-supplied guidance wins as-is; otherwise fold in the fixed schema
      // so a self-compaction still carries the load-bearing fields.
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
    // The auto cut point is the per-model rule (first-match:
    // exact > regex > version), falling back to the profile/code threshold; the
    // ~85% nudge fires once BELOW that cut. Nested so its early returns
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
      // In segments mode, persist the pre-compaction transcript to global
      // state and carry the segment file pointers into the summary instructions.
      // The base is the templated schema so load-bearing fields survive.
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

    // Smart-pruning: drop STALE tool-output spew (aggregate-gated, last two
    // turns + skill/goal/memory protected) and hand the pruned list back to Pi.
    // Gated by the shared tool-output switch (`truncateToolResults`).
    if (!truncateEnabled || event.messages.length === 0) return undefined;
    const pruned = pruneToolOutput(event.messages, DEFAULT_PRUNE_OPTIONS);
    return pruned.changed ? { messages: pruned.messages } : undefined;
  });

  pi.on("session_compact", () => {
    compactionPending = false;
  });

  // Per-result FALLBACK: trim a single huge text block before it lands in
  // context. This defers ENTIRELY to jardopi-toolresult when it's live — that
  // extension hard-truncates an oversized result and spills the true original to
  // a recovery file FIRST, so truncating here would leave it spilling our
  // truncation instead (an ordering bug). It only fires as a safety net when
  // toolresult is absent; the primary mechanism is now the aggregate
  // smart-prune in the context hook.
  pi.on("tool_result", (event) => {
    if (!truncateEnabled) return undefined;
    if (toolresultActive()) return undefined;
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
 * Is jardopi-toolresult live? Installed next to us on disk and enabled by the
 * active profile's gate. Any read failure reads as "not live", so the fallback
 * truncation still runs.
 */
export function toolresultActive(): boolean {
  try {
    return existsSync(TOOLRESULT_INDEX) && isEnabled(TOOLRESULT_EXTENSION);
  } catch {
    return false;
  }
}
