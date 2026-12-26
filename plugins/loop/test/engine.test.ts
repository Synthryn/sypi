import { setImmediate } from "node:timers/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { eventually } from "../../../tests/helpers/eventually.ts";
import { argvOf, runCheck, type Check } from "../src/check.ts";
import { Loop } from "../src/engine.ts";
import { Host, type Request } from "../src/host.ts";
import { Store } from "../src/state.ts";

const boxes: string[] = [];
afterEach(() => boxes.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const instance = { instanceId: "i", profileId: "p" } as unknown as PluginHostInstance;
const scope = { sessionId: "s", profileId: "p" } as PluginHostScope;

interface Behaviour {
  settings?: Record<string, unknown>;
  /** Answers in order; an Error refuses the submission; a function waits (for interrupt tests). */
  answers?: (string | Error)[];
  /** Check verdicts in order (default: never passes). */
  checks?: boolean[];
  /** Milliseconds each model run takes on the fake clock. */
  runMs?: number;
  /** What each run reports it used. */
  usage?: { tokens: number; costUsd: number; unpriced: boolean };
  /** Use the engine's own timer instead of the fake clock. */
  realWait?: boolean;
}

function app(b: Behaviour = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sypi-loop-"));
  boxes.push(dir);
  const prompts: string[] = [];
  const cancelled: string[] = [];
  const checked: string[][] = [];
  /** How many runs had been made when each compaction was requested. */
  const compactions: number[] = [];
  /** Seconds the timer waited before each next run. */
  const waits: number[] = [];
  const answers = [...(b.answers ?? [])];
  const verdicts = [...(b.checks ?? [])];
  let now = 1_000_000;
  let release: (() => void) | undefined;
  let last: Record<string, unknown> = {};
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read") return { configuration: b.settings ?? null };
    if (method === "host.effect.admit") {
      last = params["effect"] as Record<string, unknown>;
      return { actionId: "a", actionRevision: "r", remainingMs: params["remainingMs"] };
    }
    if (method === "host.effect.cancel") {
      cancelled.push(String(params["actionId"]));
      release?.();
      return { status: "accepted" };
    }
    if (last["kind"] === "session.compact") {
      compactions.push(prompts.length);
      return { status: "completed", value: { status: "requested" } };
    }
    if (last["admission"] !== "read-only") throw new Error("a loop run must be read-only");
    prompts.push(last["text"] as string);
    if (b.answers?.length === 0) await new Promise<void>((resolve) => (release = resolve));
    if (release !== undefined && cancelled.length > 0)
      return { status: "cancelled", effects: "none", reason: "user", value: null };
    now += b.runMs ?? 1000;
    const answer = answers.shift() ?? "still going";
    return answer instanceof Error
      ? { status: "failed", effects: "none", reason: answer.message, value: { usage: b.usage } }
      : { status: "completed", value: { text: answer, usage: b.usage } };
  }) as Request;
  const check: Check = async (argv) => {
    checked.push([...argv]);
    const passed = verdicts.shift() ?? false;
    return { passed, reason: passed ? "exit 0" : "exit 1" };
  };
  const loop = new Loop(
    new Host(instance, request),
    new Store(join(dir, "data")),
    check,
    dir,
    () => now,
    b.realWait
      ? undefined
      : async (ms) => {
          waits.push(ms / 1000);
          now += ms;
        },
  );
  const signal = new AbortController();
  return {
    loop,
    prompts,
    cancelled,
    checked,
    compactions,
    waits,
    signal,
    tick: (ms: number) => void (now += ms),
    run: (text: string, s = new AbortController().signal) => loop.invoke("occ", scope, text, s),
  };
}

it("ends when the model reports done and not before", async () => {
  const t = app({ answers: ["working", "working", "all good\nLOOP_DONE"] });
  expect(await t.run("watch the build")).toMatch(/ended after 3 runs: the model reported/);
  expect(t.prompts).toHaveLength(3);
});

it("does not take LOOP_DONE inside a sentence as the done report", async () => {
  const t = app({ settings: { maxRuns: 2 }, answers: ["I will say LOOP_DONE later", "no"] });
  expect(await t.run("go")).toMatch(/after 2 runs: reached the limit of 2 runs/);
});

it("ends when the check passes, and keeps going while it fails", async () => {
  const t = app({ settings: { checkCommand: 'test -f "a b"' }, checks: [false, false, true] });
  expect(await t.run("fix it")).toMatch(/after 3 runs: the check passed/);
  expect(t.checked[0]).toEqual(["test", "-f", "a b"]);
  const never = app({ settings: { checkCommand: "false", maxRuns: 4 } });
  expect(await never.run("fix it")).toMatch(/after 4 runs: reached the limit/);
});

it("stops at the time limit on active time", async () => {
  const t = app({ settings: { maxMinutes: 1 }, runMs: 25_000 });
  expect(await t.run("poll")).toMatch(/after 3 runs: reached the 1 minute limit/);
});

it("continue reminds the model of the last answer, repeat does not", async () => {
  const c = app({ settings: { maxRuns: 2 }, answers: ["first result", "x"] });
  await c.run("poll");
  expect(c.prompts[0]).not.toContain("previous answer");
  expect(c.prompts[1]).toContain("first result");
  const r = app({ settings: { maxRuns: 2, between: "repeat" }, answers: ["first result", "x"] });
  await r.run("poll");
  expect(r.prompts[1]).not.toContain("first result");
});

it("confirm mode runs one step, waits, and resumes with the counts kept", async () => {
  const t = app({ settings: { between: "confirm", maxRuns: 2 } });
  expect(await t.run("poll")).toMatch(/paused after 1 runs/);
  expect(t.prompts).toHaveLength(1);
  expect(await t.run("")).toMatch(/paused after 1 runs/);
  expect(await t.run("continue")).toMatch(/after 2 runs: reached the limit of 2/);
  expect(t.prompts).toHaveLength(2);
  expect(await t.run("continue")).toMatch(/No loop is waiting/);
});

it("stop discards a paused loop so continue has nothing to resume", async () => {
  const t = app({ settings: { between: "confirm" } });
  await t.run("poll");
  expect(await t.run("stop")).toBe("Loop stopped.");
  expect(await t.run("continue")).toMatch(/No loop is waiting/);
  expect(await t.run("stop")).toBe("No loop is running.");
});

it("an interrupt cancels the run in flight and starts no more", async () => {
  const t = app({ answers: [] });
  const interrupt = new AbortController();
  const running = t.run("poll", interrupt.signal);
  while (t.prompts.length === 0) await setImmediate();
  expect(await t.run("again")).toMatch(/already running/);
  interrupt.abort();
  expect(await running).toMatch(/after 0 runs: interrupted/);
  expect(t.cancelled).toEqual(["a"]);
  expect(t.prompts).toHaveLength(1);
});

it("/loop stop interrupts a running loop", async () => {
  const t = app({ answers: [] });
  const running = t.run("poll");
  while (t.prompts.length === 0) await setImmediate();
  expect(t.loop.stop("s")).toBe(true);
  expect(await running).toMatch(/interrupted/);
});

it("a refused run ends the loop with the reason instead of retrying", async () => {
  const t = app({ answers: [new Error("approval-required")] });
  expect(await t.run("edit things")).toMatch(/a run failed: failed \(approval-required\)/);
  expect(t.prompts).toHaveLength(1);
});

it("splits a check command into argv without a shell", () => {
  expect(argvOf(`npm test -- --grep 'a b' "c d"`)).toEqual([
    "npm",
    "test",
    "--",
    "--grep",
    "a b",
    "c d",
  ]);
  expect(argvOf("echo $(whoami) | cat")).toEqual(["echo", "$(whoami)", "|", "cat"]);
});

it("runs a real check: exit 0 passes, exit 1 fails, a hang is stopped, a missing program fails", async () => {
  const signal = new AbortController().signal;
  const node = (code: string, ms = 60_000) =>
    runCheck([process.execPath, "-e", code], tmpdir(), ms, signal);
  expect((await node("process.exit(0)")).passed).toBe(true);
  expect(await node("process.exit(3)")).toMatchObject({ passed: false, reason: "exit 3" });
  expect(await node("setTimeout(()=>{},60000)", 200)).toMatchObject({
    passed: false,
    reason: expect.stringContaining("timed out"),
  });
  expect((await runCheck(["definitely-not-a-program-xyz"], tmpdir(), 60_000, signal)).passed).toBe(
    false,
  );
  // The shell's `;` is only an argument: nothing after it runs.
  // The deadline is held: only the child's own exit can answer, however slow it is.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    expect((await runCheck(["true", ";", "false"], tmpdir(), 1000, signal)).passed).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("compacts between runs only when asked, never after the last one", async () => {
  const on = app({ settings: { maxRuns: 3, compactBetween: true } });
  await on.run("poll");
  expect(on.compactions).toEqual([1, 2]);
  const off = app({ settings: { maxRuns: 3 } });
  await off.run("poll");
  expect(off.compactions).toEqual([]);
});

it("an interval argument waits that long between runs and none after the last", async () => {
  const t = app({ settings: { maxRuns: 3 }, answers: ["a", "b", "c"] });
  expect(await t.run("5m watch the deploy")).toMatch(/after 3 runs: reached the limit of 3/);
  expect(t.waits).toEqual([300, 300]);
  expect(t.prompts[0]).toContain("] watch the deploy");
});

it("the slowdown doubles the wait while the answer does not change, up to the cap, and a change resets it", async () => {
  const t = app({
    settings: { maxRuns: 6, maxIntervalMinutes: 4 },
    answers: ["same", "same", "same", "same", "new", "x"],
  });
  await t.run("1m poll");
  // Run 1 is new to the loop, runs 2-4 repeat it (2m, 4m, capped 4m), run 5 changed (1m).
  expect(t.waits).toEqual([60, 120, 240, 240, 60]);
});

it("with the slowdown off the interval stays the same", async () => {
  const t = app({ settings: { maxRuns: 3, slowdown: false }, answers: ["same", "same", "same"] });
  await t.run("30s poll");
  expect(t.waits).toEqual([30, 30]);
});

it("an out-of-range interval is refused with the range and starts nothing", async () => {
  const t = app();
  expect(await t.run("5s poll")).toMatch(/from 10s to 24h/);
  expect(await t.run("30h poll")).toMatch(/from 10s to 24h/);
  expect(t.prompts).toHaveLength(0);
});

it("a word like 5mins is part of the prompt, not an interval", async () => {
  const t = app({ settings: { maxRuns: 1 } });
  await t.run("5mins of logs");
  expect(t.waits).toEqual([]);
  expect(t.prompts[0]).toContain("5mins of logs");
});

it("an interrupt during the wait ends the loop", async () => {
  const controller = new AbortController();
  const t = app({ settings: { maxRuns: 5 }, realWait: true });
  const timers = vi.spyOn(globalThis, "setTimeout");
  onTestFinished(() => timers.mockRestore());
  const done = t.run("1m poll", controller.signal);
  await eventually(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 60_000));
  controller.abort();
  expect(await done).toMatch(/after 1 runs: interrupted/);
});

it("stops at the token budget, summed over its own runs, and says what it used", async () => {
  const t = app({
    settings: { usageBudget: 100_000 },
    usage: { tokens: 50_000, costUsd: 0.25, unpriced: false },
  });
  expect(await t.run("watch the build")).toBe(
    "Loop ended after 2 runs: reached the budget of 100000 tokens. Used 100000 tokens, $0.5000.",
  );
  expect(t.prompts).toHaveLength(2);
});

it("counts what failed runs used toward the budget", async () => {
  const t = app({
    settings: { usageBudget: 50_000 },
    answers: [new Error("model stopped")],
    usage: { tokens: 50_000, costUsd: 0.25, unpriced: false },
  });
  expect(await t.run("watch the build")).toContain("Used 50000 tokens, $0.2500.");
  expect(t.prompts).toHaveLength(1);
});
