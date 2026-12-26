import { describe, expect, it } from "vitest";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { PluginControllerInput, PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import { Engine } from "../src/engine.ts";
import type { Goal } from "../src/goal.ts";
import type { Io, Severity } from "../src/io.ts";

/** A host that keeps state in memory, shared between engines like the saved state of a restarted plugin. */
class Memory implements Io {
  saved: Goal | null = null;
  views: (Goal | null)[] = [];
  notices: [Severity, string][] = [];
  async load() {
    return this.saved;
  }
  async save(_o: string, _s: PluginHostScope, goal: Goal | null) {
    this.saved = goal;
  }
  idle: boolean[] = [];
  async publish(_o: string, _s: PluginHostScope, goal: Goal | null, idle = false) {
    this.views.push(goal);
    this.idle.push(idle);
  }
  async notice(_o: string, _s: PluginHostScope, severity: Severity, text: string) {
    this.notices.push([severity, text]);
  }
  guidedSetting = false;
  budgetSetting: number | null = 2_000_000;
  async defaultBudget() {
    return this.budgetSetting;
  }
  async guided() {
    return this.guidedSetting;
  }
  unattendedSetting = false;
  async continueUnattended() {
    return this.unattendedSetting;
  }
}
const scope = { sessionId: "s1", runId: "r1" } as PluginHostScope;
const settle = (
  depth: number,
  extra: { attended?: boolean; openTodos?: string[] } = {},
): PluginControllerInput => ({
  phase: "run.before_settle",
  scope,
  cause: { kind: "provider-complete", requestId: "q" },
  continuationId: "c",
  depth,
  ordinal: 0,
  attended: extra.attended ?? true,
  openTodos: extra.openTodos ?? [],
});
const event = (phase: string, extra: Record<string, unknown> = {}): PluginObserverInput =>
  ({
    phase,
    context: { kind: "operation", scope },
    outcome: "completed",
    ...extra,
  }) as unknown as PluginObserverInput;
const usage = (inputTokens: number, outputTokens: number) =>
  event("model.usage", { usage: { inputTokens, outputTokens, cachedInputTokens: 0 } });

function setup() {
  const io = new Memory();
  let now = 1_000_000;
  const engine = new Engine(io, () => now);
  return { io, engine, tick: (ms: number) => (now += ms) };
}

describe("goal engine", () => {
  it("shows how to start a goal when /goal has none, but withdraws the panel when one is dropped", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "");
    expect(io.idle).toEqual([true]);
    await engine.command("o", scope, "Ship it");
    await engine.command("o", scope, "drop");
    expect(io.views.at(-1)).toBeNull();
    expect(io.idle.at(-1)).toBe(false);
  });

  it("starts a goal with a budget and keeps the agent going until a verified completion", async () => {
    const { io, engine } = setup();
    expect(await engine.command("o", scope, "Fix the flaky test --budget 100k")).toMatchObject({
      status: "started",
      tokenBudget: 100_000,
    });
    for (let depth = 0; depth < 3; depth++) {
      await engine.observe("o", event("tool.finished"));
      expect(await engine.settle("o", settle(depth))).toMatchObject({ decision: "continue" });
    }
    expect(io.saved).toMatchObject({ turns: 3, status: "active" });
    await engine.observe("o", event("tool.finished"));
    expect(
      await engine.tool("goal-complete", "o", scope, { evidence: "pnpm test passes" }),
    ).toMatchObject({ phase: "complete" });
    expect(await engine.settle("o", settle(3))).toEqual({ decision: "settle" });
    expect(io.notices).toEqual([["info", expect.stringContaining("Goal complete")]]);
  });

  it("stays out of unattended runs unless the setting allows it, and carries open todos on", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Ship it");
    await engine.observe("o", event("tool.finished"));
    expect(await engine.settle("o", settle(0, { attended: false }))).toEqual({
      decision: "settle",
    });
    expect(io.saved).toMatchObject({ turns: 0, status: "active" });
    io.unattendedSetting = true;
    const next = await engine.settle(
      "o",
      settle(0, { attended: false, openTodos: ["write docs"] }),
    );
    expect(next).toMatchObject({
      decision: "continue",
      instruction: expect.stringContaining("Open todos:\n- write docs"),
    });
  });

  it("asks the host for a continuation allowance only when a person starts or resumes a goal", async () => {
    const { engine } = setup();
    expect(await engine.command("o", scope, "Do it --budget 100k")).toMatchObject({
      continuation: { turns: 100, tokens: 20_000_000 },
    });
    expect(await engine.command("o", scope, "pause")).not.toHaveProperty("continuation");
    expect(await engine.command("o", scope, "resume")).toMatchObject({
      continuation: { turns: 100 },
    });
    expect(await engine.command("o", scope, "status")).not.toHaveProperty("continuation");
    // A tool call by the agent never asks.
    expect(
      await engine.tool("goal-checkpoint", "o", scope, {
        progressNote: "halfway",
        outcome: "checkpoint",
      }),
    ).not.toHaveProperty("continuation");
  });

  it("a guided goal waits for the person's answers, then goes on after the first checkpoint", async () => {
    const { io, engine } = setup();
    expect(await engine.command("o", scope, "guided Tidy the API")).toMatchObject({
      status: "started",
      goalText: "Tidy the API",
    });
    expect(io.saved).toMatchObject({ guided: true, objective: "Tidy the API" });
    // The turn that only asked questions ran no tools: it settles instead of continuing or blocking.
    expect(await engine.settle("o", settle(0))).toEqual({ decision: "settle" });
    expect(await engine.settle("o", settle(1))).toEqual({ decision: "settle" });
    expect(io.saved).toMatchObject({ status: "active" });
    await engine.tool("goal-checkpoint", "o", scope, {
      progressNote: "Scope: v2 routes only",
      outcome: "checkpoint",
    });
    expect(io.saved).toMatchObject({ guided: false });
    expect(await engine.settle("o", settle(0))).toMatchObject({ decision: "continue" });
  });

  it("a goal started without --budget gets the default budget and stops at it", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Tidy the API");
    expect(io.saved).toMatchObject({ budget: 2_000_000 });
    await engine.command("o", scope, "budget 100");
    await engine.observe("o", {
      phase: "model.usage",
      context: { kind: "operation", scope },
      usage: { inputTokens: 90, outputTokens: 30, cachedInputTokens: 0, costUsd: 0.5 },
    } as never);
    await engine.command("o", scope, "status");
    expect(io.saved).toMatchObject({ status: "limited", used: 120, costUsd: 0.5 });
  });

  it("starts guided only when asked or when the setting is on, and guided alone is refused", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Plain job");
    expect(io.saved).toMatchObject({ guided: false });
    await engine.command("o", scope, "drop");
    io.guidedSetting = true;
    await engine.command("o", scope, "Other job");
    expect(io.saved).toMatchObject({ guided: true, objective: "Other job" });
    await engine.command("o", scope, "drop");
    await expect(engine.command("o", scope, "guided")).rejects.toThrow("guided <objective>");
  });

  it("completion needs the explicit tool call with evidence", async () => {
    const { engine } = setup();
    await engine.command("o", scope, "Do it");
    await expect(engine.tool("goal-complete", "o", scope, {})).rejects.toThrow("evidence");
    await expect(engine.tool("goal-complete", "o", scope, { evidence: " " })).rejects.toThrow(
      "evidence",
    );
  });

  it("stops continuing at the token budget after one wrap-up turn and notifies", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Big job --budget 1000");
    await engine.observe("o", usage(600, 100));
    await engine.observe("o", event("tool.finished"));
    expect(await engine.settle("o", settle(0))).toMatchObject({ decision: "continue" });
    await engine.observe("o", usage(300, 100));
    expect(await engine.settle("o", settle(1))).toMatchObject({
      decision: "continue",
      reason: expect.stringContaining("budget"),
    });
    expect(io.saved).toMatchObject({ status: "limited", used: 1100, steered: true });
    expect(await engine.settle("o", settle(2))).toEqual({ decision: "settle" });
    expect(io.notices.map(([, text]) => text)).toEqual([expect.stringContaining("budget reached")]);
  });

  it("blocks and settles when a continuation turn did nothing", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Do it");
    expect(await engine.settle("o", settle(0))).toMatchObject({ decision: "continue" });
    expect(await engine.settle("o", settle(1))).toEqual({ decision: "settle" });
    expect(io.saved).toMatchObject({ status: "blocked" });
    expect(io.notices[0]?.[0]).toBe("warning");
  });

  it("pauses when the person stops the run, and does not continue while paused", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Do it");
    await engine.observe("o", event("run.stopped", { outcome: "cancelled" }));
    expect(io.saved).toMatchObject({ status: "paused" });
    expect(await engine.settle("o", settle(0))).toEqual({ decision: "settle" });
    expect(await engine.command("o", scope, "resume")).toMatchObject({ phase: "active" });
    expect(await engine.settle("o", settle(0))).toMatchObject({ decision: "continue" });
  });

  it("a model blocked report ends the loop and the user can drop or finish the goal", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Do it");
    expect(
      await engine.tool("goal-checkpoint", "o", scope, {
        progressNote: "needs the prod key",
        outcome: "blocked",
      }),
    ).toMatchObject({ phase: "blocked" });
    expect(await engine.settle("o", settle(0))).toEqual({ decision: "settle" });
    await engine.command("o", scope, "drop");
    expect(io.saved).toBeNull();
    await expect(engine.command("o", scope, "pause")).rejects.toThrow("No goal");
  });

  it("a verb alone is a command, but inside a sentence it is an objective", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "pause the migration of billing");
    expect(io.saved).toMatchObject({
      objective: "pause the migration of billing",
      status: "active",
    });
  });

  it("budget command changes the allowance and reopens a limited goal", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Job --budget 50");
    await engine.observe("o", usage(80, 0));
    await engine.settle("o", settle(0));
    expect(io.saved?.status).toBe("limited");
    await expect(engine.command("o", scope, "resume")).rejects.toThrow("budget");
    await engine.command("o", scope, "budget 1k");
    expect(io.saved).toMatchObject({ status: "active", budget: 1000 });
  });

  it("survives a restart: a new engine over the same saved state keeps spend and elapsed time", async () => {
    const { io, engine, tick } = setup();
    await engine.command("o", scope, "Long job --budget 10k");
    await engine.observe("o", usage(1000, 500));
    tick(90_000);
    await engine.command("o", scope, "pause");
    const restarted = new Engine(io, () => 5_000_000);
    expect(await restarted.command("o", scope, "status")).toMatchObject({
      phase: "paused",
      tokensUsed: 1500,
      tokenBudget: 10_000,
    });
    expect(io.saved?.elapsedMs).toBe(90_000);
    expect(await restarted.command("o", scope, "resume")).toMatchObject({ phase: "active" });
  });

  it("adds the goal to model requests only while it is active", async () => {
    const { engine } = setup();
    const input = {
      phase: "model.before_request",
      scope,
      run: { kind: "root" },
      requestId: "q",
      instructions: ["base"],
    } as never;
    expect(await engine.instructions("o", input)).toEqual({ status: "unchanged" });
    await engine.command("o", scope, "Do it");
    expect(await engine.instructions("o", input)).toMatchObject({
      status: "replaced",
      value: { instructions: ["base", expect.stringContaining("Do it")] },
    });
    await engine.command("o", scope, "pause");
    expect(await engine.instructions("o", input)).toEqual({ status: "unchanged" });
  });

  it("pauses the goal and says so when the host stopped asking before it finished", async () => {
    const { io, engine } = setup();
    await engine.command("o", scope, "Do it");
    await engine.observe("o", event("tool.finished"));
    await engine.settle("o", settle(0));
    await engine.observe("o", event("run.settled"));
    expect(io.notices.at(-1)?.[1]).toContain("turn limit");
    expect(io.saved).toMatchObject({ status: "paused" });
    expect(await engine.command("o", scope, "resume")).toMatchObject({
      continuation: { turns: 100 },
    });
  });
});
