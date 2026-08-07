import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import {
  finishRun,
  insertProviderRequest,
  insertRun,
  insertToolCall,
  insertTurn,
  pruneAll,
} from "./store.js";
import { isRunSummary, renderSummary, SUMMARY_ENTRY_TYPE } from "./summary-card.js";

function usageRecord(message) {
  if (typeof message !== "object" || message === null) return undefined;
  if (message.role !== "assistant") return undefined;
  const usage = message.usage;
  return typeof usage === "object" && usage !== null ? usage : undefined;
}

function usageNumber(usage, key) {
  const value = usage?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function usageCost(usage) {
  const cost = usage?.cost;
  if (typeof cost !== "object" || cost === null) return 0;
  const total = cost.total;
  return typeof total === "number" && Number.isFinite(total) ? total : 0;
}

function modelField(ctx, field) {
  const model = ctx.model;
  if (typeof model !== "object" || model === null) return undefined;
  const value = model[field];
  return typeof value === "string" ? value : undefined;
}

export default function telemetry(api) {
  let run;
  let currentTurnIndex;
  const turnStarts = new Map();
  const toolStarts = new Map();
  const providerStarts = [];

  api.on("session_start", async () => {
    await pruneAll();
  });

  api.on("agent_start", async (_event, ctx) => {
    const startedAt = Date.now();
    run = {
      runId: randomUUID(),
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
      runId: run.runId,
      sessionId: sessionFile === undefined ? "unknown" : basename(sessionFile),
      cwd: ctx.cwd,
      startedAt,
      provider: modelField(ctx, "provider"),
      model: modelField(ctx, "id"),
    });
  });

  api.on("turn_start", (event) => {
    turnStarts.set(event.turnIndex, event.timestamp);
    currentTurnIndex = event.turnIndex;
  });

  api.on("turn_end", async (event, ctx) => {
    if (run === undefined) return;
    const startedAt = turnStarts.get(event.turnIndex) ?? Date.now();
    turnStarts.delete(event.turnIndex);
    const endedAt = Date.now();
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
    await insertTurn({
      runId: run.runId,
      turnIndex: event.turnIndex,
      startedAt,
      endedAt,
      latencyMs: Math.max(0, endedAt - startedAt),
      provider: modelField(ctx, "provider"),
      model: modelField(ctx, "id"),
      costUsd,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
    });
  });

  api.on("tool_execution_start", (event) => {
    toolStarts.set(event.toolCallId, Date.now());
  });

  api.on("tool_execution_end", async (event) => {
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

  api.on("before_provider_request", () => {
    providerStarts.push(Date.now());
  });

  // The provider events carry no correlation id, so an overlapping pair can
  // only be matched by arrival order: oldest outstanding start to the first
  // response. Popping the newest instead would report the shortest call's
  // duration for the longest one whenever two requests are in flight.
  api.on("after_provider_response", async (event, ctx) => {
    const startedAt = providerStarts.shift();
    if (startedAt === undefined) return;
    const endedAt = Date.now();
    await insertProviderRequest({
      runId: run?.runId,
      startedAt,
      endedAt,
      latencyMs: Math.max(0, endedAt - startedAt),
      status: event.status,
      provider: modelField(ctx, "provider"),
      model: modelField(ctx, "id"),
    });
  });

  api.on("agent_settled", async () => {
    if (run === undefined) return;
    const endedAt = Date.now();
    await finishRun({ ...run, endedAt });
    api.appendEntry(SUMMARY_ENTRY_TYPE, {
      turnCount: run.turnCount,
      toolCallCount: run.toolCallCount,
      durationMs: Math.max(0, endedAt - run.startedAt),
      costUsd: run.costUsd,
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
    });
    run = undefined;
    currentTurnIndex = undefined;
    turnStarts.clear();
    toolStarts.clear();
    providerStarts.length = 0;
  });

  api.registerEntryRenderer(SUMMARY_ENTRY_TYPE, (entry) => {
    if (!isRunSummary(entry.data)) return undefined;
    return { render: () => renderSummary(entry.data), invalidate: () => undefined };
  });
}
