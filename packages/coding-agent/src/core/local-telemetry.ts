import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { ExtensionContext, ExtensionFactory } from "./extensions/types.ts";
import { LocalTelemetryStore } from "./local-telemetry-store.ts";
import {
  isLocalTelemetrySummary,
  renderLocalTelemetrySummary,
  TELEMETRY_SUMMARY_ENTRY_TYPE,
} from "./local-telemetry-summary.ts";

interface ActiveRun {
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

interface UsageRecord {
  readonly input?: unknown;
  readonly output?: unknown;
  readonly cacheRead?: unknown;
  readonly cacheWrite?: unknown;
  readonly cost?: unknown;
}

export interface LocalTelemetryOptions {
  readonly agentDir: string;
  readonly enabled: () => boolean;
  readonly now?: () => number;
  readonly runId?: () => string;
  readonly store?: LocalTelemetryStore;
}

export interface LocalTelemetryExtension {
  readonly name: "core-telemetry";
  readonly hidden: true;
  readonly factory: ExtensionFactory;
}

function usageRecord(message: AgentMessage): UsageRecord | undefined {
  if (message.role !== "assistant") return undefined;
  const usage: unknown = message.usage;
  return typeof usage === "object" && usage !== null ? (usage as UsageRecord) : undefined;
}

function usageNumber(usage: UsageRecord | undefined, key: keyof UsageRecord): number {
  const value = usage?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function usageCost(usage: UsageRecord | undefined): number {
  const cost = usage?.cost;
  if (typeof cost !== "object" || cost === null) return 0;
  const total = (cost as Record<string, unknown>)["total"];
  return typeof total === "number" && Number.isFinite(total) ? total : 0;
}

function modelFields(ctx: ExtensionContext): { provider?: string; model?: string } {
  const provider = ctx.model?.provider;
  const model = ctx.model?.id;
  return {
    ...(provider === undefined ? {} : { provider }),
    ...(model === undefined ? {} : { model }),
  };
}

/** Core-owned local telemetry lifecycle, registered only while its setting is enabled. */
export function createLocalTelemetryExtension(
  options: LocalTelemetryOptions,
): LocalTelemetryExtension {
  const now = options.now ?? Date.now;
  const createRunId = options.runId ?? randomUUID;
  const store = options.store ?? new LocalTelemetryStore({ agentDir: options.agentDir });

  return {
    name: "core-telemetry",
    hidden: true,
    factory: (api) => {
      let run: ActiveRun | undefined;
      let currentTurnIndex: number | undefined;
      let failed = false;
      const turnStarts = new Map<number, number>();
      const toolStarts = new Map<string, number>();
      const providerStarts: number[] = [];

      const clearRun = (): void => {
        run = undefined;
        currentTurnIndex = undefined;
        turnStarts.clear();
        toolStarts.clear();
        providerStarts.length = 0;
      };

      const active = (): boolean => {
        if (options.enabled()) return !failed;
        clearRun();
        failed = false;
        return false;
      };

      const record = async (
        ctx: ExtensionContext,
        operation: () => Promise<void>,
      ): Promise<void> => {
        if (!active()) return;
        try {
          await operation();
        } catch (error) {
          failed = true;
          clearRun();
          ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
        }
      };

      api.on("session_start", async (_event, ctx) => {
        await record(ctx, async () => store.prune());
      });

      api.on("agent_start", async (_event, ctx) => {
        if (!active()) return;
        const startedAt = now();
        run = {
          runId: createRunId(),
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
        await record(ctx, async () => {
          if (run === undefined) return;
          await store.insertRun({
            runId: run.runId,
            sessionId: sessionFile === undefined ? "unknown" : basename(sessionFile),
            cwd: ctx.cwd,
            startedAt,
            ...modelFields(ctx),
          });
        });
      });

      api.on("turn_start", (event) => {
        if (!active()) return;
        turnStarts.set(event.turnIndex, event.timestamp);
        currentTurnIndex = event.turnIndex;
      });

      api.on("turn_end", async (event, ctx) => {
        if (!active() || run === undefined) return;
        const startedAt = turnStarts.get(event.turnIndex) ?? now();
        turnStarts.delete(event.turnIndex);
        const endedAt = now();
        const usage = usageRecord(event.message);
        const costUsd = usageCost(usage);
        const inputTokens = usageNumber(usage, "input");
        const outputTokens = usageNumber(usage, "output");
        const cacheReadTokens = usageNumber(usage, "cacheRead");
        const cacheWriteTokens = usageNumber(usage, "cacheWrite");
        run.turnCount += 1;
        run.costUsd += costUsd;
        run.inputTokens += inputTokens;
        run.outputTokens += outputTokens;
        run.cacheReadTokens += cacheReadTokens;
        run.cacheWriteTokens += cacheWriteTokens;
        const runId = run.runId;
        await record(ctx, async () => {
          await store.insertTurn({
            runId,
            turnIndex: event.turnIndex,
            startedAt,
            endedAt,
            latencyMs: Math.max(0, endedAt - startedAt),
            ...modelFields(ctx),
            costUsd,
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
          });
        });
      });

      api.on("tool_execution_start", (event) => {
        if (!active()) return;
        toolStarts.set(event.toolCallId, now());
      });

      api.on("tool_execution_end", async (event, ctx) => {
        if (!active() || run === undefined) return;
        const startedAt = toolStarts.get(event.toolCallId) ?? now();
        toolStarts.delete(event.toolCallId);
        const endedAt = now();
        run.toolCallCount += 1;
        await record(ctx, async () => {
          if (run === undefined) return;
          await store.insertToolCall({
            runId: run.runId,
            ...(currentTurnIndex === undefined ? {} : { turnIndex: currentTurnIndex }),
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            startedAt,
            endedAt,
            latencyMs: Math.max(0, endedAt - startedAt),
            isError: event.isError,
          });
        });
      });

      api.on("before_provider_request", () => {
        if (!active()) return;
        providerStarts.push(now());
      });

      api.on("after_provider_response", async (event, ctx) => {
        if (!active()) return;
        const startedAt = providerStarts.shift();
        if (startedAt === undefined) return;
        const endedAt = now();
        await record(ctx, async () => {
          await store.insertProviderRequest({
            ...(run === undefined ? {} : { runId: run.runId }),
            startedAt,
            endedAt,
            latencyMs: Math.max(0, endedAt - startedAt),
            status: event.status,
            ...modelFields(ctx),
          });
        });
      });

      api.on("agent_settled", async (_event, ctx) => {
        if (!active() || run === undefined) return;
        const endedAt = now();
        const finished = { ...run, endedAt };
        await record(ctx, async () => store.finishRun(finished));
        if (failed) return;
        api.appendEntry(TELEMETRY_SUMMARY_ENTRY_TYPE, {
          turnCount: finished.turnCount,
          toolCallCount: finished.toolCallCount,
          durationMs: Math.max(0, endedAt - finished.startedAt),
          costUsd: finished.costUsd,
          inputTokens: finished.inputTokens,
          outputTokens: finished.outputTokens,
        });
        clearRun();
      });

      api.on("session_shutdown", (_event, ctx) => {
        clearRun();
        try {
          store.close();
        } catch (error) {
          ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
        }
      });

      api.registerEntryRenderer(TELEMETRY_SUMMARY_ENTRY_TYPE, (entry) => {
        const summary = entry.data;
        if (!isLocalTelemetrySummary(summary)) return undefined;
        return {
          render: () => renderLocalTelemetrySummary(summary),
          invalidate: () => undefined,
        };
      });
    },
  };
}
