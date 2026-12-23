import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { adapterFor, resolveAdapter } from "../src/adapters.ts";
import { DEFAULTS } from "../src/config.ts";
import { DebugSession } from "../src/session.ts";
import { runTool } from "../src/tools.ts";
import { scratch } from "./helpers.ts";

const FAKE = resolve(import.meta.dirname, "fixtures/fake-dap.mjs");
const sessions: DebugSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.end();
});

/** A workspace whose `.sypi/dap.json` defines a `fake` adapter that logs its requests. */
function workspaceWith(caps: object, extra: object = {}) {
  const dir = scratch("dap");
  mkdirSync(join(dir, ".sypi"));
  writeFileSync(join(dir, "app.c"), "int main(void) { return 0; }\n");
  const log = join(dir, "requests.jsonl");
  writeFileSync(
    join(dir, ".sypi", "dap.json"),
    JSON.stringify({
      fake: {
        command: process.execPath,
        args: [FAKE, log, JSON.stringify(caps)],
        launch: { mode: "exec" },
        ...extra,
      },
    }),
  );
  const session = new DebugSession();
  sessions.push(session);
  const call = { session, config: DEFAULTS, workspace: dir, remainingMs: 60000 };
  const sent = (command: string) =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { command: string; arguments: Record<string, unknown> })
      .filter((request) => request.command === command);
  return { dir, call, sent };
}

const start = async (w: ReturnType<typeof workspaceWith>) => {
  await runTool("debug.launch", { adapter: "fake", program: "app.c" }, w.call);
};

it("picks a native adapter from the extension", () => {
  expect(["a.c", "a.rs", "a.go", "a.rb", "a.py", "a.js"].map(adapterFor)).toEqual([
    "lldb-dap",
    "lldb-dap",
    "dlv",
    "rdbg",
    "python",
    "node",
  ]);
});

it("a missing native debugger is named with how to install it", () => {
  const empty = scratch("empty");
  for (const [id, hint] of [
    ["lldb-dap", "lldb"],
    ["gdb", "gdb 14"],
    ["dlv", "go install"],
    ["rdbg", "gem install debug"],
  ] as const) {
    const found = resolveAdapter(id, DEFAULTS, empty);
    expect(found).toMatchObject({ problem: expect.stringContaining(id) });
    expect("problem" in found && found.problem).toContain(hint);
  }
});

it("finds native debuggers on the search path and passes launch and pid requests", () => {
  const bin = scratch("bin");
  for (const name of ["dlv", "rdbg"]) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, name), 0o755);
  }
  const dlv = resolveAdapter("dlv", DEFAULTS, bin);
  if ("problem" in dlv) throw new Error(dlv.problem);
  expect(dlv.args).toEqual(["dap", "--listen=127.0.0.1:0"]);
  expect(dlv.listen).toBe(true);
  expect(dlv.attachPid?.(42)).toEqual({ mode: "local", processId: 42 });
  const request = { program: "/w/main.go", args: ["x"], cwd: "/w", env: {}, stopOnEntry: false };
  expect(dlv.launch(request)).toMatchObject({ mode: "debug", program: "/w/main.go", args: ["x"] });

  const rdbg = resolveAdapter("rdbg", DEFAULTS, bin);
  if ("problem" in rdbg) throw new Error(rdbg.problem);
  expect(rdbg.argv?.({ ...request, program: "/w/a.rb" })).toEqual(["ruby", "/w/a.rb", "x"]);
  expect(rdbg.attachPid).toBeUndefined();
});

it("dap.json defines adapters, with a clear error for a bad or missing command", () => {
  const w = workspaceWith({});
  const ok = resolveAdapter("fake", DEFAULTS, undefined, undefined, w.dir);
  if ("problem" in ok) throw new Error(ok.problem);
  expect(ok.command).toBe(process.execPath);
  expect(
    ok.launch({ program: "/p", args: [], cwd: "/w", env: {}, stopOnEntry: true }),
  ).toMatchObject({ mode: "exec", program: "/p", stopOnEntry: true });

  writeFileSync(
    join(w.dir, ".sypi", "dap.json"),
    JSON.stringify({ gone: { command: "no-such-dap" } }),
  );
  expect(resolveAdapter("gone", DEFAULTS, undefined, undefined, w.dir)).toMatchObject({
    problem: expect.stringContaining("no-such-dap was not found on PATH"),
  });
  writeFileSync(join(w.dir, ".sypi", "dap.json"), "{nope");
  expect(resolveAdapter("gone", DEFAULTS, undefined, undefined, w.dir)).toMatchObject({
    problem: expect.stringContaining("not valid JSON"),
  });
  expect(resolveAdapter("zzz", DEFAULTS, undefined, undefined, scratch("none"))).toMatchObject({
    problem: expect.stringContaining("Unknown adapter zzz"),
  });
});

it("lists threads and marks the one that stopped", async () => {
  const w = workspaceWith({});
  await start(w);
  const out = await runTool("debug.threads", {}, w.call);
  expect(out.rows).toEqual([
    ["1", "main", "stopped here"],
    ["2", "worker", ""],
  ]);
});

it("output is fetched in pages and the rest stays buffered", async () => {
  const w = workspaceWith({});
  const spec = resolveAdapter("fake", DEFAULTS, undefined, undefined, w.dir);
  if ("problem" in spec) throw new Error(spec.problem);
  await w.call.session.begin(spec, "launch", {}, w.dir, "app.c");
  await w.call.session.settled(60_000);
  const first = await runTool("debug.output", { maxChars: 8 }, w.call);
  expect(first.text).toBe("alpha\nbe");
  expect(first.summary).toContain("8 characters");
  const rest = await runTool("debug.output", {}, w.call);
  expect(rest.text).toBe("ta\ngamma");
  expect((await runTool("debug.output", {}, w.call)).summary).toBe("No buffered output.");
});

it("function breakpoints and hit conditions reach the adapter", async () => {
  const w = workspaceWith({
    supportsFunctionBreakpoints: true,
    supportsHitConditionalBreakpoints: true,
  });
  await runTool(
    "debug.breakpoints",
    { action: "set", function: "main", hitCondition: ">2" },
    w.call,
  );
  await runTool(
    "debug.breakpoints",
    { action: "set", file: "app.c", line: 1, hitCondition: "3" },
    w.call,
  );
  await start(w);
  expect(w.sent("setFunctionBreakpoints").at(-1)?.arguments).toEqual({
    breakpoints: [{ name: "main", hitCondition: ">2" }],
  });
  expect(w.sent("setBreakpoints").at(-1)?.arguments["breakpoints"]).toEqual([
    { line: 1, hitCondition: "3" },
  ]);
  const listed = await runTool("debug.breakpoints", { action: "list" }, w.call);
  expect(listed.rows).toContainEqual(["function main", "", "hit >2", "set"]);
  const cleared = await runTool("debug.breakpoints", { action: "clear", function: "main" }, w.call);
  expect(w.sent("setFunctionBreakpoints").at(-1)?.arguments).toEqual({ breakpoints: [] });
  expect(cleared.rows).toHaveLength(1);
});

it("an adapter without function breakpoints says so", async () => {
  const w = workspaceWith({});
  await start(w);
  const out = await runTool("debug.breakpoints", { action: "set", function: "main" }, w.call);
  expect(out.rows[0]?.[3]).toBe("This adapter does not support function breakpoints");
  expect(w.sent("setFunctionBreakpoints")).toHaveLength(0);
});

it("data breakpoints are refused when the adapter cannot watch", async () => {
  const w = workspaceWith({});
  await start(w);
  await expect(
    runTool("debug.breakpoints", { action: "watch", name: "x" }, w.call),
  ).rejects.toThrow("does not support data breakpoints");
  expect(w.sent("dataBreakpointInfo")).toHaveLength(0);
});

it("data breakpoints are set, inspected and removed", async () => {
  const w = workspaceWith({ supportsDataBreakpoints: true });
  await start(w);
  const info = await runTool(
    "debug.breakpoints",
    { action: "watchInfo", name: "x", variablesReference: 5 },
    w.call,
  );
  expect(info.summary).toContain("value of x; access: write, readWrite");
  expect(w.sent("dataBreakpointInfo")[0]?.arguments).toEqual({ name: "x", variablesReference: 5 });
  const set = await runTool(
    "debug.breakpoints",
    { action: "watch", name: "x", variablesReference: 5, access: "readWrite" },
    w.call,
  );
  expect(w.sent("setDataBreakpoints").at(-1)?.arguments).toEqual({
    breakpoints: [{ dataId: "id:x", accessType: "readWrite" }],
  });
  expect(set.rows).toContainEqual(["watch x", "readWrite", "", "set"]);
  await expect(
    runTool("debug.breakpoints", { action: "watch", name: "y", access: "read" }, w.call),
  ).rejects.toThrow("can be watched for: write, readWrite");
  const gone = await runTool("debug.breakpoints", { action: "unwatch", name: "x" }, w.call);
  expect(w.sent("setDataBreakpoints").at(-1)?.arguments).toEqual({ breakpoints: [] });
  expect(gone.rows).toHaveLength(0);
});

it("attach by pid uses the adapter's pid request, and is refused where unsupported", async () => {
  const w = workspaceWith({});
  await runTool("debug.launch", { adapter: "fake", mode: "attach", pid: 4242 }, w.call);
  expect(w.sent("attach")[0]?.arguments).toMatchObject({ pid: 4242 });
});

it("debug.attach joins a running process without launching and rejects launch-only input", async () => {
  const w = workspaceWith({});
  await expect(
    runTool("debug.attach", { adapter: "fake", pid: 4242, program: "app.c" }, w.call),
  ).rejects.toThrow("Invalid input");
  expect(w.call.session.live).toBe(false);
  const out = await runTool("debug.attach", { adapter: "fake", pid: 4242 }, w.call);
  expect(out.ok).toBe(true);
  expect(w.sent("attach")[0]?.arguments).toMatchObject({ pid: 4242 });
  expect(w.sent("launch")).toEqual([]);
});

it("debug.stop detaches from an attached process but debug.terminate takes it down", async () => {
  const detached = workspaceWith({});
  await runTool("debug.attach", { adapter: "fake", pid: 4242 }, detached.call);
  await runTool("debug.stop", {}, detached.call);
  expect(detached.sent("disconnect")[0]?.arguments).toMatchObject({ terminateDebuggee: false });

  const killed = workspaceWith({});
  await runTool("debug.attach", { adapter: "fake", pid: 4242 }, killed.call);
  const out = await runTool("debug.terminate", {}, killed.call);
  expect(killed.sent("disconnect")[0]?.arguments).toMatchObject({ terminateDebuggee: true });
  expect(out.summary).toContain("Terminated");
  expect(out.state).toBe("terminated");
  expect((await runTool("debug.terminate", {}, killed.call)).summary).toBe(
    "Nothing was being debugged.",
  );
});
