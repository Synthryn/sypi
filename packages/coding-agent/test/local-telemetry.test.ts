import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalTelemetryExtension } from "../src/core/local-telemetry.ts";
import {
  LocalTelemetryStore,
  MAX_TELEMETRY_PROVIDER_REQUESTS,
  MAX_TELEMETRY_RUNS,
  MAX_TELEMETRY_TOOL_CALLS,
  MAX_TELEMETRY_TURNS,
} from "../src/core/local-telemetry-store.ts";
import {
  formatTelemetryDuration,
  isLocalTelemetrySummary,
  renderLocalTelemetrySummary,
} from "../src/core/local-telemetry-summary.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { openSqlite, type SqliteDatabase, type SqliteValue } from "../src/core/sqlite.ts";
import { createHarness, type Harness } from "./harness.ts";

let harness: Harness;
let store: LocalTelemetryStore;

beforeEach(() => {
  harness = createHarness();
  store = new LocalTelemetryStore({ agentDir: harness.home });
});

afterEach(() => {
  store.close();
  harness.cleanup();
});

function database(): DatabaseSync {
  return new DatabaseSync(join(harness.home, "telemetry", "telemetry.db"));
}

async function loadTelemetry(enabled: () => boolean = () => true): Promise<void> {
  const extension = createLocalTelemetryExtension({
    agentDir: harness.home,
    enabled,
    store,
  });
  await harness.load(extension.factory);
}

describe("core local telemetry", () => {
  it("records lifecycle data in the product state directory", async () => {
    let currentTime = 1_000;
    const extension = createLocalTelemetryExtension({
      agentDir: harness.home,
      enabled: () => true,
      now: () => currentTime,
      runId: () => "run-1",
      store,
    });
    await harness.load(extension.factory);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    await harness.emit("agent_start", { type: "agent_start" });
    currentTime = 1_010;
    await harness.emit("turn_start", {
      type: "turn_start",
      turnIndex: 0,
      timestamp: currentTime,
    });
    currentTime = 1_020;
    await harness.emit("before_provider_request", {
      type: "before_provider_request",
      payload: {},
    });
    currentTime = 1_030;
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 200,
      headers: {},
    });
    currentTime = 1_040;
    await harness.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "call-1",
      toolName: "read",
      args: {},
    });
    currentTime = 1_050;
    await harness.emit("tool_execution_end", {
      type: "tool_execution_end",
      toolCallId: "call-1",
      toolName: "read",
      result: {},
      isError: false,
    });
    currentTime = 1_060;
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: {
        role: "assistant",
        content: [],
        api: "test",
        provider: "test",
        model: "test",
        stopReason: "stop",
        timestamp: currentTime,
        usage: {
          input: 11,
          output: 7,
          cacheRead: 2,
          cacheWrite: 1,
          totalTokens: 21,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0123 },
        },
      },
      toolResults: [],
    });
    currentTime = 1_070;
    await harness.emit("agent_settled", { type: "agent_settled" });

    const db = database();
    const run = db.prepare("select * from runs").get() as Record<string, unknown>;
    expect(run["turn_count"]).toBe(1);
    expect(run["tool_call_count"]).toBe(1);
    expect(run["cost_usd"]).toBeCloseTo(0.0123);
    expect(db.prepare("select count(*) as count from turns").get()).toEqual({ count: 1 });
    expect(db.prepare("select count(*) as count from tool_calls").get()).toEqual({ count: 1 });
    expect(db.prepare("select count(*) as count from provider_requests").get()).toEqual({
      count: 1,
    });
    db.close();

    expect(harness.entries).toHaveLength(1);
    expect(harness.entries[0]?.customType).toBe("sypi.telemetry.run-summary");
    expect(isLocalTelemetrySummary(harness.entries[0]?.data)).toBe(true);
  });

  it("does not create state while disabled", async () => {
    await loadTelemetry(() => false);

    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    await harness.emit("agent_start", { type: "agent_start" });
    await harness.emit("agent_settled", { type: "agent_settled" });

    expect(existsSync(join(harness.home, "telemetry"))).toBe(false);
    expect(harness.entries).toEqual([]);
  });

  it("pairs overlapping provider requests in arrival order", async () => {
    let currentTime = 0;
    const extension = createLocalTelemetryExtension({
      agentDir: harness.home,
      enabled: () => true,
      now: () => currentTime,
      runId: () => "run-1",
      store,
    });
    await harness.load(extension.factory);
    await harness.emit("agent_start", { type: "agent_start" });
    currentTime = 1_000;
    await harness.emit("before_provider_request", {
      type: "before_provider_request",
      payload: {},
    });
    currentTime = 1_100;
    await harness.emit("before_provider_request", {
      type: "before_provider_request",
      payload: {},
    });
    currentTime = 1_150;
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 200,
      headers: {},
    });
    currentTime = 1_200;
    await harness.emit("after_provider_response", {
      type: "after_provider_response",
      status: 200,
      headers: {},
    });

    const db = database();
    expect(db.prepare("select latency_ms from provider_requests order by id").all()).toEqual([
      { latency_ms: 150 },
      { latency_ms: 100 },
    ]);
    db.close();
  });

  it("reports a storage failure once without blocking lifecycle events", async () => {
    store = new LocalTelemetryStore({
      agentDir: harness.home,
      open: async () => {
        throw new Error("telemetry database is unavailable");
      },
    });
    await loadTelemetry();

    await expect(
      harness.emit("session_start", { type: "session_start", reason: "startup" }),
    ).resolves.toBeDefined();
    await harness.emit("agent_start", { type: "agent_start" });

    expect(harness.notifications).toEqual([
      { message: "telemetry database is unavailable", level: "warning" },
    ]);
  });

  it("binds the hidden core recorder only when the setting is enabled", async () => {
    const disabledLoader = new DefaultResourceLoader({
      cwd: harness.cwd,
      agentDir: harness.home,
      settingsManager: SettingsManager.inMemory({ enableTelemetry: false }),
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
    });
    await disabledLoader.reload();
    expect(disabledLoader.getExtensions().extensions).toEqual([]);

    const enabledLoader = new DefaultResourceLoader({
      cwd: harness.cwd,
      agentDir: harness.home,
      settingsManager: SettingsManager.inMemory({ enableTelemetry: true }),
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
    });
    await enabledLoader.reload();

    expect(enabledLoader.getExtensions().extensions).toMatchObject([
      { path: "<inline:core-telemetry>", hidden: true },
    ]);
  });

  it("initializes two handles for the same telemetry database", async () => {
    const connections: SqliteDatabase[] = [];
    const open = async (path: string) => {
      const handle = await openSqlite(path);
      connections.push(handle.db);
      return handle;
    };
    const first = new LocalTelemetryStore({ agentDir: harness.home, open });
    const second = new LocalTelemetryStore({ agentDir: harness.home, open });
    await Promise.all([
      first.insertRun({ runId: "run-a", sessionId: "a", cwd: "/a", startedAt: 1 }),
      second.insertRun({ runId: "run-b", sessionId: "b", cwd: "/b", startedAt: 2 }),
    ]);

    expect(connections).toHaveLength(2);
    for (const connection of connections) {
      expect(connection.prepare("pragma journal_mode").get()).toEqual({ journal_mode: "wal" });
      expect(connection.prepare("pragma busy_timeout").get()).toEqual({ timeout: 5000 });
    }
    const db = database();
    expect(db.prepare("select count(*) as count from runs").get()).toEqual({ count: 2 });
    db.close();
    first.close();
    second.close();
  });

  it("uses bound retention caps and stable summary formatting", async () => {
    const runArguments: Array<readonly SqliteValue[]> = [];
    const fakeStore = new LocalTelemetryStore({
      agentDir: harness.home,
      open: async () => ({
        runtime: "node",
        extensions: true,
        db: {
          prepare: () => ({
            run: (...params) => {
              runArguments.push(params);
              return { changes: 0, lastInsertRowid: 0 };
            },
            get: () => undefined,
            all: () => [],
          }),
          exec: () => undefined,
          loadExtension: () => undefined,
          close: () => undefined,
        },
      }),
    });

    await fakeStore.prune();

    expect(runArguments).toEqual([
      [MAX_TELEMETRY_RUNS],
      [MAX_TELEMETRY_TURNS],
      [MAX_TELEMETRY_TOOL_CALLS],
      [MAX_TELEMETRY_PROVIDER_REQUESTS],
    ]);
    expect(
      renderLocalTelemetrySummary({
        turnCount: 1,
        toolCallCount: 2,
        durationMs: 65_000,
        costUsd: 0.01,
        inputTokens: 1_000,
        outputTokens: 2_000,
      }).join("\n"),
    ).toContain("1m05s");
    expect(formatTelemetryDuration(45_000)).toBe("45s");
    fakeStore.close();
  });
});
