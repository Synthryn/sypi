/**
 * sypi-telemetry: durable SQLite metrics over runs, turns, tool calls, and
 * provider requests. Passive lifecycle hooks only — no model-facing tool or
 * command. Every insert fails open: if no SQLite driver is available, hooks
 * still fire and write nothing, so telemetry never breaks a turn.
 */
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { assistantUsageMessage } from "../../core/session-usage.ts";
import { boundTheme } from "../../core/tui/span.ts";
import { card } from "../../core/tui/card.ts";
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
  const providerStarts: number[] = []; // LIFO: requests are not expected to overlap

  pi.on("session_start", async () => {
    await pruneAll();
  });

  pi.on("agent_start", async (_event, ctx) => {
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
    await insertRun({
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

  pi.on("turn_end", async (event, ctx) => {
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

    await insertTurn({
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

  pi.on("tool_execution_end", async (event) => {
    if (run === undefined) return;
    const startedAt = toolStarts.get(event.toolCallId) ?? Date.now();
    toolStarts.delete(event.toolCallId);
    const endedAt = Date.now();
    run.toolCallCount += 1;
    await insertToolCall({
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

  pi.on("after_provider_response", async (event, ctx) => {
    const startedAt = providerStarts.pop();
    if (startedAt === undefined) return; // unmatched response: drop rather than mis-attribute
    const endedAt = Date.now();
    await insertProviderRequest({
      runId: run?.runId,
      startedAt,
      endedAt,
      latencyMs: Math.max(0, endedAt - startedAt),
      status: event.status,
      provider: ctx.model?.provider,
      model: ctx.model?.id,
    });
  });

  pi.on("agent_settled", async () => {
    if (run === undefined) return;
    const endedAt = Date.now();
    await finishRun({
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

    // Display-only summary card: a custom entry never enters LLM context.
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
    const spec = buildSummarySpec(entry.data, boundTheme(theme).fg);
    return {
      render: (width: number): string[] => card(spec)(width),
      invalidate: (): void => {
        // stateless: the entry data + live theme are read on each render
      },
    };
  });
}
