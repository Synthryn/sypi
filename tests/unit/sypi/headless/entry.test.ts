import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recordRuntimeWorkspace } from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import { findRuntimeEntry } from "../../../../apps/sypi/src/runtime/attach.ts";
import { start as startRuntime } from "./harness.ts";

const MAIN = fileURLToPath(new URL("../../../../apps/sypi/src/main.ts", import.meta.url));
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
});

async function start() {
  const runtime = await startRuntime();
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
