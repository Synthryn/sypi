import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, project, scope } from "./helpers.ts";

afterEach(cleanup);
const run = (
  box: ReturnType<typeof app>,
  input: Record<string, unknown>,
  signal = new AbortController().signal,
  remainingMs = 60000,
) => box.profiler.invoke("occurrence", scope, "profile.run", input as never, remainingMs, signal);
const read = (box: ReturnType<typeof app>, file: string) =>
  box.profiler.invoke(
    "occurrence",
    scope,
    "profile.read",
    { file },
    60000,
    new AbortController().signal,
  );

describe("profile.run with Node", () => {
  it("profiles a command: top functions, a call tree and a flame graph picture", async () => {
    const p = project();
    const box = app(p.workspace, p.data);
    const result = await run(box, { command: `${process.execPath} spin.js` });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("node-cpu");
    expect(result.exitCode).toBe(0);
    expect(result.rows[0]?.[0]).toBe("spin");
    expect(Number(result.rows[0]?.[1])).toBeGreaterThan(100_000);
    expect(result.tree).toContain("spin");
    expect(result.paths).toHaveLength(1);
    expect(
      readFileSync(result.paths[0] ?? "")
        .subarray(1, 4)
        .toString("latin1"),
    ).toBe("PNG");
    expect(result.file).toMatch(/\.cpuprofile$/u);
  });

  it("shows the run in the Jobs tray and reports how it ended", async () => {
    const p = project();
    const box = app(p.workspace, p.data);
    await run(box, { command: `${process.execPath} spin.js` });
    expect(box.effects[0]).toMatchObject({ kind: "job.register", stoppable: true });
    expect(box.jobs.at(-1)).toMatchObject({ status: "exited", exitCode: 0 });
    const quiet = app(p.workspace, p.data, { hostJobs: false });
    await run(quiet, { command: `${process.execPath} spin.js` });
    expect(quiet.effects).toEqual([]);
  });

  it("follows the settings: functions listed, flame graph on or off", async () => {
    const p = project();
    const command = `${process.execPath} spin.js`;
    const one = await run(app(p.workspace, p.data, { topFunctions: 1 }), { command });
    expect(one.rows).toHaveLength(1);
    const none = await run(app(p.workspace, p.data, { flame: false }), { command });
    expect(none.paths).toEqual([]);
    expect(none.rows.length).toBeGreaterThan(1);
  });

  it("reports a command that wrote no profile, with its exit code and output", async () => {
    const p = project();
    const result = await run(app(p.workspace, p.data), {
      command: "sh -c 'echo hi; exit 3'",
      kind: "node-cpu",
    });
    expect(result).toMatchObject({ ok: false, exitCode: 3 });
    expect(result.output).toContain("hi");
    expect(result.summary).toContain("exit 3");
  });

  it("still profiles a command that exits with an error, and says so", async () => {
    const p = project();
    const result = await run(app(p.workspace, p.data), {
      command: `${process.execPath} -e "setTimeout(() => process.exit(2), 50)"`,
    });
    expect(result).toMatchObject({ ok: true, exitCode: 2 });
    expect(result.summary).toContain("the command exited with 2");
  });

  it("says when the program is not installed", async () => {
    const p = project();
    const result = await run(app(p.workspace, p.data), { command: "no-such-program-xyz --flag" });
    expect(result.ok).toBe(false);
    expect(result.summary).toContain("no-such-program-xyz is not installed");
  });

  it("stops a run when the call is cancelled, and tells the Jobs tray", async () => {
    const p = project();
    const box = app(p.workspace, p.data);
    const controller = new AbortController();
    const pending = run(box, { command: `${process.execPath} idle.js` }, controller.signal);
    setTimeout(() => controller.abort(), 500);
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.summary).toContain("The run was stopped");
    expect(box.jobs.at(-1)?.status).toBe("cancelled");
  });

  it("stops a run from the Jobs tray", async () => {
    const p = project();
    const box = app(p.workspace, p.data);
    const pending = run(box, { command: `${process.execPath} idle.js` });
    setTimeout(() => box.profiler.stopFromHost("p1"), 500);
    expect((await pending).summary).toContain("The run was stopped");
  });

  it("stops a command that outlives the time it was given", async () => {
    const p = project();
    const result = await run(
      app(p.workspace, p.data),
      { command: `${process.execPath} idle.js` },
      undefined,
      3000,
    );
    expect(result.summary).toContain("past the time limit");
  });
});

describe("other profilers", () => {
  it("reads py-spy's output with the sampling rate as microseconds", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { path: [p.bin] });
    const result = await run(box, { command: "python3 app.py" });
    expect(result).toMatchObject({ ok: true, kind: "python", unit: "us", total: 500000 });
    expect(result.rows[0]).toEqual(["work", "300000", "300000", "60.0%", "60.0%", "app.py:9"]);
  });

  it("refuses kind go for anything but go test", async () => {
    const p = project();
    const result = await run(app(p.workspace, p.data), { command: "./server", kind: "go" });
    expect(result.ok).toBe(false);
    expect(result.summary).toContain("go test");
  });

  it("refuses a kind that does not exist and a call with extra arguments", async () => {
    const p = project();
    expect((await run(app(p.workspace, p.data), { command: "x", kind: "magic" })).summary).toBe(
      "Invalid kind",
    );
    expect((await run(app(p.workspace, p.data), { command: "x", extra: 1 })).summary).toBe(
      "Invalid input",
    );
  });

  it("does nothing while turned off", async () => {
    const p = project();
    const result = await run(app(p.workspace, p.data, { enabled: false }), {
      command: "node spin.js",
    });
    expect(result.summary).toContain("turned off");
  });
});

describe("profile.read", () => {
  it("reads a profile in the workspace into the same report", async () => {
    const p = project();
    const result = await read(app(p.workspace, p.data), "app.cpuprofile");
    expect(result).toMatchObject({ ok: true, kind: "file", total: 6000 });
    expect(result.rows.map((row) => row[0])).toEqual(["hot", "main", "cold"]);
    expect(result.rows[0]).toEqual(["hot", "4000", "4000", "66.7%", "66.7%", "/app/main.js:20"]);
    expect(existsSync(result.paths[0] ?? "")).toBe(true);
  });

  it("includes idle time when the setting says so", async () => {
    const p = project();
    const result = await read(app(p.workspace, p.data, { includeIdle: true }), "app.cpuprofile");
    expect(result.total).toBe(8000);
  });

  it("refuses files outside the workspace, missing files and folders", async () => {
    const p = project();
    const box = app(p.workspace, p.data);
    expect((await read(box, `${p.root}/outside.cpuprofile`)).summary).toContain(
      "Only files in the workspace",
    );
    expect((await read(box, "../outside.cpuprofile")).summary).toContain(
      "Only files in the workspace",
    );
    expect((await read(box, "nope.cpuprofile")).summary).toContain("No file");
    expect((await read(box, ".")).summary).toMatch(/Only files|not a file/u);
  });

  it("explains a file that is not a profile", async () => {
    const p = project();
    const box = app(p.workspace, p.data);
    expect((await read(box, "spin.js")).summary).toContain("No collapsed stacks");
  });

  it("keeps only the newest runs in its data folder", async () => {
    const p = project();
    const box = app(p.workspace, p.data, { keepRuns: 2 });
    const paths: string[] = [];
    for (let i = 0; i < 4; i += 1) paths.push((await read(box, "app.cpuprofile")).paths[0] ?? "");
    expect(paths.map((path) => existsSync(path))).toEqual([false, false, true, true]);
  });
});
