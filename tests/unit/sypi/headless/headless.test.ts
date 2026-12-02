import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startPrivateRuntimeApplication } from "../../../../packages/runtime/src/service/application.ts";
import { connectRuntime } from "../../../../apps/sypi/src/runtime/connect.ts";
import { runHeadless, type HeadlessIo } from "../../../../apps/sypi/src/headless/index.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const chunk = (delta: Record<string, unknown>, finish: string | null): string =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "qwen-3.8-27b",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;

const sse = (delta: Record<string, unknown>, finish: string): Response =>
  new Response(
    `${chunk({ role: "assistant", ...delta }, null)}${chunk({}, finish)}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );

const asksToRun = (): Response =>
  sse(
    {
      tool_calls: [
        {
          index: 0,
          id: "call-1",
          type: "function",
          function: {
            name: "command",
            arguments: JSON.stringify({
              executable: process.execPath,
              argv: ["-e", "console.log('ran')"],
              cwd: ".",
              why: "say it ran",
              intent: null,
            }),
          },
        },
      ],
    },
    "tool_calls",
  );

/** A real runtime whose model runs one command when the prompt says "run", else answers "answer N". */
async function start() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-headless-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(workspace);
  const bodies: string[] = [];
  const app = await startPrivateRuntimeApplication({
    stateDirectory,
    workspaceDirectory: workspace,
    commandPolicy: {
      grants: [{ id: "fixture-node", executable: process.execPath, directory: "." }],
    },
    provider: {
      kind: "chat-completions",
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:1234/v1/chat/completions",
        capabilities: "functions",
        responseMode: "sse",
      },
      label: "Offline",
      credentialReference: "offline-credential",
      modelReference: "offline-model",
      selection: { accountId: "offline-account", apiKey: "", model: "qwen-3.8-27b" },
      fetcher: (_input, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        bodies.push(body);
        const resumed = body.includes('"role":"tool"');
        if (body.includes("please run it") && !resumed) return Promise.resolve(asksToRun());
        return Promise.resolve(
          sse({ content: resumed ? "All done." : `answer ${bodies.length}` }, "stop"),
        );
      },
    },
  });
  cleanup.push(async () => {
    await app.waitForActiveDispatches();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const open: Parameters<typeof runHeadless>[3] = (_options, _env, client) =>
    connectRuntime(
      { socketPath: app.socketPath, userCredentialPath: app.credentialPaths.user },
      workspace,
      client,
    );
  return { bodies, open };
}

function io(stdin?: string): HeadlessIo & { out: string; err: string } {
  const captured = {
    out: "",
    err: "",
    stdin: Object.assign(Readable.from(stdin === undefined ? [] : [stdin]), {
      isTTY: stdin === undefined,
    }),
    stdout: (text: string) => void (captured.out += text),
    stderr: (text: string) => void (captured.err += text),
  };
  return captured;
}

const run = (
  runtime: Awaited<ReturnType<typeof start>>,
  argv: string[],
  streams: HeadlessIo = io(),
) => runHeadless(argv, streams, {}, runtime.open);

describe("sypi -p", () => {
  it("prints the streamed answer and exits 0", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["-p", "hello there"], streams)).toBe(0);
    expect(streams.out).toBe("answer 1\n");
    expect(streams.err).toBe("");
    expect(runtime.bodies[0]).toContain("hello there");
  }, 30_000);

  it("appends piped stdin to the prompt", async () => {
    const runtime = await start();
    const streams = io("--- a/file\n+++ b/file\n");
    expect(await run(runtime, ["-p", "review this"], streams)).toBe(0);
    expect(runtime.bodies[0]).toContain("review this");
    expect(runtime.bodies[0]).toContain("+++ b/file");
  }, 30_000);

  it("fails with a usage reason when there is no prompt at all", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["-p"], streams)).toBe(2);
    expect(streams.err).toContain("no prompt");
  });

  it("emits one JSON object with --json", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["-p", "hello", "--json"], streams)).toBe(0);
    const result = JSON.parse(streams.out) as Record<string, unknown>;
    expect(result).toMatchObject({
      ok: true,
      error: null,
      text: "answer 1",
      model: expect.any(String),
      sessionId: expect.any(String),
      toolCalls: [],
    });
    expect(result["usage"]).toMatchObject({ requests: expect.any(Number) });
  }, 30_000);

  it("never approves: a tool that needs approval fails the run and names the way to allow it", async () => {
    const runtime = await start();
    const streams = io();
    expect(await run(runtime, ["-p", "please run it"], streams)).toBe(1);
    expect(streams.err).toContain('approval needed for tool "command"');
    expect(streams.err).toContain("--allow command");
    expect(streams.out).not.toContain("All done.");
    // The run was stopped, so the model never saw a tool result.
    expect(runtime.bodies.some((body) => body.includes('"role":"tool"'))).toBe(false);
  }, 30_000);

  it("lets a tool named with --allow run once", async () => {
    const runtime = await start();
    const streams = io();
    expect(
      await run(runtime, ["-p", "please run it", "--allow", "command", "--json"], streams),
    ).toBe(0);
    const result = JSON.parse(streams.out) as { text: string; toolCalls: { status: string }[] };
    expect(result.text).toContain("All done.");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]?.status).toBe("done");
    // Allow-once is not a grant: the next run asks again.
    const again = io();
    expect(await run(runtime, ["-p", "please run it"], again)).toBe(1);
    expect(again.err).toContain("approval needed");
  }, 60_000);

  it("fails the run when the runtime refuses an approval that --allow gave", async () => {
    const runtime = await start();
    const streams = io();
    const refusing: typeof runtime.open = async (options, env, client) => {
      const session = await runtime.open(options, env, client);
      const answer = session.control.approve.bind(session.control);
      session.control.approve = (id, choice, pattern) =>
        choice === "once"
          ? Promise.resolve({ ok: false, reason: "approval store down" })
          : answer(id, choice, pattern);
      return session;
    };
    expect(
      await runHeadless(["-p", "please run it", "--allow", "command"], streams, {}, refusing),
    ).toBe(1);
    expect(streams.err).toContain("approval store down");
  }, 60_000);

  it("--continue last adds to the previous session", async () => {
    const runtime = await start();
    const first = io();
    expect(await run(runtime, ["-p", "first question", "--json"], first)).toBe(0);
    const firstId = (JSON.parse(first.out) as { sessionId: string }).sessionId;
    const second = io();
    expect(
      await run(runtime, ["-p", "second question", "--continue", "last", "--json"], second),
    ).toBe(0);
    expect((JSON.parse(second.out) as { sessionId: string }).sessionId).toBe(firstId);
    expect(runtime.bodies[1]).toContain("first question");
    expect(runtime.bodies[1]).toContain("answer 1");
    expect(runtime.bodies[1]).toContain("second question");
    const unknown = io();
    expect(await run(runtime, ["-p", "x", "--continue", "nope"], unknown)).toBe(1);
    expect(unknown.err).toContain('no session "nope"');
  }, 60_000);
});

/** Lines the test feeds as the caller; `end` closes the input. */
function caller() {
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  return {
    send(message: unknown): void {
      queue.push(`${JSON.stringify(message)}\n`);
      wake?.();
    },
    end(): void {
      ended = true;
      wake?.();
    },
    lines: {
      async *[Symbol.asyncIterator](): AsyncGenerator<string> {
        for (;;) {
          const next = queue.shift();
          if (next !== undefined) yield next;
          else if (ended) return;
          else
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
        }
      },
    },
  };
}

describe("sypi --mode ndjson", () => {
  it("round-trips a prompt, an approval request and its answer", async () => {
    const runtime = await start();
    const input = caller();
    const events: Record<string, unknown>[] = [];
    let buffer = "";
    const streams = {
      ...io(),
      stdout: (text: string) => {
        buffer += text;
        for (const line of buffer.split("\n").slice(0, -1)) {
          events.push(JSON.parse(line) as Record<string, unknown>);
        }
        buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
      },
    };
    const finished = runHeadless(
      ["--mode", "ndjson"],
      { ...streams, stdin: Readable.from([]) },
      {},
      runtime.open,
      // The caller's lines come from `input`, not the stdin stream.
      input.lines,
    );
    await vi.waitFor(() => expect(events[0]).toMatchObject({ type: "ready" }), { timeout: 20_000 });
    input.send({ type: "prompt", text: "please run it" });
    await vi.waitFor(
      () => expect(events.some((e) => e["type"] === "approval_request")).toBe(true),
      {
        timeout: 20_000,
      },
    );
    const request = events.find((e) => e["type"] === "approval_request");
    expect(request).toMatchObject({ tool: "command" });
    input.send({ type: "approval_answer", approvalId: request?.["approvalId"], choice: "once" });
    await vi.waitFor(() => expect(events.some((e) => e["type"] === "done")).toBe(true), {
      timeout: 30_000,
    });
    input.end();
    expect(await finished).toBe(0);
    const types = events.map((e) => e["type"]);
    expect(types).toEqual(
      expect.arrayContaining([
        "ready",
        "tool_started",
        "approval_request",
        "tool_finished",
        "text",
      ]),
    );
    expect(events.find((e) => e["type"] === "done")).toMatchObject({ ok: true });
    expect(
      events
        .filter((e) => e["type"] === "text")
        .map((e) => e["text"])
        .join(""),
    ).toContain("All done.");
  }, 60_000);

  it("refuses an approval answer it did not raise, and EOF denies the one it did", async () => {
    const runtime = await start();
    const input = caller();
    const events: Record<string, unknown>[] = [];
    const finished = runHeadless(
      ["--mode", "ndjson"],
      {
        ...io(),
        stdout: (text) => {
          for (const line of text.split("\n").filter(Boolean))
            events.push(JSON.parse(line) as Record<string, unknown>);
        },
      },
      {},
      runtime.open,
      input.lines,
    );
    await vi.waitFor(() => expect(events[0]).toMatchObject({ type: "ready" }), { timeout: 20_000 });
    input.send({ type: "prompt", text: "please run it" });
    await vi.waitFor(
      () => expect(events.some((e) => e["type"] === "approval_request")).toBe(true),
      {
        timeout: 20_000,
      },
    );
    input.send({ type: "approval_answer", approvalId: "someone-elses", choice: "once" });
    await vi.waitFor(
      () =>
        expect(events).toContainEqual({
          type: "error",
          message: "approval_answer: that approval is not waiting on this run",
        }),
      { timeout: 10_000 },
    );
    // The own approval is still waiting: the refusal did not answer it.
    expect(events.some((e) => e["type"] === "tool_finished")).toBe(false);
    input.end();
    expect(await finished).toBe(0);
    expect(events.find((e) => e["type"] === "done")).toMatchObject({ ok: false });
  }, 60_000);

  it("reports a malformed line without ending the run", async () => {
    const runtime = await start();
    const input = caller();
    const out: string[] = [];
    const finished = runHeadless(
      ["--mode", "ndjson"],
      { ...io(), stdout: (text) => void out.push(text) },
      {},
      runtime.open,
      input.lines,
    );
    input.send("not an object");
    input.end();
    expect(await finished).toBe(0);
    expect(out.join("")).toContain('"type":"error"');
  }, 30_000);
});
