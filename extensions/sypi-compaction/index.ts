/**
 * The context-management pieces the host does not carry: a model-facing
 * self-compaction tool, one advisory nudge as the window fills, recency-aware
 * pruning of stale tool output (`prune.ts`), and segment recovery files that
 * keep the raw transcript re-readable after a summary replaces it
 * (`segments.ts`).
 *
 * Deciding *when* to compact is the host's; this extension only seeds and
 * diagnoses the per-model rule file the host reads.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CORE_TOOL_RESULT_POLICY_ACTIVE,
  EMPTY_RULES,
  type ExtensionAPI,
  type ExtensionContext,
  readCompactionCut,
  readCompactionRules,
} from "@synthryn/sypi-coding-agent";
import { Type } from "typebox";
import { resolveProfile } from "../../core/profile.ts";
import { agentDir, stateDir } from "../../core/paths.ts";
import { contextFillPercent } from "../../core/context-fill.ts";
import { genericToolCard, toolCardRenderers } from "../../core/toolcard.ts";
import { middleOut } from "../../core/bounder.ts";
import { DEFAULT_PRUNE_OPTIONS, pruneToolOutput } from "./prune.ts";
import {
  formatPointers,
  type SegmentMessage,
  sessionIdFromFile,
  writeSegments,
} from "./segments.ts";

/** Whether stale and oversized tool output is pruned (code-default fallback). */
const TRUNCATE_TOOL_RESULTS_ENABLED: boolean = true;

/** Max chars a single text tool-result block may occupy (code-default fallback). */
export const MAX_TOOL_RESULT_CHARS = 8000;
/**
 * Ordering resolution: sypi-toolresult also hooks `tool_result` and hard-
 * truncates an oversized result, spilling the TRUE original to a recovery file
 * first. `tool_result` handlers chain in extension load order and toolresult
 * loads after this extension, so truncating here would hand it already-shortened
 * text to spill — the recovery file would preserve our truncation, not the
 * original. So our per-result fallback truncation defers entirely whenever
 * toolresult is live, and only fires as a safety net when it is not.
 *
 * The packaged session policy runs after extension hooks and owns the final
 * hard bound, so the fallback defers when that policy is present.
 */
export const TOOLRESULT_EXTENSION = "sypi-toolresult";

/** Fill percent at which the model gets ONE self-compact nudge (below the auto cut). */
export const NUDGE_PERCENT = 85;
/** The session-entry customType of the one-time self-compact nudge. */
export const NUDGE_TYPE = "sypi.compaction.nudge";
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

/** The session-entry customType of the post-compaction segment pointer block. */
export const SEGMENTS_TYPE = "sypi.compaction.segments";

/** Where the per-model rule engine reads its config: `sypi/compaction.json`. */
function rulesFilePath(): string {
  return join(stateDir("."), "compaction.json");
}

/** Seed an empty `compaction.json` (write-if-absent; a hand-edit is never clobbered). */
function seedRulesFile(): void {
  const path = rulesFilePath();
  if (!existsSync(path)) writeFileSync(path, `${JSON.stringify(EMPTY_RULES, null, 2)}\n`);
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

export function summarizeFromHere(
  ctx: Pick<ExtensionContext, "compact">,
  customInstructions?: string,
): void {
  ctx.compact(customInstructions === undefined ? {} : { customInstructions });
}

/**
 * Pure middle-out truncation: keep head + tail around a marker. Delegates
 * to core's `middleOut`; the marker text is pinned here because
 * sypi-context parses the `[N chars truncated]` shape to tally saved tokens.
 */
export function truncateToolResult(text: string, max: number): string {
  return middleOut(text, max, {
    sizeMarker: (removed) => `…[${removed} chars truncated]…`,
  }).text;
}

/**
 * Fill percent at which the host compacts, so the nudge can stay below it. 100
 * when the cut cannot be sized, which suppresses nothing the host would not
 * have compacted first anyway.
 */
export function cutPercent(
  contextWindow: number,
  modelId: string,
  cwd: string,
  projectTrusted: boolean,
): number {
  const cut = readCompactionCut(cwd, agentDir(), projectTrusted).cutTokens(contextWindow, modelId);
  if (cut === undefined || contextWindow <= 0) return 100;
  return (cut / contextWindow) * 100;
}

export default function (pi: ExtensionAPI): void {
  /** True between a compaction starting and the entry landing, so the nudge holds. */
  let compactionPending = false;
  /** Whether the one-time nudge has already fired this fill cycle. */
  let nudged = false;
  /** Segment paths written for the compaction currently in flight. */
  let pendingSegments: string[] = [];

  pi.on("session_start", (_event, ctx) => {
    seedRulesFile();
    if (readCompactionRules(agentDir()).invalid) {
      ctx.ui.notify(
        "sypi-compaction: compaction.json is malformed — using no per-model rules",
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
      compactionPending = true;
      nudged = false;
      const instructions = params.instructions?.trim();
      summarizeFromHere(ctx, instructions === "" ? undefined : instructions);
      const text =
        params.op === "request_condensation" ? "condensation requested" : "compaction started";
      return { content: [{ type: "text", text }], details: undefined };
    },
  });

  // Before each LLM call: nudge once in the zone below the host's cut, then
  // smart-prune stale tool output and hand the pruned message list back.
  pi.on("context", (event, ctx) => {
    const compaction = resolveProfile(ctx.cwd, ctx.isProjectTrusted())?.compaction;
    const truncateEnabled = compaction?.truncateToolResults ?? TRUNCATE_TOOL_RESULTS_ENABLED;
    const usage = ctx.getContextUsage();
    if (usage !== undefined && usage.tokens !== null) {
      const percent = contextFillPercent(usage) ?? 0;
      const cut = cutPercent(
        usage.contextWindow,
        ctx.model?.id ?? "",
        ctx.cwd,
        ctx.isProjectTrusted(),
      );
      if (percent < NUDGE_PERCENT) {
        nudged = false;
      } else if (percent < cut && !nudged && !compactionPending) {
        nudged = true;
        pi.sendMessage({
          customType: NUDGE_TYPE,
          content: NUDGE_TEXT,
          display: false,
          details: undefined,
        });
      }
    }

    // Smart-pruning: drop STALE tool-output spew (aggregate-gated, last two
    // turns + skill/goal/memory protected) and hand the pruned list back.
    // Gated by the shared tool-output switch (`truncateToolResults`).
    if (!truncateEnabled || event.messages.length === 0) return undefined;
    const pruned = pruneToolOutput(event.messages, DEFAULT_PRUNE_OPTIONS);
    return pruned.changed ? { messages: pruned.messages } : undefined;
  });

  // Segments mode persists the transcript the summary is about to replace, for
  // every compaction the host runs — manual, threshold, and overflow alike.
  pi.on("session_before_compact", (event, ctx) => {
    compactionPending = true;
    const segmentsEnabled =
      resolveProfile(ctx.cwd, ctx.isProjectTrusted())?.compaction?.segments ?? false;
    if (!segmentsEnabled) return undefined;
    const messages: SegmentMessage[] = event.preparation.messagesToSummarize.map((message) => ({
      role: typeof message.role === "string" ? message.role : "message",
      content: (message as { content?: unknown }).content,
    }));
    const session = sessionIdFromFile(ctx.sessionManager.getSessionFile() ?? "");
    pendingSegments = writeSegments(session, messages).paths;
    return undefined;
  });

  // The pointer block is sent AFTER the summary lands rather than folded into
  // the summarize instructions: a message on the far side of the compaction
  // boundary survives verbatim, where instructions only ask the summarizer to
  // copy paths it has no reason to keep exact.
  pi.on("session_compact", () => {
    compactionPending = false;
    nudged = false;
    if (pendingSegments.length === 0) return;
    pi.sendMessage({
      customType: SEGMENTS_TYPE,
      content: formatPointers(pendingSegments),
      display: false,
      details: undefined,
    });
    pendingSegments = [];
  });

  // Per-result FALLBACK: trim a single huge text block before it lands in
  // context. This defers ENTIRELY to sypi-toolresult when it's live — that
  // extension hard-truncates an oversized result and spills the true original to
  // a recovery file FIRST, so truncating here would leave it spilling our
  // truncation instead (an ordering bug). It only fires as a safety net when
  // toolresult is absent; the primary mechanism is the aggregate smart-prune
  // in the context hook.
  pi.on("tool_result", (event, ctx) => {
    const compaction = resolveProfile(ctx.cwd, ctx.isProjectTrusted())?.compaction;
    const truncateEnabled = compaction?.truncateToolResults ?? TRUNCATE_TOOL_RESULTS_ENABLED;
    const maxToolResultChars = compaction?.maxToolResultChars ?? MAX_TOOL_RESULT_CHARS;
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
 * Does the packaged session provide final tool-result bounds? This deliberately
 * avoids checkout-path or extension-gate inspection: extension order remains
 * unchanged, while core enforces the terminal safety boundary.
 */
export function toolresultActive(): boolean {
  return CORE_TOOL_RESULT_POLICY_ACTIVE;
}
