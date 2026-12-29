import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchMaxCost } from "../../../../apps/sypi/src/features/session-commands/max-cost.ts";
import { createGuard, type Spend } from "../../../../apps/sypi/src/headless/limits.ts";
import type { ClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import type { SubagentView } from "../../../../apps/sypi/src/runtime/subagents.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { codeOfError } from "../../../../apps/sypi/src/headless/failure-code.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A guard over a cost the test moves by hand. */
function setup(limits: { maxTime?: number; maxCost?: number; warnCost?: number }) {
  const { maxTime, maxCost, warnCost } = limits;
  const state = { cost: 1 as Spend };
  const stops: string[] = [];
  const breaches: string[] = [];
  const warnings: string[] = [];
  const guard = createGuard(
    { maxTime, maxCost, warnCost },
    {
      cost: async () => state.cost,
      stop: async () => void stops.push("stop"),
      breached: (limit, message) => breaches.push(`${limit}: ${message}`),
      warn: (message) => warnings.push(message),
      pollMs: 10,
    },
  );
  return { state, stops, breaches, warnings, guard };
}

describe("--max-cost", () => {
  it("stops the run once the spend since it began reaches the limit", async () => {
    const { state, stops, breaches, guard } = setup({ maxCost: 0.5 });
    await guard.begin();
    state.cost = 1.7; // spent 0.7 of 0.5
    await vi.advanceTimersByTimeAsync(10);
    expect(breaches).toHaveLength(1);
    expect(stops).toEqual(["stop"]);
    expect(breaches[0]).toMatch(/^max-cost: .*--max-cost/u);
    // A later run is refused: the budget is spent.
    expect(guard.refusal()).toMatch(/--max-cost/u);
    void guard.end();
  });

  it("lets the run go on while the spend stays below it", async () => {
    const { state, stops, breaches, guard } = setup({ maxCost: 0.5 });
    await guard.begin();
    state.cost = 1.3; // spent 0.3 of 0.5
    await vi.advanceTimersByTimeAsync(100);
    void guard.end();
    expect(stops).toEqual([]);
    expect(breaches).toEqual([]);
    expect(guard.refusal()).toBeUndefined();
  });

  it("counts from zero when the session had no usage yet", async () => {
    const { state, breaches, guard } = setup({ maxCost: 0.5 });
    state.cost = null;
    await guard.begin();
    state.cost = 0.6;
    await vi.advanceTimersByTimeAsync(10);
    expect(breaches).toHaveLength(1);
    void guard.end();
  });
});

describe("--warn-cost", () => {
  it("warns once and does not stop the run", async () => {
    const { state, stops, warnings, guard } = setup({ warnCost: 0.1 });
    await guard.begin();
    state.cost = 1.2;
    await vi.advanceTimersByTimeAsync(10);
    expect(warnings).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60);
    void guard.end();
    expect(warnings).toHaveLength(1);
    expect(stops).toEqual([]);
  });
});

describe("--max-time", () => {
  it("stops a run that goes past it, and not one that ends first", async () => {
    vi.useFakeTimers();
    const slow = setup({ maxTime: 5 });
    await slow.guard.begin();
    await vi.advanceTimersByTimeAsync(5001);
    expect(slow.breaches).toHaveLength(1);
    expect(slow.breaches[0]).toMatch(/^max-time: /u);
    const quick = setup({ maxTime: 5 });
    await quick.guard.begin();
    await vi.advanceTimersByTimeAsync(2000);
    void quick.guard.end();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(quick.breaches).toEqual([]);
    expect(quick.guard.refusal()).toBeUndefined();
  });
});

it("in a terminal session, --max-cost stops the run that spends it and the runs after", async () => {
  const runs: Record<string, { status: string }> = {};
  const session = { runIds: [] as string[] };
  let changed: () => void = Boolean;
  const client = {
    get: () => ({ activeSessionId: "s", entities: { sessions: { s: session }, runs } }),
    subscribe: (listener: () => void) => ((changed = listener), () => {}),
    push: () => {},
    flush: () => {},
  } as unknown as ClientStore;
  const agents = createStore<readonly SubagentView[]>([]);
  const stops: string[] = [];
  watchMaxCost(
    0.5,
    client,
    {
      usage: async () =>
        ({ cost: { value: 1 }, input: { value: 1 }, output: { value: 1 } }) as never,
      stop: async () => (stops.push("stop"), { ok: true }),
    },
    agents,
    10,
  );
  const start = async (id: string) => {
    session.runIds.push(id);
    runs[id] = { status: "running" };
    changed();
    await vi.advanceTimersByTimeAsync(0);
  };
  const finish = (id: string) => {
    runs[id] = { status: "done" };
    changed();
  };
  await start("one");
  // What a subagent spends counts, beside the session's own requests.
  agents.set([{ usage: { costMicroUsd: 700_000 } } as SubagentView]);
  await vi.advanceTimersByTimeAsync(10);
  expect(stops).toHaveLength(1);
  finish("one");
  await start("two");
  expect(stops).toHaveLength(2);
});

it("--max-cost warns once when a model's requests have no price", async () => {
  const { state, stops, warnings, guard } = setup({ maxCost: 0.5 });
  state.cost = null;
  await guard.begin();
  state.cost = "unpriced";
  await vi.advanceTimersByTimeAsync(50);
  await guard.end();
  expect(warnings).toEqual(["no price is known for this model, so --max-cost cannot apply"]);
  expect(stops).toEqual([]);
});

it("a --max-time past Node's longest timer does not stop the run at once", async () => {
  const { breaches, guard } = setup({ maxTime: 30 * 24 * 3600 });
  await guard.begin();
  await vi.advanceTimersByTimeAsync(1000);
  await guard.end();
  expect(breaches).toEqual([]);
});

it("names the code of a limit, a lost runtime and a real sign-in failure only", () => {
  expect(codeOfError("the run passed --max-time 1s")).toBe("max_time");
  expect(codeOfError("cost $0.61 reached --max-cost $0.50")).toBe("max_cost");
  expect(codeOfError("the runtime stopped")).toBe("lost");
  expect(codeOfError("could not find the design in the repo")).toBeUndefined();
  expect(codeOfError("you are not signed in")).toBe("auth");
});
