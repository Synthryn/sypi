import { chmodSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { resolveAdapter } from "../src/adapters.ts";
import { configuration, type Configuration } from "../src/config.ts";
import { DebugError, DebugSession } from "../src/session.ts";
import { runTool } from "../src/tools.ts";
import { FIXTURE, scratch } from "./helpers.ts";

const workspace = dirname(FIXTURE);
const sessions: DebugSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.end();
});

// No launch may be reported as still running only because the machine is slow.
const PATIENT = configuration({ timeoutSeconds: 60 });
const call = (config: Configuration = PATIENT, session = new DebugSession()) => {
  sessions.push(session);
  return { session, config, workspace, remainingMs: 60000 };
};

it("a node override that does not exist is explained, and so is a missing debugpy", () => {
  const nope = resolveAdapter("node", configuration({ node: "/no/such/node" }));
  expect(nope).toMatchObject({ problem: expect.stringContaining("not an executable file") });

  const home = scratch("py");
  const fake = join(home, "python3");
  writeFileSync(fake, "#!/bin/sh\nexit 1\n");
  chmodSync(fake, 0o755);
  const missing = resolveAdapter("python", configuration({ python: fake }));
  expect(missing).toMatchObject({
    problem: expect.stringContaining("python3 -m pip install debugpy"),
  });
  expect(resolveAdapter("python", configuration({ python: "/no/such/python" }))).toMatchObject({
    problem: expect.stringContaining("No python3"),
  });
});

it("rejects settings outside their range and unknown ones", () => {
  expect(() => configuration({ maxRows: 0 })).toThrow(/maxRows/u);
  expect(() => configuration({ nope: 1 })).toThrow(/unknown nope/u);
  expect(configuration({ maxRows: 7 }).maxRows).toBe(7);
});

it("breakpoint tables follow maxRows and say when rows were cut", async () => {
  const many = (config: Configuration) => {
    const c = call(config);
    for (const line of [1, 2, 3, 4])
      c.session.breakpoints.push({ file: FIXTURE, line, verified: false });
    return runTool("debug.breakpoints", { action: "list" }, c);
  };
  const all = await many(PATIENT);
  expect(all.rows).toHaveLength(4);
  expect(all.rows[0]?.[3]).toBe("waiting for launch");
  const cut = await many(configuration({ maxRows: 2 }));
  expect(cut.rows).toHaveLength(2);
  expect(cut.truncated).toBe(true);
});

it("setting, replacing and clearing breakpoints edits one list", async () => {
  const c = call();
  const set = (line: number, condition?: string) =>
    runTool(
      "debug.breakpoints",
      { action: "set", file: "app.js", line, ...(condition ? { condition } : {}) },
      c,
    );
  await set(2);
  await set(8, "i > 0");
  expect((await set(2, "b === 2")).rows.map((r) => (r[1] ?? "") + (r[2] ?? ""))).toEqual([
    "8if i > 0",
    "2if b === 2",
  ]);
  expect(
    (await runTool("debug.breakpoints", { action: "clear", file: "app.js", line: 8 }, c)).rows,
  ).toHaveLength(1);
  expect((await runTool("debug.breakpoints", { action: "clear" }, c)).rows).toHaveLength(0);
  expect(
    (await runTool("debug.breakpoints", { action: "exceptions", mode: "all" }, c)).summary,
  ).toContain("all");
});

it("refuses bad input before running anything", async () => {
  const c = call();
  await expect(runTool("debug.step", { kind: "sideways" }, c)).rejects.toThrow(DebugError);
  await expect(runTool("debug.stack", { surprise: 1 }, c)).rejects.toThrow("Invalid input");
  await expect(runTool("debug.launch", { program: "missing.js" }, c)).rejects.toThrow("not a file");
  await expect(runTool("debug.stack", {}, c)).rejects.toThrow("Nothing is being debugged");
  await expect(runTool("debug.breakpoints", { action: "set", file: "app.js" }, c)).rejects.toThrow(
    "file and line",
  );
});

it("a program still running when timeoutSeconds is up is reported as running", async () => {
  const dir = scratch("loop");
  writeFileSync(join(dir, "spin.cjs"), "setInterval(() => {}, 50);\n");
  const c = { ...call(), workspace: dir };
  const waited = vi.spyOn(c.session, "settled");
  const out = await runTool("debug.launch", { program: "spin.cjs", timeoutSeconds: 1 }, c);
  expect(out.state).toBe("running");
  expect(out.summary).toContain("running");
  expect(waited).toHaveBeenCalledWith(1000);
  expect((await runTool("debug.stop", {}, c)).state).toBe("terminated");
});

it("contextLines decides how much source a stop shows", async () => {
  const stopAt2 = async (contextLines: number) => {
    const c = call(configuration({ contextLines, timeoutSeconds: 60 }));
    c.session.breakpoints.push({ file: FIXTURE, line: 2, verified: false });
    const out = await runTool("debug.launch", { program: "app.js" }, c);
    await c.session.end();
    return out.text.split("\n").filter((line) => /^[> ] \d+ \|/u.test(line));
  };
  expect(await stopAt2(0)).toHaveLength(1);
  expect(await stopAt2(1)).toHaveLength(3);
});

it("hideInternalFrames decides whether Node.js internals appear in the stack table", async () => {
  const stackAt2 = async (hideInternalFrames: boolean) => {
    const c = call(configuration({ hideInternalFrames }));
    c.session.breakpoints.push({ file: FIXTURE, line: 2, verified: false });
    await runTool("debug.launch", { program: "app.js" }, c);
    const out = await runTool("debug.stack", {}, c);
    await c.session.end();
    return out;
  };
  const hidden = await stackAt2(true);
  const places = hidden.rows.map((row) => row[2]);
  expect(places.length).toBeGreaterThan(0);
  expect(places.every((place) => !place?.startsWith("node:"))).toBe(true);
  expect(hidden.summary).toContain("Node.js internal frames hidden");
  const all = await stackAt2(false);
  expect(all.rows.some((row) => row[2]?.startsWith("node:"))).toBe(true);
  expect(all.rows.length).toBeGreaterThan(hidden.rows.length);
});

it("evaluate finds globals when the program is stopped inside Node.js", async () => {
  const dir = scratch("internal");
  // Node throws this from its own argument check, whose frame cannot see `process`.
  writeFileSync(join(dir, "bad.cjs"), "process.nextTick(1);\n");
  const c = { ...call(), workspace: dir };
  c.session.exceptions = "uncaught";
  await runTool("debug.launch", { program: "bad.cjs" }, c);
  expect((await c.session.stack(1)).frames[0]?.source).toMatch(/^node:/u);
  const out = await runTool("debug.evaluate", { expression: "typeof process.pid" }, c);
  expect(out.summary).toContain("number");
});
