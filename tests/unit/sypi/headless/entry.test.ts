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

  it("ends quietly when the reader closes the pipe", async () => {
    const run = sypi(await start(), ["--help"]);
    run.child.stdout.destroy();
    expect([(await run.ended)[0], run.seen.err]).toEqual([0, ""]);
  }, 30_000);

  it("says the run was lost when the runtime goes away", async () => {
    const runtime = await start();
    const run = sypi(runtime, ["--print", "hang forever"]);
    run.child.stdin.end();
    await asked(runtime);
    await runtime.die();
    expect((await run.ended)[0]).toBe(1);
    expect(run.seen.err).not.toContain("top-level await");
    expect(run.seen.err).toContain("sypi: the runtime stopped");
  }, 30_000);

  it("runs in a new session while another client's run is going", async () => {
    let release: ((reply: Response) => void) | undefined;
    const held = new Promise<Response>((resolve) => (release = resolve));
    let calls = 0;
    const runtime = await start({
      fetcher: () => (++calls === 1 ? held : Promise.resolve(sse({ content: "second" }, "stop"))),
    });
    const first = sypi(runtime, ["--print", "hang forever"]);
    first.child.stdin.end();
    await asked(runtime);
    const second = sypi(runtime, ["--print", "hello"]);
    second.child.stdin.end();
    // The runtime takes one turn at a time: the new session's run starts when the first ends.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(second.seen.err).toBe("");
    release?.(sse({ content: "first" }, "stop"));
    expect([(await second.ended)[0], second.seen.out.trim(), second.seen.err]).toEqual([
      0,
      "second",
      "",
    ]);
    expect((await first.ended)[0]).toBe(0);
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

const sessionOf = (run: { out: string }) =>
  (JSON.parse(run.out) as { sessionId: string }).sessionId;
const answers = () => Promise.resolve(sse({ content: "fine" }, "stop"));

async function finish(runtime: Awaited<ReturnType<typeof start>>, args: string[]) {
  const run = sypi(runtime, args);
  run.child.stdin.end();
  const [status] = await run.ended;
  return { status, ...run.seen };
}

describe("headless flags", () => {
  it("streams events as JSON lines, then the result", async () => {
    const runtime = await start({ fetcher: answers });
    const { status, out } = await finish(runtime, ["--print", "hello", "--stream"]);
    const frames = out
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(status).toBe(0);
    expect(frames[0]).toMatchObject({ type: "text", text: "fine" });
    expect(frames.at(-1)).toMatchObject({ type: "result", ok: true, text: "fine" });
  }, 30_000);

  it("refuses settings a running runtime would ignore", async () => {
    const runtime = await start({ fetcher: answers });
    const { status, err } = await finish(runtime, ["--print", "hello", "--tools", "read"]);
    expect(status).toBe(1);
    expect(err).toContain("apply only when one starts");
    expect(runtime.bodies).toEqual([]);
  }, 30_000);

  it("rejects a --set value no setting takes", async () => {
    const runtime = await start();
    const { status, err } = await finish(runtime, ["--print", "hello", "--set", "nope=1"]);
    expect(status).toBe(2);
    expect(err).toContain("nope");
  }, 30_000);

  it("erases the session a --private run started", async () => {
    const runtime = await start({ fetcher: answers });
    const before = await finish(runtime, ["--print", "keep me", "--json"]);
    const hidden = await finish(runtime, ["--print", "forget me", "--private", "--json"]);
    expect([before.status, hidden.status, hidden.err]).toEqual([0, 0, ""]);
    const resume = await finish(runtime, ["--print", "again", `--continue=${sessionOf(hidden)}`]);
    expect(resume.status).not.toBe(0);
    expect(
      (await finish(runtime, ["--print", "again", `--continue=${sessionOf(before)}`])).status,
    ).toBe(0);
  }, 60_000);

  it.each([
    [[], 0],
    [["--fail-on-error"], 1],
  ])(
    "ends ndjson after a failed run with %j as %i",
    async (flags, expected) => {
      const runtime = await start({
        fetcher: () => Promise.resolve(new Response("no", { status: 401 })),
      });
      const run = sypi(runtime, ["--mode", "ndjson", ...flags]);
      run.child.stdin.end(`${JSON.stringify({ type: "prompt", text: "hi" })}\n`);
      expect((await run.ended)[0]).toBe(expected);
    },
    30_000,
  );

  it("shows the command in tool_started", async () => {
    const runtime = await start({
      command: ["/bin/sleep"],
      fetcher: () => Promise.resolve(asksToRun(["/bin/sleep", "2"])),
    });
    const run = sypi(runtime, ["--mode", "ndjson", "--allow", "command"]);
    run.child.stdin.write(`${JSON.stringify({ type: "prompt", text: "wait" })}\n`);
    await vi.waitFor(() => expect(run.seen.out).toMatch(/"tool_started".*sleep/u), {
      timeout: 15_000,
    });
    run.child.kill("SIGKILL");
  }, 30_000);
});
