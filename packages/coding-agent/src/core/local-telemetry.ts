import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type {
  AfterProviderResponseEvent,
  AgentSettledEvent,
  AgentStartEvent,
  EntryRenderer,
  ExtensionContext,
  SessionShutdownEvent,
  SessionStartEvent,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
  TurnEndEvent,
  TurnStartEvent,
} from "./extensions/types.ts";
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
  readonly appendEntry: (customType: string, data: unknown) => void;
  readonly now?: () => number;
  readonly runId?: () => string;
  readonly store?: LocalTelemetryStore;
}

type LocalTelemetryHook<Event> = (event: Event, context: ExtensionContext) => Promise<void> | void;

export interface LocalTelemetryLiveHooks {
  readonly sessionStart: LocalTelemetryHook<SessionStartEvent>;
  readonly sessionShutdown: LocalTelemetryHook<SessionShutdownEvent>;
  readonly agentStart: LocalTelemetryHook<AgentStartEvent>;
  readonly agentSettled: LocalTelemetryHook<AgentSettledEvent>;
  readonly turnStart: LocalTelemetryHook<TurnStartEvent>;
  readonly turnEnd: LocalTelemetryHook<TurnEndEvent>;
  readonly toolExecutionStart: LocalTelemetryHook<ToolExecutionStartEvent>;
  readonly toolExecutionEnd: LocalTelemetryHook<ToolExecutionEndEvent>;
  readonly beforeProviderRequest: () => void;
  readonly afterProviderResponse: LocalTelemetryHook<AfterProviderResponseEvent>;
}

export const localTelemetryEntryRenderer: EntryRenderer = (entry) => {
  const summary = entry.data;
  if (!isLocalTelemetrySummary(summary)) return undefined;
  return {
    render: () => renderLocalTelemetrySummary(summary),
    invalidate: () => undefined,
  };
};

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

/** Core-owned local telemetry lifecycle, bound only while its setting is enabled. */
export function createLocalTelemetryHooks(options: LocalTelemetryOptions): LocalTelemetryLiveHooks {
  const now = options.now ?? Date.now;
  const createRunId = options.runId ?? randomUUID;
  const store = options.store ?? new LocalTelemetryStore({ agentDir: options.agentDir });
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

  const record = async (ctx: ExtensionContext, operation: () => Promise<void>): Promise<void> => {
    if (!active()) return;
    try {
      await operation();
    } catch (error) {
      failed = true;
      clearRun();
      ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
    }
  };

  return {
    sessionStart: async (_event, ctx) => {
      await record(ctx, async () => store.prune());
    },
    agentStart: async (_event, ctx) => {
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
    },
    turnStart: (event) => {
      if (!active()) return;
      turnStarts.set(event.turnIndex, event.timestamp);
      currentTurnIndex = event.turnIndex;
    },
    turnEnd: async (event, ctx) => {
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
    },
    toolExecutionStart: (event) => {
      if (!active()) return;
      toolStarts.set(event.toolCallId, now());
    },
    toolExecutionEnd: async (event, ctx) => {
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
    },
    beforeProviderRequest: () => {
      if (!active()) return;
      providerStarts.push(now());
    },
    afterProviderResponse: async (event, ctx) => {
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
    },
    agentSettled: async (_event, ctx) => {
      if (!active() || run === undefined) return;
      const endedAt = now();
      const finished = { ...run, endedAt };
      let stored = false;
      await record(ctx, async () => {
        await store.finishRun(finished);
        stored = true;
      });
      if (!stored || failed) return;
      options.appendEntry(TELEMETRY_SUMMARY_ENTRY_TYPE, {
        turnCount: finished.turnCount,
        toolCallCount: finished.toolCallCount,
        durationMs: Math.max(0, endedAt - finished.startedAt),
        costUsd: finished.costUsd,
        inputTokens: finished.inputTokens,
        outputTokens: finished.outputTokens,
      });
      clearRun();
    },
    sessionShutdown: (_event, ctx) => {
      clearRun();
      try {
        store.close();
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : String(error), "warning");
      }
    },
  };
}
