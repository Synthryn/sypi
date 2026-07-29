/**
 * sypi-telemetry tests: the run/turn/tool-call/provider-request hook wiring
 * through the harness, the SQLite sink (row shape + row-cap prune), and the
 * pure summary-card formatting.
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { card } from "../../core/tui/card.ts";
import { createHarness } from "../../test/harness.ts";
import telemetry from "./index.ts";
import { buildSummarySpec, formatDuration, isRunSummary, type RunSummary } from "./summary-card.ts";
import { insertRun, MAX_RUNS, pruneAll, resetTelemetryDb } from "./store.ts";

/** Open the same telemetry.db the extension just wrote, for row assertions. */
function openTelemetryDb(home: string): DatabaseSync {
  return new DatabaseSync(join(home, "sypi", "telemetry", "telemetry.db"));
}

describe("run/turn/tool-call/provider-request lifecycle through the hooks", () => {
  it("records one run, one turn, one tool call, and one provider request", async () => {
    const h = createHarness();
    resetTelemetryDb(); // reopen the DB against this test's temp home
    await h.load(telemetry);

    await h.emit("session_start", { type: "session_start", reason: "startup" });
    await h.emit("agent_start", { type: "agent_start" });
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: Date.now() - 500 });
    await h.emit("before_provider_request", { type: "before_provider_request", payload: {} });
    await h.emit("after_provider_response", {
      type: "after_provider_response",
      status: 200,
      headers: {},
    });
    await h.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "tc1",
      toolName: "bash",
      args: {},
    });
    await h.emit("tool_execution_end", {
      type: "tool_execution_end",
      toolCallId: "tc1",
      toolName: "bash",
      result: {},
      isError: false,
    });
    await h.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: {
        role: "assistant",
        provider: "anthropic",
        model: "claude-test",
        usage: {
          input: 100,
          output: 50,
          cacheRead: 10,
          cacheWrite: 0,
          cost: { total: 0.0123 },
        },
      },
      toolResults: [],
    });
    await h.emit("agent_settled", { type: "agent_settled" });

    const db = openTelemetryDb(h.home);
    const run = db.prepare("select * from runs").get() as Record<string, unknown>;
    expect(run["turn_count"]).toBe(1);
    expect(run["tool_call_count"]).toBe(1);
    expect(run["cost_usd"]).toBeCloseTo(0.0123);
    expect(run["input_tokens"]).toBe(100);
    expect(run["output_tokens"]).toBe(50);
    expect(run["ended_at"]).not.toBeNull();

    const turn = db.prepare("select * from turns").get() as Record<string, unknown>;
    expect(turn["turn_index"]).toBe(0);
    expect(turn["cost_usd"]).toBeCloseTo(0.0123);
    expect(Number(turn["latency_ms"])).toBeGreaterThanOrEqual(0);

    const call = db.prepare("select * from tool_calls").get() as Record<string, unknown>;
    expect(call["tool_name"]).toBe("bash");
    expect(call["tool_call_id"]).toBe("tc1");
    expect(call["is_error"]).toBe(0);

    const req = db.prepare("select * from provider_requests").get() as Record<string, unknown>;
    expect(req["status"]).toBe(200);

    // Display-only summary card entry; never re-enters LLM context.
    expect(h.entries.length).toBe(1);
    expect(h.entries[0]?.customType).toBe("sypi.telemetry.run-summary");
    const summary = h.entries[0]?.data as RunSummary;
    expect(summary.turnCount).toBe(1);
    expect(summary.toolCallCount).toBe(1);
    expect(summary.costUsd).toBeCloseTo(0.0123);
    db.close();
  });

  it("a tool_execution_end with no matching run in flight is dropped, not crashed", async () => {
    const h = createHarness();
    resetTelemetryDb();
    await h.load(telemetry);
    // No agent_start, nothing to correlate against; must not throw.
    await expect(
      h.emit("tool_execution_end", {
        type: "tool_execution_end",
        toolCallId: "orphan",
        toolName: "bash",
        result: {},
        isError: false,
      }),
    ).resolves.toBeDefined();
  });

  it("an unmatched after_provider_response (no prior before_provider_request) is dropped", async () => {
    const h = createHarness();
    resetTelemetryDb();
    await h.load(telemetry);
    // A matched pair first, so the DB file actually exists to query.
    await h.emit("before_provider_request", { type: "before_provider_request", payload: {} });
    await h.emit("after_provider_response", {
      type: "after_provider_response",
      status: 200,
      headers: {},
    });
    // The stray, unmatched response must not insert a second row.
    await h.emit("after_provider_response", {
      type: "after_provider_response",
      status: 500,
      headers: {},
    });
    const db = openTelemetryDb(h.home);
    const row = db.prepare("select count(*) as n from provider_requests").get() as { n: number };
    expect(row.n).toBe(1);
    db.close();
  });

  it("a turn_end with a non-assistant message records zero cost/tokens", async () => {
    const h = createHarness();
    resetTelemetryDb();
    await h.load(telemetry);
    await h.emit("agent_start", { type: "agent_start" });
    await h.emit("turn_start", { type: "turn_start", turnIndex: 0, timestamp: Date.now() });
    await h.emit("turn_end", {
      type: "turn_end",
      turnIndex: 0,
      message: { role: "user" },
      toolResults: [],
    });
    const db = openTelemetryDb(h.home);
    const turn = db.prepare("select * from turns").get() as Record<string, unknown>;
    expect(turn["cost_usd"]).toBe(0);
    expect(turn["input_tokens"]).toBe(0);
    db.close();
  });
});

describe("row-cap prune (store.ts)", () => {
  it("keeps only the most recent MAX_RUNS rows", async () => {
    const h = createHarness();
    resetTelemetryDb();
    const overflow = 50;
    for (let i = 0; i < MAX_RUNS + overflow; i += 1) {
      await insertRun({
        runId: `run-${i}`,
        sessionId: "s",
        cwd: h.cwd,
        startedAt: i,
        provider: "anthropic",
        model: "claude-test",
      });
    }
    await pruneAll();
    const db = openTelemetryDb(h.home);
    const row = db.prepare("select count(*) as n from runs").get() as { n: number };
    expect(row.n).toBe(MAX_RUNS);
    // The oldest rows (lowest started_at) are the ones dropped.
    const oldest = db.prepare("select min(started_at) as m from runs").get() as { m: number };
    expect(oldest.m).toBe(overflow);
    db.close();
  });
});

describe("loading without a node:sqlite builtin (store.ts)", () => {
  it("no shipped module of this extension imports a sqlite builtin statically", () => {
    for (const name of ["store.ts", "index.ts", "summary-card.ts"]) {
      const source = readFileSync(new URL(name, import.meta.url), "utf8");
      expect(source, name).not.toMatch(/^import\s+(?!type\b)[^;]*"(?:node|bun):sqlite"/m);
    }
  });

  it("inserts are silent no-ops when the database cannot open", async () => {
    const h = createHarness();
    resetTelemetryDb();
    const previous = process.env["PI_CODING_AGENT_DIR"];
    const blocker = join(h.home, "blocker");
    writeFileSync(blocker, "");
    process.env["PI_CODING_AGENT_DIR"] = join(blocker, "nested");
    try {
      await insertRun({
        runId: "r0",
        sessionId: "s",
        cwd: h.cwd,
        startedAt: 0,
        provider: undefined,
        model: undefined,
      });
      await pruneAll();
    } finally {
      if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
      else process.env["PI_CODING_AGENT_DIR"] = previous;
      resetTelemetryDb();
    }
    expect(existsSync(join(h.home, "sypi", "telemetry", "telemetry.db"))).toBe(false);
  });
});

describe("summary-card formatting (pure)", () => {
  it("formatDuration renders seconds and minutes", () => {
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(65_000)).toBe("1m05s");
    expect(formatDuration(0)).toBe("0s");
  });

  it("isRunSummary narrows only well-shaped data", () => {
    const good: RunSummary = {
      turnCount: 1,
      toolCallCount: 2,
      durationMs: 1000,
      costUsd: 0.01,
      inputTokens: 10,
      outputTokens: 20,
    };
    expect(isRunSummary(good)).toBe(true);
    expect(isRunSummary({})).toBe(false);
    expect(isRunSummary(undefined)).toBe(false);
    expect(isRunSummary("nope")).toBe(false);
  });

  it("buildSummarySpec renders a card with turn/tool/cost/token/duration info", () => {
    const spec = buildSummarySpec(
      {
        turnCount: 3,
        toolCallCount: 5,
        durationMs: 65_000,
        costUsd: 0.1234,
        inputTokens: 1000,
        outputTokens: 2000,
      },
      (_color, text) => text,
    );
    const lines = card(spec)(60).join("\n");
    expect(lines).toContain("3 turns");
    expect(lines).toContain("5 tool calls");
    expect(lines).toContain("1m05s");
    expect(lines).toContain("$0.1234");
    expect(lines).toContain("1,000 in");
    expect(lines).toContain("2,000 out");
  });

  it("singular counts read naturally", () => {
    const spec = buildSummarySpec(
      {
        turnCount: 1,
        toolCallCount: 1,
        durationMs: 1000,
        costUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      },
      (_color, text) => text,
    );
    const lines = card(spec)(60).join("\n");
    expect(lines).toContain("1 turn ");
    expect(lines).toContain("1 tool call ");
  });
});
