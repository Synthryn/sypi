import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordRuntimeWorkspace } from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import { findRuntimeEntry } from "../../../../apps/sypi/src/runtime/attach.ts";
import { asksToRun, sse, start as startRuntime } from "./harness.ts";

const MAIN = fileURLToPath(new URL("../../../../apps/sypi/src/main.ts", import.meta.url));
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

async function start(options: Parameters<typeof startRuntime>[0] = {}) {
  const runtime = await startRuntime(options);
  // A checkout with a built runtime replaces one that records another build: record this one.
  const argv1 = process.argv[1];
  try {
    process.argv[1] = fileURLToPath(findRuntimeEntry());
  } catch {
    // Nothing built: nothing to replace it with.
  }
  recordRuntimeWorkspace(runtime.stateDirectory);
  process.argv[1] = argv1 ?? "";
  return runtime;
}

/** The CLI entry as a user runs it, attached to the test's runtime through its state directory. */
function sypi(runtime: Awaited<ReturnType<typeof start>>, args: string[]) {
  const child = spawn(
    process.execPath,
    [MAIN, ...args, "--state-directory", runtime.stateDirectory, "--workspace", runtime.workspace],
    { env: { ...process.env, SYPI_HOME: `${runtime.workspace}/../home` } },
  );
  children.push(child);
  const seen = { out: "", err: "" };
  child.stdout.on("data", (chunk) => (seen.out += String(chunk)));
  child.stderr.on("data", (chunk) => (seen.err += String(chunk)));
  const ended = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
  return { child, seen, ended };
}

const asked = (runtime: Awaited<ReturnType<typeof start>>) =>
  vi.waitFor(() => expect(runtime.bodies.length).toBeGreaterThan(0), { timeout: 15_000 });

describe("the CLI entry", () => {
  it("says to use --print when there is no terminal", async () => {
    const runtime = await start();
    const run = sypi(runtime, []);
    run.child.stdin.end();
    expect((await run.ended)[0]).toBe(2);
    expect(run.seen.err).toBe("sypi: no terminal: use `sypi --print`\n");
  }, 30_000);

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
    "stops the run and ends by %s",
    async (signal) => {
      const runtime = await start();
      const run = sypi(runtime, ["--print", "hang forever"]);
      run.child.stdin.end();
      await asked(runtime);
      run.child.kill(signal);
      expect(await run.ended).toEqual([null, signal]);
      // The run was stopped, not left to the model that never answers.
      await runtime.settled();
    },
    30_000,
  );

  it("stops the run and ends quietly when stdout is closed", async () => {
    const runtime = await start();
    const run = sypi(runtime, ["--mode", "ndjson"]);
    await vi.waitFor(() => expect(run.seen.out).toContain('"ready"'), { timeout: 15_000 });
    run.child.stdout.destroy();
    run.child.stdin.write(`${JSON.stringify({ type: "prompt", text: "hang forever", id: 1 })}\n`);
    expect((await run.ended)[0]).toBe(0);
    expect(run.seen.err).toBe("");
    await runtime.settled();
  }, 30_000);

  it("says the run was lost when the runtime goes away", async () => {
    const runtime = await start();
    const run = sypi(runtime, ["--print", "hang forever"]);
    run.child.stdin.end();
    await asked(runtime);
    await runtime.die();
    expect((await run.ended)[0]).toBe(1);
    expect(run.seen.err).not.toContain("top-level await");
    expect(run.seen.err).toContain("sypi: ");
  }, 30_000);

  it("reads lines that arrive before the runtime is open", async () => {
    const runtime = await start();
    const run = sypi(runtime, ["--mode", "ndjson"]);
    run.child.stdin.end(`${JSON.stringify({ type: "prompt", text: "hello" })}\n`);
    expect((await run.ended)[0]).toBe(0);
    expect(run.seen.out).toContain('"text":"answer 1"');
  }, 30_000);
});

describe("a --json run that is not ok", () => {
  /** The exit status and the parsed result of one print run with nothing more on stdin. */
  async function result(options: Parameters<typeof start>[0], args: string[] = []) {
    const runtime = await start(options);
    const run = sypi(runtime, ["--print", "please run it", "--json", ...args]);
    run.child.stdin.end();
    const [status] = await run.ended;
    const json = JSON.parse(run.seen.out) as { code: string | null; text: string; error: string };
    return { status, json, err: run.seen.err };
  }

  it("names a rejected key, exits 3 and keeps the provider's error out of the answer", async () => {
    const { status, json } = await result({
      fetcher: () => Promise.resolve(new Response("bad key", { status: 401 })),
    });
    expect([status, json.code, json.text]).toEqual([3, "auth", ""]);
  }, 30_000);

  it("names an approval and exits 4, with the plugin-style hint left runnable", async () => {
    const { status, json } = await result({
      command: ["/usr/bin/touch"],
      fetcher: () => Promise.resolve(asksToRun(["/usr/bin/touch", "made"])),
    });
    expect([status, json.code]).toEqual([4, "approval"]);
    expect(json.error).toContain("--allow command");
  }, 30_000);

  it("names a time limit and exits 5", async () => {
    const hung = await start();
    const run = sypi(hung, ["--print", "hang forever", "--json", "--max-time", "1"]);
    run.child.stdin.end();
    expect((await run.ended)[0]).toBe(5);
    expect(JSON.parse(run.seen.out)).toMatchObject({ ok: false, code: "max_time" });
  }, 60_000);

  it("warns about an --allow name no approval has", async () => {
    const { status, err } = await result(
      { fetcher: () => Promise.resolve(sse({ content: "fine" }, "stop")) },
      ["--allow", "comand"],
    );
    expect(status).toBe(0);
    expect(err).toContain("--allow comand: not an approval SyPi knows");
  }, 30_000);

  it("says it is waiting when stdin stays open beside prompt words", async () => {
    const runtime = await start();
    const run = sypi(runtime, ["--print", "hello"]);
    await vi.waitFor(() => expect(run.seen.err).toContain("waiting for stdin"), {
      timeout: 15_000,
    });
    run.child.stdin.end();
    expect((await run.ended)[0]).toBe(0);
  }, 30_000);
});
