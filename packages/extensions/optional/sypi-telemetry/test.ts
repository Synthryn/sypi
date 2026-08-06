import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "../../../../test/harness.ts";
import telemetry from "./index.js";
import { formatDuration, isRunSummary, renderSummary } from "./summary-card.js";
import { resetTelemetryDb } from "./store.js";

let harness: Harness;

beforeEach(() => {
  harness = createHarness();
  resetTelemetryDb();
});

afterEach(() => {
  resetTelemetryDb();
  harness.cleanup();
});

function database(): DatabaseSync {
  return new DatabaseSync(join(harness.home, "telemetry", "telemetry.db"));
}

describe("sypi-telemetry", () => {
  it("records lifecycle data through shared host harness and public state path", async () => {
    await harness.load(telemetry);
    await harness.emit("session_start", { type: "session_start" });
    await harness.emit("agent_start", { type: "agent_start" });
    await harness.emit("turn_start", {
      type: "turn_start",
      turnIndex: 0,
      timestamp: Date.now() - 10,
    });
    await harness.emit("before_provider_request", { type: "before_provider_request" });
    await harness.emit("after_provider_response", { type: "after_provider_response", status: 200 });
    await harness.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "call-1",
      toolName: "read",
    });
    await harness.emit("tool_execution_end", {
      type: "tool_execution_end",
      toolCallId: "call-1",
      toolName: "read",
      isError: false,
    });
    await harness.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: {
        role: "assistant",
        usage: { input: 11, output: 7, cacheRead: 2, cacheWrite: 1, cost: { total: 0.0123 } },
      },
    });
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
    expect(isRunSummary(harness.entries[0]?.data)).toBe(true);
  });

  it("pairs overlapping provider requests with their own start times", async () => {
    const clock = vi.spyOn(Date, "now");
    try {
      await harness.load(telemetry);
      await harness.emit("agent_start", { type: "agent_start" });
      clock.mockReturnValue(1_000);
      await harness.emit("before_provider_request", { type: "before_provider_request" });
      clock.mockReturnValue(1_100);
      await harness.emit("before_provider_request", { type: "before_provider_request" });
      clock.mockReturnValue(1_150);
      await harness.emit("after_provider_response", {
        type: "after_provider_response",
        status: 200,
      });
      clock.mockReturnValue(1_200);
      await harness.emit("after_provider_response", {
        type: "after_provider_response",
        status: 200,
      });
    } finally {
      clock.mockRestore();
    }

    const db = database();
    const rows = db.prepare("select latency_ms from provider_requests order by id").all();
    db.close();
    expect(rows).toEqual([{ latency_ms: 150 }, { latency_ms: 100 }]);
  });

  it("fails open when state directory cannot be created", async () => {
    process.env["SYPI_CODING_AGENT_DIR"] = join(harness.home, "missing", "state");
    await harness.load(telemetry);
    await expect(harness.emit("session_start", { type: "session_start" })).resolves.toBeDefined();
    expect(existsSync(join(harness.home, "missing", "state", "telemetry.db"))).toBe(false);
  });

  it("owns renderer and database adapter without checkout or host-private imports", () => {
    const source = ["index.js", "sqlite.js", "store.js", "summary-card.js"]
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
      .join("\n");
    expect(source).toContain("@synthryn/sypi-coding-agent/extension-api");
    expect(source).not.toContain("../../");
    expect(source).not.toContain("core/");
    expect(source).not.toContain("fetch(");
    expect(
      renderSummary({
        turnCount: 1,
        toolCallCount: 2,
        durationMs: 65_000,
        costUsd: 0.01,
        inputTokens: 1000,
        outputTokens: 2000,
      }).join("\n"),
    ).toContain("1m05s");
    expect(formatDuration(45_000)).toBe("45s");
  });
});
