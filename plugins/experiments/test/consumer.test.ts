import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, flat, OPEN, repo, type App } from "./helpers.ts";

afterEach(cleanup);

const started = async (config: unknown = null) => {
  const root = repo();
  const t = app(root, config);
  await t.call("experiments.init", OPEN);
  return { root, t, write: (name: string, text: string) => writeFileSync(join(root, name), text) };
};

/** The note the hook adds to a request, or "". */
async function note(t: App): Promise<string> {
  const out = await t.hook(["base"]);
  return out.status === "replaced" ? (out.value.instructions[1] ?? "") : "";
}

describe("tools", () => {
  it("answers a refused call as a result, with the reason", async () => {
    const t = app(repo());
    expect(await t.call("experiments.run", {})).toMatchObject({
      refused: true,
      message: expect.stringContaining("experiments.init"),
    });
    expect(await t.call("experiments.results", {})).toMatchObject({
      type: "experiments",
      count: 0,
      summary: expect.stringContaining("experiments.init"),
    });
    expect(await t.call("experiments.run", { surprise: 1 })).toMatchObject({ refused: true });
  });

  it("runs the whole loop", async () => {
    const { t, write } = await started();
    expect(await t.call("experiments.run", {})).toMatchObject({ metric: "100", status: "ok" });
    await t.call("experiments.log", { status: "keep", description: "baseline" });
    write("value.txt", "70\n");
    await t.call("experiments.run", {});
    const kept = await t.call("experiments.log", { status: "keep", description: "inline it" });
    expect(kept).toMatchObject({ best: "70", change: "+30.0%" });
    expect(await t.call("experiments.results", {})).toMatchObject({ count: 2 });
  });

  it("turns everything off with enabled: false", async () => {
    const { t } = await started({ enabled: false });
    expect(await t.call("experiments.run", {})).toMatchObject({
      refused: true,
      message: expect.stringContaining("turned off"),
    });
    expect(await note(t)).toBe("");
  });

  it("lets the person's setting change what a call may do (revertOnDiscard)", async () => {
    const { root, t, write } = await started({ revertOnDiscard: false });
    await t.call("experiments.run", {});
    await t.call("experiments.log", { status: "keep", description: "baseline" });
    write("value.txt", "5\n");
    await t.call("experiments.run", {});
    await t.call("experiments.log", { status: "discard", description: "nope" });
    expect(readFileSync(join(root, "value.txt"), "utf8")).toBe("5\n");
    t.nextConfig({});
    write("value.txt", "6\n");
    await t.call("experiments.run", {});
    await t.call("experiments.log", { status: "discard", description: "nope again" });
    expect(readFileSync(join(root, "value.txt"), "utf8")).toBe("100\n");
  });
});

/** Host JSON has no fractions: every number a tool returns must be a safe integer. */
const fractions = (value: unknown): unknown[] => {
  if (typeof value === "number") return Number.isSafeInteger(value) ? [] : [value];
  if (Array.isArray(value)) return value.flatMap(fractions);
  if (value && typeof value === "object") return Object.values(value).flatMap(fractions);
  return [];
};

describe("fractional metrics", () => {
  it("travel as text, never as a fractional number", async () => {
    const root = repo();
    const t = app(root);
    await t.call("experiments.init", {
      ...OPEN,
      command: "echo METRIC latency_ms=12.345; echo METRIC ratio=0.5",
    });
    const run = await t.call("experiments.run", {});
    expect(run).toMatchObject({ metric: "12.345", metrics: ["ratio=0.5"] });
    const answers = [run, await t.call("experiments.log", { status: "keep", description: "b" })];
    for (let i = 0; i < 3; i++) {
      await t.call("experiments.run", {});
      answers.push(await t.call("experiments.log", { status: "discard", description: "d" }));
    }
    answers.push(await t.call("experiments.results", {}));
    expect(answers.flatMap(fractions)).toEqual([]);
    expect(answers.at(-2)).toMatchObject({ change: "+0.0%" });
  });

  it("takes a metric override written as text", async () => {
    const { t } = await started();
    await t.call("experiments.run", {});
    expect(
      await t.call("experiments.log", { status: "keep", description: "x", metric: "98.5" }),
    ).toMatchObject({ metric: "98.5" });
    await t.call("experiments.run", {});
    expect(
      await t.call("experiments.log", { status: "keep", description: "x", metric: "lots" }),
    ).toMatchObject({ refused: true, message: expect.stringContaining("written as text") });
  });
});

describe("request hook", () => {
  it("is silent without a session and tells the state of an active one", async () => {
    const t = app(repo());
    expect(await note(t)).toBe("");
    await t.call("experiments.init", { ...OPEN, goal: "cut latency" });
    const text = await note(t);
    expect(text).toContain("Experiment loop active: Speed. Goal: cut latency");
    expect(text).toContain("latency_ms (lower is better)");
    expect(text).toContain("experiments.run");
  });

  it("follows the loop: pending run, recent runs, notes and ideas", async () => {
    const { t, write } = await started();
    await t.call("experiments.run", {});
    expect(await note(t)).toContain("Run #1 finished but is not logged");
    await t.call("experiments.log", { status: "keep", description: "baseline" });
    write("value.txt", "90\n");
    await t.call("experiments.run", {});
    await t.call("experiments.log", { status: "keep", description: "tighter loop" });
    await t.call("experiments.notes", { body: "the cache is cold", appendIdea: "batch writes" });
    const text = await note(t);
    expect(text).toContain("- #2 keep 90 ms (+10.0%) tighter loop");
    expect(text).toContain("the cache is cold");
    expect(text).toContain("- batch writes");
    expect(text).not.toContain("not logged");
  });

  it("injectState: false silences it", async () => {
    const { t } = await started({ injectState: false });
    expect(await note(t)).toBe("");
  });

  it("recentInPrompt changes how many runs it lists", async () => {
    const { t, write } = await started({ recentInPrompt: 1 });
    for (const [i, value] of ["100", "90", "80"].entries()) {
      write("value.txt", `${value}\n`);
      await t.call("experiments.run", {});
      await t.call("experiments.log", { status: "keep", description: `step ${i}` });
    }
    const one = await note(t);
    expect(one).toContain("step 2");
    expect(one).not.toContain("step 1");
    t.nextConfig({ recentInPrompt: 0 });
    expect(await note(t)).not.toContain("Recent runs");
    t.nextConfig({ recentInPrompt: 3 });
    expect(await note(t)).toContain("step 0");
  });

  it("says when the run limit is reached, and stops when the person stops the session", async () => {
    const { t } = await started({ maxRuns: 1 });
    await t.call("experiments.run", {});
    await t.call("experiments.log", { status: "keep", description: "baseline" });
    expect(await note(t)).toContain("run limit (1) is reached");
    await t.command("stop");
    expect(await note(t)).toBe("");
  });
});

describe("panel", () => {
  it("explains itself without a session", async () => {
    const t = app(repo());
    await t.command();
    expect(t.texts().join("\n")).toContain("experiments.init");
    expect(t.buttons()).toEqual(["refresh"]);
  });

  it("shows the session, its runs and the progress against the limit", async () => {
    const { t, write } = await started({ maxRuns: 4 });
    await t.call("experiments.run", {});
    await t.call("experiments.log", { status: "keep", description: "baseline" });
    write("value.txt", "60\n");
    await t.call("experiments.run", {});
    await t.call("experiments.log", { status: "discard", description: "meh" });
    await t.command();
    const nodes = flat(t.latest());
    expect(nodes.find((n) => n.kind === "progress")).toMatchObject({ value: 2, max: 4 });
    const table = nodes.find((n) => n.kind === "table");
    expect(table).toMatchObject({
      rows: [expect.arrayContaining(["2", "discard"]), expect.arrayContaining(["1", "keep"])],
    });
    expect(t.texts().join("\n")).toContain("Speed");
    expect(t.buttons()).toEqual(["stop", "refresh"]);
  });

  it("runsShown changes how many rows it draws", async () => {
    const { t, write } = await started({ runsShown: 1 });
    for (const value of ["100", "90", "80"]) {
      write("value.txt", `${value}\n`);
      await t.call("experiments.run", {});
      await t.call("experiments.log", { status: "keep", description: `v${value}` });
    }
    const rows = async () => {
      await t.command();
      return flat(t.latest()).flatMap((n) => (n.kind === "table" ? n.rows : []));
    };
    expect(await rows()).toHaveLength(1);
    expect(t.texts().join("\n")).toContain("2 earlier runs not shown");
    t.nextConfig({ runsShown: 3 });
    expect(await rows()).toHaveLength(3);
  });

  it("stops and resumes with the buttons and the command", async () => {
    const { t } = await started();
    await t.command();
    await t.press("stop");
    expect(t.buttons()).toEqual(["resume", "refresh"]);
    expect(t.texts().join("\n")).toContain("Session stopped");
    await t.press("resume");
    expect(t.buttons()).toEqual(["stop", "refresh"]);
    await t.command("stop");
    expect(t.texts().join("\n")).toContain("Session stopped");
    await t.command("stop");
    expect(t.texts().join("\n")).toContain("already stopped");
    await expect(t.command("explode")).rejects.toThrow("Use /experiments");
  });
});
