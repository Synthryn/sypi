import { describe, expect, it } from "vitest";
import * as g from "../src/goal.ts";

const T = 1_000_000;
const started = (budget: number | null = null) => {
  const r = g.create(null, "id", "Ship it", budget, T);
  if (!r.ok) throw new Error(r.reason);
  return r.goal;
};
const must = (r: g.Result) => {
  if (!r.ok) throw new Error(r.reason);
  return r.goal;
};

describe("transitions", () => {
  it("creates an active goal, refuses a second open one and allows one after completion", () => {
    const goal = started();
    expect(goal).toMatchObject({ status: "active", used: 0, turns: 0, budget: null });
    expect(g.create(goal, "b", "Other", null, T)).toMatchObject({ ok: false });
    expect(g.create(must(g.complete(goal, T, "done")), "b", "Other", null, T)).toMatchObject({
      ok: true,
    });
    expect(g.create(null, "b", "  ", null, T)).toMatchObject({ ok: false });
  });

  it("pauses, resumes and completes; completed goals never reopen", () => {
    const paused = must(g.pause(started(), T + 1000));
    expect(paused).toMatchObject({ status: "paused", since: null, elapsedMs: 1000 });
    expect(g.pause(paused, T)).toMatchObject({ ok: false });
    const again = must(g.resume(paused, T + 5000));
    expect(again).toMatchObject({ status: "active", since: T + 5000 });
    const done = must(g.complete(again, T + 6000, "all tests pass"));
    expect(done).toMatchObject({ status: "complete", note: "all tests pass", elapsedMs: 2000 });
    expect(g.resume(done, T)).toMatchObject({ ok: false });
    expect(g.complete(done, T, "x")).toMatchObject({ ok: false });
  });

  it("blocks only an active goal, and resume unblocks", () => {
    const blocked = must(g.block(started(), T, "need a key"));
    expect(blocked.status).toBe("blocked");
    expect(g.block(blocked, T, "x")).toMatchObject({ ok: false });
    expect(must(g.resume(blocked, T)).status).toBe("active");
  });

  it("does not count time away: a long gap between folds is a closed session", () => {
    const goal = started();
    expect(g.elapsed(goal, T + 3 * 3600_000)).toBe(5 * 60_000);
  });
});

describe("budget", () => {
  it("counts uncached input plus output and limits the goal at the budget", () => {
    expect(g.tokensOf({ inputTokens: 1000, cachedInputTokens: 800, outputTokens: 50 })).toBe(250);
    expect(g.tokensOf({ inputTokens: null, cachedInputTokens: null, outputTokens: 7 })).toBe(7);
    let goal = started(500);
    goal = g.addUsage(goal, 300, T);
    expect(goal).toMatchObject({ status: "active", used: 300 });
    expect(g.left(goal)).toBe(200);
    goal = g.addUsage(goal, 250, T);
    expect(goal).toMatchObject({ status: "limited", used: 550, since: null });
    expect(g.left(goal)).toBe(0);
    expect(g.addUsage(goal, 10, T).used).toBe(560);
  });

  it("ignores spend while paused or complete", () => {
    const paused = must(g.pause(started(100), T));
    expect(g.addUsage(paused, 50, T).used).toBe(0);
  });

  it("raising the budget reopens a limited goal; resume refuses while spent", () => {
    const limited = g.addUsage(started(100), 100, T);
    expect(g.resume(limited, T)).toMatchObject({ ok: false });
    const raised = must(g.setBudget(limited, 400, T));
    expect(raised).toMatchObject({ status: "active", steered: false });
    expect(must(g.setBudget(raised, 50, T)).status).toBe("limited");
    expect(must(g.setBudget(limited, null, T)).status).toBe("active");
  });

  it("parses budgets", () => {
    expect([
      g.parseBudget("200k"),
      g.parseBudget("1.5M"),
      g.parseBudget("12,000"),
      g.parseBudget("0"),
      g.parseBudget("x"),
    ]).toEqual([200_000, 1_500_000, 12_000, undefined, undefined]);
  });
});

describe("continuation decision", () => {
  it("continues an active goal and counts the turn", () => {
    const d = g.decide(started(), { depth: 0, tools: 0 }, T + 10);
    expect(d).toMatchObject({
      kind: "continue",
      goal: { turns: 1 },
      instruction: expect.stringContaining("goal-complete"),
    });
  });

  it("stops for no goal, paused, blocked and complete goals", () => {
    expect(g.decide(null, { depth: 0, tools: 0 }, T)).toEqual({ kind: "settle" });
    const goal = started();
    for (const next of [g.pause(goal, T), g.block(goal, T, "x"), g.complete(goal, T, "x")])
      expect(g.decide(must(next), { depth: 0, tools: 0 }, T)).toEqual({ kind: "settle" });
  });

  it("gives the budget wrap-up once, then stops", () => {
    const limited = g.addUsage(started(10), 10, T);
    const first = g.decide(limited, { depth: 0, tools: 3 }, T);
    expect(first).toMatchObject({
      kind: "continue",
      goal: { steered: true },
      instruction: expect.stringContaining("Start no new work"),
    });
    const after = first.kind === "continue" ? first.goal : null;
    expect(g.decide(after, { depth: 1, tools: 3 }, T)).toEqual({ kind: "settle" });
  });

  it("blocks a goal whose continuation turn ran no tools", () => {
    expect(g.decide(started(), { depth: 1, tools: 0 }, T)).toMatchObject({
      kind: "stalled",
      goal: { status: "blocked" },
    });
    expect(g.decide(started(), { depth: 1, tools: 2 }, T).kind).toBe("continue");
  });
});

describe("persistence record", () => {
  it("round-trips through JSON and refuses damaged records", () => {
    const goal = g.addUsage(started(900), 120, T);
    expect(g.captureGoal(JSON.parse(JSON.stringify(goal)))).toEqual(goal);
    expect(g.captureGoal(null)).toBeNull();
    expect(() => g.captureGoal({ ...goal, status: "running" })).toThrow("status");
    expect(() => g.captureGoal({ ...goal, used: 1.5 })).toThrow("used");
    expect(() => g.captureGoal({ ...goal, budget: 0 })).toThrow("budget");
  });

  it("panel text carries the labelled lines the client reads", () => {
    const text = g.panelText(g.addUsage(started(1000), 250, T), T + 60_000);
    expect(text).toContain(
      "Goal: Ship it\nProgress: Started\nWorkflow: active\nStep: 0\nTokens: 250/1000\nElapsed: 60\n",
    );
  });
});
