import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import { Engine } from "../src/engine.ts";
import { Store } from "../src/store.ts";
import { BENCH, cleanup, data, gitOf, OPEN, repo } from "./helpers.ts";

afterEach(cleanup);

const setup = (config: Partial<Configuration> = {}) => {
  const root = repo();
  const dir = data();
  const engine = new Engine(new Store(dir, root), root);
  const cfg: Configuration = { ...DEFAULTS, ...config };
  const write = (name: string, text: string) => writeFileSync(join(root, name), text);
  return {
    root,
    dir,
    engine,
    cfg,
    write,
    init: (extra: object = {}) => engine.init({ ...OPEN, ...extra }, cfg),
    run: () => engine.run({}, cfg, 60000),
    log: (status: string, extra: object = {}) =>
      engine.log({ status, description: `try ${status}`, ...extra }, cfg),
    commits: () => gitOf(root, "log", "--format=%s").trim().split("\n"),
    branch: () => gitOf(root, "rev-parse", "--abbrev-ref", "HEAD").trim(),
  };
};

describe("init", () => {
  it("opens a session on its own branch", async () => {
    const t = setup();
    const out = await t.init();
    expect(out).toMatchObject({
      refused: false,
      session: "Speed",
      segment: 1,
      branch: "experiments/speed",
    });
    expect(t.branch()).toBe("experiments/speed");
  });

  it("stays on the current branch when asked", async () => {
    const t = setup({ createBranch: false });
    await t.init();
    expect(t.branch()).toBe("main");
  });

  it("uses the configured branch prefix", async () => {
    const t = setup({ branchPrefix: "lab/" });
    await t.init();
    expect(t.branch()).toBe("lab/speed");
  });

  it("refuses a tree with uncommitted tracked changes unless allowed", async () => {
    const t = setup();
    t.write("app.ts", "changed\n");
    await expect(t.init()).rejects.toThrow("uncommitted changes");
    const lenient = setup({ allowDirty: true });
    lenient.write("app.ts", "changed\n");
    await expect(lenient.init()).resolves.toMatchObject({ refused: false });
  });

  it("refuses a workspace that is not a repository", async () => {
    const t = setup();
    const outside = new Engine(new Store(data(), data()), data());
    await expect(outside.init(OPEN, t.cfg)).rejects.toThrow("not a git repository");
  });

  it("needs a command for a new session", async () => {
    const t = setup();
    await expect(t.engine.init({ name: "x" }, t.cfg)).rejects.toThrow("command is required");
  });

  it("reconfigures the same session but fixes the benchmark within a segment", async () => {
    const t = setup();
    await t.init();
    const again = await t.init({ goal: "go faster", scopePaths: ["src"], command: undefined });
    expect(again).toMatchObject({ refused: false });
    expect(t.engine.store.get()).toMatchObject({ goal: "go faster", scopePaths: ["src"] });
    await expect(t.init({ command: "echo METRIC latency_ms=1" })).rejects.toThrow("newSegment");
    await expect(t.init({ direction: "higher" })).rejects.toThrow("newSegment");
  });

  it("starts a fresh baseline with newSegment", async () => {
    const t = setup();
    await t.init();
    await t.run();
    await t.log("keep");
    const out = await t.init({ newSegment: true, command: "echo METRIC latency_ms=5" });
    expect(out).toMatchObject({ segment: 2 });
    await t.run();
    await t.log("keep");
    const results = t.engine.results({});
    expect(results).toMatchObject({ count: 1 });
    expect(t.engine.results({ segment: 1 })).toMatchObject({ count: 1 });
  });

  it("replaces a session of another name", async () => {
    const t = setup();
    await t.init();
    const out = (await t.init({ name: "Memory" })) as { message: string };
    expect(out.message).toContain('replaced "Speed"');
    expect(t.engine.store.get()?.runs).toEqual([]);
  });
});

describe("run and log", () => {
  it("reads the metric, extras and the benchmark's own notes", async () => {
    const t = setup();
    await t.init();
    const out = await t.run();
    expect(out).toMatchObject({
      status: "ok",
      run: 1,
      metric: "100",
      exitCode: 0,
      metrics: ["memory_mb=64"],
      asi: ["idea=run-1"],
    });
  });

  it("keeps by committing exactly the changed files, never a user's untracked file", async () => {
    const t = setup();
    await t.init();
    await t.run();
    await t.log("keep");
    t.write("value.txt", "80\n");
    t.write("new.ts", "export {};\n");
    const out = await t.run();
    expect(out).toMatchObject({ metric: "80", changed: ["new.ts", "value.txt"] });
    const kept = await t.log("keep", { asi: ["hypothesis=smaller"] });
    expect(kept).toMatchObject({ run: 2, best: "80", baseline: "100", change: "+20.0%" });
    expect(t.commits()[0]).toMatch(/^experiment\(#2\): try keep/u);
    expect(gitOf(t.root, "status", "--porcelain").trim()).toBe("?? scratch.md");
    expect(gitOf(t.root, "show", "--format=%B", "-s", "HEAD")).toContain("latency_ms: 80 ms");
    expect(gitOf(t.root, "show", "--format=%B", "-s", "HEAD")).toContain("hypothesis=smaller");
  });

  it("discard puts files back, removes new ones and leaves the user's untracked file", async () => {
    const t = setup();
    await t.init();
    await t.run();
    await t.log("keep");
    t.write("value.txt", "500\n");
    t.write("junk.ts", "x\n");
    t.write("scratch.md", "edited by user\n");
    await t.run();
    const out = await t.log("discard");
    expect(out).toMatchObject({ status: "discard", changed: ["junk.ts", "value.txt"] });
    expect(readFileSync(join(t.root, "value.txt"), "utf8")).toBe("100\n");
    expect(existsSync(join(t.root, "junk.ts"))).toBe(false);
    expect(readFileSync(join(t.root, "scratch.md"), "utf8")).toBe("edited by user\n");
    expect(t.commits()).toEqual(["start"]);
  });

  it("restores a deleted file and an added-to-index file on crash", async () => {
    const t = setup();
    await t.init();
    await t.run();
    await t.log("keep");
    gitOf(t.root, "rm", "-q", "app.ts");
    t.write("staged.ts", "s\n");
    gitOf(t.root, "add", "staged.ts");
    t.write("fail.txt", "");
    const run = await t.run();
    expect(run).toMatchObject({ status: "failed", exitCode: 4 });
    expect(run).toMatchObject({ message: expect.stringContaining("Log it as crash") });
    await t.log("crash");
    expect(existsSync(join(t.root, "app.ts"))).toBe(true);
    expect(existsSync(join(t.root, "staged.ts"))).toBe(false);
    expect(existsSync(join(t.root, "fail.txt"))).toBe(false);
  });

  it("leaves the files in place when revertOnDiscard is off", async () => {
    const t = setup({ revertOnDiscard: false });
    await t.init();
    await t.run();
    await t.log("keep");
    t.write("value.txt", "500\n");
    await t.run();
    await t.log("discard");
    expect(readFileSync(join(t.root, "value.txt"), "utf8")).toBe("500\n");
  });

  it("refuses to keep a failed run or one without a metric, and logging twice", async () => {
    const t = setup();
    await t.init({ command: "echo hello" });
    expect(await t.run()).toMatchObject({ status: "no_metric", metric: "" });
    await expect(t.log("keep")).rejects.toThrow("needs a metric");
    expect(await t.log("keep", { metric: "7.5" })).toMatchObject({ metric: "7.5" });
    await expect(t.log("keep")).rejects.toThrow("Nothing to log");
    await t.init({ newSegment: true, command: BENCH });
    t.write("fail.txt", "");
    await t.run();
    await expect(t.log("keep", { metric: "1" })).rejects.toThrow("failed");
  });

  it("uses the commit prefix, and skipHooks gets past a failing commit hook", async () => {
    const t = setup({ commitPrefix: "try", skipHooks: true });
    await t.init();
    await t.run();
    writeFileSync(join(t.root, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    t.write("value.txt", "90\n");
    await t.log("keep");
    expect(t.commits()[0]).toMatch(/^try\(#1\)/u);
  });

  it("turns a failing commit into a refusal that keeps the run pending", async () => {
    const t = setup();
    await t.init();
    await t.run();
    writeFileSync(join(t.root, ".git/hooks/pre-commit"), "#!/bin/sh\necho nope >&2\nexit 1\n", {
      mode: 0o755,
    });
    t.write("value.txt", "90\n");
    await expect(t.log("keep")).rejects.toThrow("commit failed");
    expect(t.engine.store.get()?.pending).not.toBeNull();
    expect(t.engine.store.get()?.runs).toEqual([]);
  });

  it("records scope deviations and warns when a kept one has no justification", async () => {
    const t = setup();
    await t.init({ scopePaths: ["app.ts"], offLimits: ["value.txt"] });
    t.write("value.txt", "90\n");
    const run = await t.run();
    expect(run).toMatchObject({ deviations: ["value.txt"] });
    const out = (await t.log("keep")) as { message: string };
    expect(out.message).toContain("without a justification");
    t.write("value.txt", "80\n");
    await t.run();
    const justified = (await t.log("keep", { justification: "the benchmark reads it" })) as {
      message: string;
    };
    expect(justified.message).not.toContain("without a justification");
  });

  it("flags earlier runs out of the baseline and best", async () => {
    const t = setup();
    await t.init();
    await t.run();
    await t.log("keep");
    t.write("value.txt", "1\n");
    await t.run();
    await t.log("keep");
    t.write("value.txt", "60\n");
    await t.run();
    const out = await t.log("keep", { flagRuns: [2], flagReason: "hard-coded the number" });
    expect(out).toMatchObject({ best: "60", baseline: "100" });
    t.write("value.txt", "59\n");
    await t.run();
    await expect(t.log("keep", { flagRuns: [99] })).rejects.toThrow("no run #99");
  });

  it("warns about a kept run that is worse than an earlier kept one", async () => {
    const t = setup();
    await t.init();
    await t.run();
    await t.log("keep");
    t.write("value.txt", "50\n");
    await t.run();
    await t.log("keep");
    t.write("value.txt", "70\n");
    await t.run();
    const out = (await t.log("keep")) as { message: string };
    expect(out.message).toContain("better metric");
  });

  it("stops at the run limit", async () => {
    const t = setup({ maxRuns: 2 });
    await t.init();
    await t.run();
    await t.log("keep");
    await t.run();
    expect(((await t.log("discard")) as { message: string }).message).toContain("run limit (2)");
    await expect(t.run()).rejects.toThrow("run limit");
  });

  it("a session's own maxRuns beats the setting", async () => {
    const t = setup({ maxRuns: 50 });
    await t.init({ maxRuns: 1 });
    await t.run();
    await t.log("keep");
    await expect(t.run()).rejects.toThrow("run limit (1)");
  });

  it("times a benchmark out at the configured seconds", async () => {
    const t = setup({ timeoutSeconds: 1 });
    await t.init({ command: "sleep 20; echo METRIC latency_ms=1" });
    const out = await t.run();
    expect(out).toMatchObject({ status: "timed_out" });
    await expect(t.log("keep", { metric: "1" })).rejects.toThrow("failed");
  });

  it("returns only the configured end of the output", async () => {
    const t = setup({ outputBytes: 500 });
    await t.init({
      command:
        "i=0; while [ $i -lt 300 ]; do echo padding-line-$i; i=$((i+1)); done; echo METRIC latency_ms=2",
    });
    const out = (await t.run()) as { output: string };
    expect(out.output.length).toBeLessThanOrEqual(500);
    expect(out.output).toContain("padding-line-299");
  });

  it("is stopped and resumed by the person", async () => {
    const t = setup();
    await t.init();
    expect(t.engine.setActive(false)).toBe(true);
    await expect(t.run()).rejects.toThrow("stopped");
    expect(t.engine.setActive(true)).toBe(true);
    expect(await t.run()).toMatchObject({ run: 1 });
  });
});

describe("results and notes", () => {
  it("tabulates runs with the change from the baseline", async () => {
    const t = setup();
    await t.init();
    await t.run();
    await t.log("keep");
    t.write("value.txt", "75\n");
    await t.run();
    await t.log("keep");
    const table = t.engine.results({}) as { rows: string[][]; count: number; summary: string };
    expect(table.count).toBe(2);
    expect(table.rows[1]?.slice(0, 5)).toEqual(["2", "keep", "75 ms", "+25.0%", "try keep"]);
    expect(table.summary).toContain("best 75 ms (+25.0%)");
    expect((t.engine.results({ limit: 1 }) as { rows: unknown[] }).rows).toHaveLength(1);
  });

  it("keeps a playbook, an ideas backlog and can finish", async () => {
    const t = setup();
    await t.init();
    t.engine.notes({ body: "cache is hot", appendIdea: "try batching" });
    t.engine.notes({ appendIdea: "try pooling" });
    const out = t.engine.notes({ finish: true }) as {
      notes: string;
      ideas: string[];
      message: string;
    };
    expect(out).toMatchObject({ notes: "cache is hot", ideas: ["try batching", "try pooling"] });
    expect(out.message).toContain("finished");
    expect(t.engine.store.get()?.active).toBe(false);
  });

  it("survives a restart: the session is read back from the data folder", async () => {
    const t = setup();
    await t.init();
    await t.run();
    await t.log("keep");
    const again = new Store(t.dir, t.root);
    expect(again.get()?.runs).toHaveLength(1);
  });
});
