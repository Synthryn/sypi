import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { cleanup, project, app } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(() => vi.useRealTimers());
afterEach(cleanup);
const live: ReturnType<typeof app>[] = [];
const start = (root: string, config: unknown = null) => {
  const created = app(root, config);
  live.push(created);
  return created;
};
afterEach(() => live.splice(0).forEach((item) => item.consumer.jobs.shutdown()));

describe("tasks.list", () => {
  it("returns a table row per task with its id, command and favorite column, favorites first", async () => {
    const run = start(project(), { favorites: ["noisy"] });
    const result = await run.call("tasks.list", {});
    expect(result["columns"]).toEqual(["task", "command", "about", "last run", "fav"]);
    const rows = result["rows"] as string[][];
    expect(rows.map((row) => row[0])).toEqual(["make:noisy", "make:ok", "make:fail", "make:slow"]);
    expect(rows[0]).toEqual(["make:noisy", "make noisy", "Print a lot", "", "yes"]);
    expect(result["count"]).toBe(4);
  });
  it("filters by source and text", async () => {
    const run = start(
      project({ Makefile: "a:\n\t@true\nb: ## Bee\n\t@true\n", justfile: "c:\n  true\n" }),
    );
    expect(
      ((await run.call("tasks.list", { source: "just" }))["rows"] as string[][]).map((r) => r[0]),
    ).toEqual(["just:c"]);
    expect(
      ((await run.call("tasks.list", { filter: "bee" }))["rows"] as string[][]).map((r) => r[0]),
    ).toEqual(["make:b"]);
  });
  it("says what it looked for when there are none, and refuses unknown arguments", async () => {
    const run = start(project({}));
    expect((await run.call("tasks.list", {}))["summary"]).toContain("No tasks found");
    await expect(run.call("tasks.list", { nope: 1 })).rejects.toThrow("Invalid input");
  });
});

describe("tasks.run", () => {
  it("runs a task to completion and returns the command card fields", async () => {
    const run = start(project());
    const result = await run.call("tasks.run", { name: "ok", args: ["V=1"] });
    expect(result).toMatchObject({
      status: "exited",
      exitCode: 0,
      command: "make ok V=1",
      stdout: "built ok V=1\n",
      stderr: "warned\n",
      refused: false,
      task: "make:ok",
    });
  });
  it("returns a failing exit code as a result, not an error", async () => {
    const run = start(project());
    expect(await run.call("tasks.run", { name: "make:fail" })).toMatchObject({
      status: "exited",
      exitCode: 3,
      stderr: "boom\n",
    });
  });
  it("leaves a slow task running after waitSeconds, then tasks.output waits and tasks.stop ends it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const run = start(project(), { waitSeconds: 1 });
    const waiting = run.call("tasks.run", { name: "slow" });
    await eventually(() =>
      expect(run.consumer.jobs.get("t1")?.stdout.includes("started") === true).toBe(true),
    );
    await vi.advanceTimersByTimeAsync(1000);
    const running = await waiting;
    expect(running).toMatchObject({ status: "running", exitCode: null, stdout: "started\n" });
    const job = String(running["job"]);
    vi.useRealTimers();
    expect(await run.call("tasks.output", { job })).toMatchObject({ status: "running" });
    expect(await run.call("tasks.stop", { job })).toMatchObject({ status: "stopped", job });
    expect(await run.call("tasks.output", { job })).toMatchObject({ status: "stopped" });
  });
  it("background returns at once, and tasks.output waitSeconds waits for the end", async () => {
    const run = start(project());
    const started = await run.call("tasks.run", { name: "ok", background: true });
    expect(started["job"]).toBe("t1");
    expect(await run.call("tasks.output", { job: "t1", waitSeconds: 60 })).toMatchObject({
      status: "exited",
      exitCode: 0,
    });
  });
  it("readyLog and readyPort return as soon as a server is up, and say when it never came up", async () => {
    const run = start(project(), { waitSeconds: 30 });
    // Both return long before the 30 s wait: the default test timeout is shorter.
    expect(await run.call("tasks.run", { name: "slow", readyLog: "^start" })).toMatchObject({
      status: "running",
      ready: true,
    });
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    expect(await run.call("tasks.run", { name: "slow", readyPort: port })).toMatchObject({
      status: "running",
      ready: true,
    });
    server.close();
    const quick = start(project(), { waitSeconds: 1 });
    expect(await quick.call("tasks.run", { name: "slow", readyLog: "never" })).toMatchObject({
      status: "running",
      ready: false,
    });
    expect(await run.call("tasks.run", { name: "ok", readyLog: "never" })).toMatchObject({
      status: "exited",
      ready: false,
    });
    expect(await quick.call("tasks.run", { name: "ok", readyLog: "(" })).toMatchObject({
      refused: true,
      stderr: "readyLog is not a valid regular expression",
    });
    expect(await run.call("tasks.run", { name: "ok" })).not.toHaveProperty("ready");
  });
  it("waitSeconds changes how long a call waits", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const run = start(project(), { waitSeconds: 1 });
    let returned = false;
    const waiting = run.call("tasks.run", { name: "slow" }).finally(() => (returned = true));
    await eventually(() => expect(vi.getTimerCount() === 2).toBe(true));
    await vi.advanceTimersByTimeAsync(999);
    expect(returned).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await waiting).toMatchObject({ status: "running" });
  });
  it("a cancelled call stops the task it was waiting for", async () => {
    const run = start(project(), { waitSeconds: 30 });
    const controller = new AbortController();
    const waiting = run.call("tasks.run", { name: "slow" }, 60000, controller.signal);
    await eventually(() => expect(run.consumer.jobs.get("t1") !== undefined).toBe(true));
    controller.abort();
    const result = await waiting;
    await eventually(() =>
      expect(run.consumer.jobs.get(String(result["job"]))?.status !== "running").toBe(true),
    );
    expect(run.consumer.jobs.get(String(result["job"]))?.status).toBe("stopped");
  });
  it("refuses, with the reason in the result, an unknown task, an ambiguous name, a bad argument, a stopped plugin", async () => {
    const run = start(project({ Makefile: "build:\n\t@true\n", justfile: "build:\n  true\n" }));
    expect(await run.call("tasks.run", { name: "nope" })).toMatchObject({
      refused: true,
      stderr: 'No task "nope". Use tasks.list for the project\'s tasks.',
    });
    expect(await run.call("tasks.run", { name: "build" })).toMatchObject({
      refused: true,
      stderr: 'Several tasks are named "build": make:build, just:build. Use one of these ids.',
    });
    expect(await run.call("tasks.run", { name: "make:build", args: [1] })).toMatchObject({
      refused: true,
    });
    expect(await run.call("tasks.output", { job: "t9" })).toMatchObject({ refused: true });
    run.nextConfig({ enabled: false });
    expect(await run.call("tasks.run", { name: "make:build" })).toMatchObject({
      refused: true,
      stderr: "The task runner is turned off in its settings.",
    });
  });
  it("refuses beyond maxRunning", async () => {
    const run = start(project(), { maxRunning: 1 });
    await run.call("tasks.run", { name: "slow", background: true });
    expect(await run.call("tasks.run", { name: "ok" })).toMatchObject({ refused: true });
  });
});

describe("the request hook", () => {
  it("tells the model once about a background task that finished, and not when announcing is off", async () => {
    const run = start(project());
    await run.call("tasks.run", { name: "ok", background: true });
    await eventually(() => expect(run.consumer.jobs.get("t1")?.status === "exited").toBe(true));
    const first = await run.hook("r1", ["base"]);
    if (first.status !== "replaced") throw new Error("expected the instructions to be replaced");
    const lines = first.value.instructions;
    expect(lines[0]).toBe("base");
    expect(lines[1]).toMatch(
      /^Background task t1 \(make ok\) exit 0 · [\d.]+ s\. Use tasks\.output with job t1/,
    );
    expect(await run.hook("r1", ["base"])).toEqual(first);
    expect(await run.hook("r2", ["base"])).toEqual({ status: "unchanged" });
  });
  it("stays quiet for a task whose result the model already has, and when announceFinished is false", async () => {
    const run = start(project());
    await run.call("tasks.run", { name: "ok" });
    expect(await run.hook("r1")).toEqual({ status: "unchanged" });
    const quiet = start(project(), { announceFinished: false });
    await quiet.call("tasks.run", { name: "ok", background: true });
    await eventually(() => expect(quiet.consumer.jobs.get("t1")?.status === "exited").toBe(true));
    expect(await quiet.hook("r1")).toEqual({ status: "unchanged" });
  });
});
