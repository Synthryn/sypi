/**
 * jardopi-telemetry — durable SQLite metrics over runs/turns/tool calls/
 * provider requests, with cost + latency (T-332).
 *
 * Passive hooks only — ZERO model-facing surface (no `registerTool`, no new
 * command; L2/no-new-commands-preference). Every write is a hook handler
 * folding an already-firing Pi lifecycle event into `store.ts`:
 *
 *   - `agent_start` → `agent_settled` brackets one **run**; totals accumulate
 *     in-memory across the run and are written once at the end (one UPDATE,
 *     not N).
 *   - `turn_start` → `turn_end` brackets one **turn**; latency is wall-clock
 *     (`event.timestamp` at start, `Date.now()` at end) and cost/tokens come
 *     from the turn's assistant message via `core/session-usage`'s
 *     `assistantUsageMessage` — the same parser jardopi-statusline's cost
 *     line already trusts, now a third consumer (L1: extensions share only
 *     through core).
 *   - `tool_execution_start` → `tool_execution_end` brackets one **tool
 *     call**, correlated by `toolCallId`.
 *   - `before_provider_request` → `after_provider_response` brackets one
 *     **provider request**, correlated with a LIFO stack (requests are not
 *     expected to overlap in a single session; a stray unmatched response is
 *     silently dropped rather than mis-attributed).
 *
 * Reading surface is deliberately NOT a tool or command: the DB at
 * `~/.pi/agent/jardopi/telemetry/telemetry.db` plus the query recipes in
 * `README.md` are the read path. The one UI surface is optional and
 * display-only: a run-summary card appended via `pi.appendEntry` when a run
 * settles (see `summary-card.ts` — never re-enters LLM context).
 *
 * Every insert fails open (store.ts): if `node:sqlite` is unavailable, hooks
 * still fire and simply write nothing — telemetry never breaks a turn.
 */
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { assistantUsageMessage, card } from "../../core/index.ts";
import {
  buildSummarySpec,
  isRunSummary,
  SUMMARY_ENTRY_TYPE,
  type RunSummary,
} from "./summary-card.ts";
import {
  finishRun,
  insertProviderRequest,
  insertRun,
  insertToolCall,
  insertTurn,
  pruneAll,
} from "./store.ts";

/** In-memory totals for the run currently in flight (reset each `agent_start`). */
interface RunState {
  readonly runId: string;
  readonly startedAt: number;
  turnCount: number;
  toolCallCount: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

function usageNumber(usage: Record<string, unknown> | undefined, key: string): number {
  if (usage === undefined) return 0;
  const value = usage[key];
  return typeof value === "number" ? value : 0;
}

function usageCost(usage: Record<string, unknown> | undefined): number {
  if (usage === undefined) return 0;
  const cost = usage["cost"];
  if (typeof cost !== "object" || cost === null) return 0;
  const total = (cost as Record<string, unknown>)["total"];
  return typeof total === "number" ? total : 0;
}

export default function (pi: ExtensionAPI): void {
  let run: RunState | undefined;
  let currentTurnIndex: number | undefined;
  const turnStarts = new Map<number, number>();
  const toolStarts = new Map<string, number>();
  const providerStarts: number[] = []; // LIFO — requests are not expected to overlap

  // Bounded growth: a cheap row-cap sweep once per session (startup, resume,
  // fork, reload all count — an idle sweep is a no-op past the caps).
  pi.on("session_start", () => {
    pruneAll();
  });

  pi.on("agent_start", (_event, ctx) => {
    const runId = randomUUID();
    const startedAt = Date.now();
    run = {
      runId,
      startedAt,
      turnCount: 0,
      toolCallCount: 0,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };
    const sessionFile = ctx.sessionManager.getSessionFile();
    insertRun({
      runId,
      sessionId: sessionFile === undefined ? "unknown" : basename(sessionFile),
      cwd: ctx.cwd,
      startedAt,
      provider: ctx.model?.provider,
      model: ctx.model?.id,
    });
  });

  pi.on("turn_start", (event) => {
    turnStarts.set(event.turnIndex, event.timestamp);
    currentTurnIndex = event.turnIndex;
  });

  pi.on("turn_end", (event, ctx) => {
    if (run === undefined) return;
    const startedAt = turnStarts.get(event.turnIndex) ?? Date.now();
    turnStarts.delete(event.turnIndex);
    const endedAt = Date.now();
    const latencyMs = Math.max(0, endedAt - startedAt);

    const parsed = assistantUsageMessage({ type: "message", message: event.message });
    const costUsd = usageCost(parsed?.usage);
    const inputTokens = usageNumber(parsed?.usage, "input");
    const outputTokens = usageNumber(parsed?.usage, "output");
    const cacheReadTokens = usageNumber(parsed?.usage, "cacheRead");
    const cacheWriteTokens = usageNumber(parsed?.usage, "cacheWrite");

    run.turnCount += 1;
    run.costUsd += costUsd;
    run.inputTokens += inputTokens;
    run.outputTokens += outputTokens;
    run.cacheReadTokens += cacheReadTokens;
    run.cacheWriteTokens += cacheWriteTokens;

    insertTurn({
      runId: run.runId,
      turnIndex: event.turnIndex,
      startedAt,
      endedAt,
      latencyMs,
      provider: ctx.model?.provider,
      model: ctx.model?.id,
      costUsd,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
    });
  });

  pi.on("tool_execution_start", (event) => {
    toolStarts.set(event.toolCallId, Date.now());
  });

  pi.on("tool_execution_end", (event) => {
    if (run === undefined) return;
    const startedAt = toolStarts.get(event.toolCallId) ?? Date.now();
    toolStarts.delete(event.toolCallId);
    const endedAt = Date.now();
    run.toolCallCount += 1;
    insertToolCall({
      runId: run.runId,
      turnIndex: currentTurnIndex,
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      startedAt,
      endedAt,
      latencyMs: Math.max(0, endedAt - startedAt),
      isError: event.isError,
    });
  });

  pi.on("before_provider_request", () => {
    providerStarts.push(Date.now());
  });

  pi.on("after_provider_response", (event, ctx) => {
    const startedAt = providerStarts.pop();
    if (startedAt === undefined) return; // unmatched response — drop rather than mis-attribute
    const endedAt = Date.now();
    insertProviderRequest({
      runId: run?.runId,
      startedAt,
      endedAt,
      latencyMs: Math.max(0, endedAt - startedAt),
      status: event.status,
      provider: ctx.model?.provider,
      model: ctx.model?.id,
    });
  });

  pi.on("agent_settled", () => {
    if (run === undefined) return;
    const endedAt = Date.now();
    finishRun({
      runId: run.runId,
      endedAt,
      turnCount: run.turnCount,
      toolCallCount: run.toolCallCount,
      costUsd: run.costUsd,
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
      cacheReadTokens: run.cacheReadTokens,
      cacheWriteTokens: run.cacheWriteTokens,
    });

    // Display-only summary card — a custom entry never enters LLM context.
    const summary: RunSummary = {
      turnCount: run.turnCount,
      toolCallCount: run.toolCallCount,
      durationMs: Math.max(0, endedAt - run.startedAt),
      costUsd: run.costUsd,
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
    };
    pi.appendEntry<RunSummary>(SUMMARY_ENTRY_TYPE, summary);

    run = undefined;
    currentTurnIndex = undefined;
    turnStarts.clear();
    toolStarts.clear();
    providerStarts.length = 0;
  });

  pi.registerEntryRenderer<unknown>(SUMMARY_ENTRY_TYPE, (entry, _options, theme) => {
    if (!isRunSummary(entry.data)) return undefined;
    const spec = buildSummarySpec(entry.data, (color, text) => theme.fg(color, text));
    return {
      render: (width: number): string[] => card(spec)(width),
      invalidate: (): void => {
        // stateless — the entry data + live theme are read on each render
      },
    };
  });
}
