import { chmodSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS, configuration } from "../src/config.ts";
import { argvOf, discover } from "../src/discover.ts";
import { Jobs, Refusal, textOf } from "../src/jobs.ts";
import { cleanup, project } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(() => vi.useRealTimers());
afterEach(cleanup);
const live: Jobs[] = [];
afterEach(() => live.splice(0).forEach((jobs) => jobs.shutdown()));

function setup(config: unknown = {}) {
  const root = project();
  const jobs = new Jobs(root);
  live.push(jobs);
  const settings = configuration(config);
  const start = (name: string, args: string[] = []) => {
    const task = discover(root, settings).find((item) => item.name === name);
    if (!task) throw new Error(`no task ${name}`);
    return jobs.start(task, argvOf(task, args), settings, "s1");
  };
  return { jobs, start };
}

describe("a task's run", () => {
  it("captures stdout and stderr apart with the exit code and the command line", async () => {
    const { jobs, start } = setup();
    const job = start("ok", ["V=1"]);
    await jobs.wait(job.id, 60_000);
    expect(job).toMatchObject({ status: "exited", exitCode: 0, command: "make ok V=1" });
    expect(textOf(job.stdout)).toBe("built ok V=1\n");
    expect(textOf(job.stderr)).toBe("warned\n");
    expect(job.endedAt).not.toBeNull();
  });
  it("reports a failing exit code", async () => {
    const { jobs, start } = setup();
    const job = start("fail");
    await jobs.wait(job.id, 60_000);
    expect(job).toMatchObject({ status: "exited", exitCode: 3 });
  });
  it("fails to start with a clear message when the program is missing", async () => {
    const { jobs } = setup();
    const job = jobs.start(
      {
        id: "x:y",
        name: "y",
        source: "make",
        base: ["no-such-program-xyz"],
        separator: [],
        description: "",
      },
      ["no-such-program-xyz"],
      DEFAULTS,
      "s1",
    );
    await jobs.wait(job.id, 60_000);
    expect(job.status).toBe("failed");
    expect(textOf(job.stderr)).toBe("no-such-program-xyz: command not found");
  });
});

describe("environment", () => {
  const run = (config: unknown, base: string[]) => {
    const { jobs } = setup();
    const job = jobs.start(
      { id: "x:y", name: "y", source: "make", base, separator: [], description: "" },
      base,
      configuration(config),
      "s1",
    );
    return { jobs, job };
  };
  it("does not hand on the runtime's variables", async () => {
    process.env["SYPI_TASK_RUNNER_TEST_SECRET"] = "hunter2";
    try {
      // Count instead of printing the environment: a long PATH would push lines out of the kept tail.
      const { jobs, job } = run({}, ["sh", "-c", "env | grep -c '^PATH='; env | grep -c hunter2"]);
      await jobs.wait(job.id, 60_000);
      expect(textOf(job.stdout)).toBe("1\n0\n");
    } finally {
      delete process.env["SYPI_TASK_RUNNER_TEST_SECRET"];
    }
  });
  it("the path setting adds folders where programs are found", async () => {
    const tools = project({ "bin/hello-tool": "#!/bin/sh\necho hello from tool\n" });
    chmodSync(join(tools, "bin", "hello-tool"), 0o755);
    const without = run({}, ["hello-tool"]);
    await without.jobs.wait(without.job.id, 60_000);
    expect(without.job.status).toBe("failed");
    const found = run({ path: [join(tools, "bin")] }, ["hello-tool"]);
    await found.jobs.wait(found.job.id, 60_000);
    expect(textOf(found.job.stdout)).toBe("hello from tool\n");
  });
});

describe("output limit", () => {
  it("keeps the end of the output and says it cut the start; outputBytes changes how much", async () => {
    const small = setup({ outputBytes: 1000 });
    const job = small.start("noisy");
    await small.jobs.wait(job.id, 60_000);
    expect(job.truncated).toBe(true);
    expect(textOf(job.stdout).length).toBeLessThanOrEqual(1000);
    expect(textOf(job.stdout).trimEnd().endsWith("line 399")).toBe(true);
    const large = setup({ outputBytes: 24000 });
    const all = large.start("noisy");
    await large.jobs.wait(all.id, 60_000);
    expect(all.truncated).toBe(false);
    expect(textOf(all.stdout)).toContain("line 0\n");
  });
});

describe("stopping", () => {
  it("stop ends a running task and marks it stopped", async () => {
    const { jobs, start } = setup();
    const job = start("slow");
    await eventually(() => expect(textOf(job.stdout).includes("started")).toBe(true));
    expect(jobs.stop(job.id)).toBe(true);
    await jobs.wait(job.id, 60_000);
    expect(job.status).toBe("stopped");
    expect(jobs.stop(job.id)).toBe(false);
  });
  it("a task that runs past timeoutSeconds is stopped and marked timed out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { jobs, start } = setup({ timeoutSeconds: 1 });
    const job = start("slow");
    await vi.advanceTimersByTimeAsync(1000);
    await jobs.wait(job.id, 60_000);
    expect(job).toMatchObject({ status: "timed_out", exitCode: null });
    expect(job.signal).toBe("SIGTERM");
  });
  it("wait returns at its time limit with the task still running, and on abort", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { jobs, start } = setup();
    const job = start("slow");
    const limited = jobs.wait(job.id, 100);
    await vi.advanceTimersByTimeAsync(100);
    await limited;
    expect(job.status).toBe("running");
    const controller = new AbortController();
    const aborted = jobs.wait(job.id, 10_000, controller.signal);
    controller.abort();
    await aborted;
    expect(job.status).toBe("running");
  });
});

describe("service names", () => {
  it("derives a valid, unused name from any task name", () => {
    const { jobs, start } = setup();
    expect(jobs.nameFor("build")).toBe("build");
    expect(jobs.nameFor("t12")).toBe("t12-2");
    expect(jobs.nameFor("!!!")).toBe("task");
    expect(jobs.nameFor("x".repeat(60))).toHaveLength(28);
    const job = start("slow");
    jobs.promote(job.id, jobs.nameFor("slow"), configuration({}));
    expect(jobs.nameFor("slow")).toBe("slow-2");
  });
});

describe("limits", () => {
  it("refuses a new task beyond maxRunning and takes it once one ended", async () => {
    const { jobs, start } = setup({ maxRunning: 1 });
    const first = start("slow");
    expect(() => start("ok")).toThrow(Refusal);
    jobs.stop(first.id);
    await jobs.wait(first.id, 60_000);
    const second = start("ok");
    await jobs.wait(second.id, 60_000);
    expect(second.exitCode).toBe(0);
  });
  it("lists a session's jobs and the latest job of a task", async () => {
    const { jobs, start } = setup();
    const a = start("ok");
    await jobs.wait(a.id, 60_000);
    const b = start("ok");
    await jobs.wait(b.id, 60_000);
    expect(jobs.list("s1").map((job) => job.id)).toEqual([a.id, b.id]);
    expect(jobs.list("other")).toEqual([]);
    expect(jobs.last("make:ok")?.id).toBe(b.id);
  });
});
