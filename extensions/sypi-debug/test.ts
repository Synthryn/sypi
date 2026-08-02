import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { profilePath, resetExtConfigWarnings, writeProfile } from "../../core/profile.ts";
import { writeRuleset } from "../../core/perm-client.ts";
import { createHarness } from "../../test/harness.ts";
import { registerPermissions } from "../sypi-permissions/index.ts";
import { type DapMessage, encodeMessage, MessageBuffer } from "./rpc.ts";
import { DapClient, interpolateLogMessage, type Transport } from "./client.ts";
import extension, {
  type DebugBackend,
  DebugSession,
  registerDebug,
  resolveAdapter,
  type StopInfo,
} from "./index.ts";

const ADAPTER_ENV = "SYPI_JS_DEBUG";

it("uses the public package tool-card helpers", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  expect(source).toContain("@synthryn/sypi-coding-agent/extension-api");
  expect(source).not.toContain("core/toolcard.ts");
});

describe("debug dap framing", () => {
  it("roundtrips a request", () => {
    const buffer = new MessageBuffer();
    const [decoded] = buffer.append(
      encodeMessage({ seq: 1, type: "request", command: "next", arguments: { threadId: 3 } }),
    );
    expect(decoded?.command).toBe("next");
    expect(decoded?.arguments).toEqual({ threadId: 3 });
  });

  it("reassembles a message split across chunks", () => {
    const framed = encodeMessage({
      seq: 2,
      type: "event",
      event: "stopped",
      body: { reason: "x" },
    });
    const buffer = new MessageBuffer();
    expect(buffer.append(framed.subarray(0, 12))).toHaveLength(0);
    const [decoded] = buffer.append(framed.subarray(12));
    expect(decoded?.event).toBe("stopped");
  });

  it("decodes two concatenated messages", () => {
    const two = Buffer.concat([
      encodeMessage({ seq: 1, type: "request", command: "a" }),
      encodeMessage({ seq: 2, type: "request", command: "b" }),
    ]);
    expect(new MessageBuffer().append(two)).toHaveLength(2);
  });
});

describe("debug logpoint interpolation", () => {
  it("substitutes {expr} segments and leaves unknowns empty", () => {
    expect(interpolateLogMessage("n={n} acc={acc}", { n: "3", acc: "6" })).toBe("n=3 acc=6");
    expect(interpolateLogMessage("x={x}", {})).toBe("x=");
  });
});

/** An injectable transport that records what the client sent and lets a test
 * deliver adapter messages / a fatal error by hand. */
function pipe(): {
  transport: Transport;
  deliver: (message: DapMessage) => void;
  fail: (error: Error) => void;
  sent: DapMessage[];
} {
  let onData: ((chunk: Buffer) => void) | undefined;
  let onError: ((error: Error) => void) | undefined;
  const sent: DapMessage[] = [];
  const transport: Transport = {
    send: (data) => {
      for (const message of new MessageBuffer().append(data)) sent.push(message);
    },
    onData: (handler) => {
      onData = handler;
    },
    onError: (handler) => {
      onError = handler;
    },
    dispose: () => {},
  };
  return {
    transport,
    deliver: (message) => onData?.(encodeMessage({ seq: 1, ...message })),
    fail: (error) => onError?.(error),
    sent,
  };
}

describe("debug DapClient", () => {
  it("correlates a request with its response body", async () => {
    const p = pipe();
    const client = new DapClient(p.transport);
    const promise = client.request<{ threads: unknown[] }>("threads", {});
    const request = p.sent.find((m) => m.command === "threads");
    if (request?.seq === undefined) throw new Error("expected a threads request with a seq");
    p.deliver({
      type: "response",
      request_seq: request.seq,
      success: true,
      command: "threads",
      body: { threads: [] },
    });
    expect(await promise).toEqual({ threads: [] });
  });

  it("rejects a request the adapter reports as failed", async () => {
    const p = pipe();
    const client = new DapClient(p.transport);
    const promise = client.request("evaluate", {});
    const request = p.sent.find((m) => m.command === "evaluate");
    if (request?.seq === undefined) throw new Error("expected an evaluate request");
    p.deliver({
      type: "response",
      request_seq: request.seq,
      success: false,
      command: "evaluate",
      message: "not available",
    });
    await expect(promise).rejects.toThrow("not available");
  });

  it("fans out events to subscribers", () => {
    const p = pipe();
    const client = new DapClient(p.transport);
    const seen: unknown[] = [];
    client.on("stopped", (body) => seen.push(body));
    p.deliver({ type: "event", event: "stopped", body: { reason: "breakpoint", threadId: 1 } });
    expect(seen).toEqual([{ reason: "breakpoint", threadId: 1 }]);
  });

  it("rejects unsupported adapter reverse requests", () => {
    const p = pipe();
    // The client wires itself to the transport in its constructor; no further ref needed.
    void new DapClient(p.transport);
    p.deliver({ type: "request", seq: 99, command: "runInTerminal", arguments: { args: [] } });
    p.deliver({ type: "request", seq: 100, command: "startDebugging", arguments: {} });
    const answers = p.sent.filter((m) => m.type === "response");
    expect(answers).toEqual([
      expect.objectContaining({
        request_seq: 99,
        success: false,
        message: "debug: adapter reverse request runInTerminal is unsupported",
      }),
      expect.objectContaining({
        request_seq: 100,
        success: false,
        message: "debug: adapter reverse request startDebugging is unsupported",
      }),
    ]);
  });

  it("rejects in-flight and future requests after a fatal transport error", async () => {
    const p = pipe();
    const client = new DapClient(p.transport);
    const inflight = client.request("threads", {});
    p.fail(new Error("adapter died"));
    await expect(inflight).rejects.toThrow("adapter died");
    await expect(client.request("threads", {})).rejects.toThrow("adapter died");
  });
});

/** A scripted in-memory DAP adapter: each command maps to a handler returning a
 * response body and optionally pushing events — a real debugger is never
 * spawned. */
type CommandHandler = (args: unknown, push: (message: DapMessage) => void) => unknown;

interface FakeAdapter {
  transport: Transport;
  disposed(): boolean;
}

function scriptedAdapter(handlers: Record<string, CommandHandler>): FakeAdapter {
  let sink: ((chunk: Buffer) => void) | undefined;
  let disposed = false;
  let seq = 1;
  const push = (message: DapMessage): void => {
    sink?.(encodeMessage({ seq: seq++, ...message }));
  };
  const transport: Transport = {
    send: (data) => {
      for (const message of new MessageBuffer().append(data)) {
        if (
          message.type !== "request" ||
          message.command === undefined ||
          message.seq === undefined
        ) {
          continue;
        }
        const handler = handlers[message.command];
        const body = handler !== undefined ? handler(message.arguments, push) : {};
        sink?.(
          encodeMessage({
            seq: seq++,
            type: "response",
            request_seq: message.seq,
            success: true,
            command: message.command,
            body: body ?? {},
          }),
        );
      }
    },
    onData: (handler) => {
      sink = handler;
    },
    onError: () => {},
    dispose: () => {
      disposed = true;
    },
  };
  return { transport, disposed: () => disposed };
}

/** A scripted adapter that stops at a breakpoint on configurationDone and exposes
 * one frame with locals; `continue` runs the program to (failing) termination. */
function stoppedAdapter(): FakeAdapter {
  return scriptedAdapter({
    initialize: (_args, push) => {
      push({ type: "event", event: "initialized" });
      return { supportsConfigurationDoneRequest: true };
    },
    setBreakpoints: (args) => {
      const req = args as { breakpoints: Array<{ line: number }> };
      return { breakpoints: req.breakpoints.map((b) => ({ verified: true, line: b.line })) };
    },
    configurationDone: (_args, push) => {
      push({ type: "event", event: "stopped", body: { reason: "breakpoint", threadId: 1 } });
      return {};
    },
    launch: () => ({}),
    threads: () => ({ threads: [{ id: 1, name: "main" }] }),
    stackTrace: () => ({
      stackFrames: [
        { id: 100, name: "factorial", line: 3, column: 1, source: { path: "/proj/fail.js" } },
      ],
    }),
    scopes: () => ({
      scopes: [
        { name: "Local", variablesReference: 1000, expensive: false },
        { name: "Global", variablesReference: 2000, expensive: true },
      ],
    }),
    variables: () => ({
      variables: [
        { name: "n", value: "0", type: "number" },
        { name: "acc", value: "1", type: "number" },
      ],
    }),
    evaluate: (args) => ({ result: (args as { expression: string }).expression }),
    continue: (_args, push) => {
      push({ type: "event", event: "terminated" });
      push({ type: "event", event: "exited", body: { exitCode: 1 } });
      return { allThreadsContinued: true };
    },
    disconnect: () => ({}),
  });
}

describe("debug DebugSession (scripted adapter)", () => {
  it("sets a breakpoint and inspects a variable in a failing script", async () => {
    const adapter = stoppedAdapter();
    const session = new DebugSession("/proj", () => adapter.transport);

    const queued = await session.setBreakpoint("/proj/fail.js", 3);
    expect(queued.pending).toBe(true);

    const stop = await session.launch({ program: "/proj/fail.js" });
    expect(stop.finished).toBe(false);
    expect(stop.reason).toBe("breakpoint");
    expect(stop.frame?.name).toBe("factorial");
    expect(stop.frame?.path).toBe("/proj/fail.js");
    expect(stop.frame?.line).toBe(3);

    const scopes = await session.inspect(0);
    const local = scopes.find((s) => s.name === "Local");
    expect(local?.variables.find((v) => v.name === "n")?.value).toBe("0");
    // Expensive scopes (Global) are listed but not expanded — frugal by default.
    const global = scopes.find((s) => s.name === "Global");
    expect(global?.expensive).toBe(true);
    expect(global?.variables).toHaveLength(0);
  });

  it("evaluates in the stopped frame, then continues to termination and the adapter exits", async () => {
    const adapter = stoppedAdapter();
    const session = new DebugSession("/proj", () => adapter.transport);
    await session.setBreakpoint("/proj/fail.js", 3);
    await session.launch({ program: "/proj/fail.js" });

    expect(await session.evaluate("acc * n", 0)).toBe("acc * n");

    const end = await session.step("continue");
    expect(end.finished).toBe(true);
    expect(end.exitCode).toBe(1);
    expect(session.isFinished()).toBe(true);
    expect(adapter.disposed()).toBe(true);
  });

  it("terminate disconnects and the adapter exits", async () => {
    const adapter = stoppedAdapter();
    const session = new DebugSession("/proj", () => adapter.transport);
    await session.setBreakpoint("/proj/fail.js", 3);
    await session.launch({ program: "/proj/fail.js" });

    const out = await session.terminate();
    expect(out).toEqual([]);
    expect(adapter.disposed()).toBe(true);
    expect(session.isFinished()).toBe(true);
  });

  it("emits logpoint output without editing source and the adapter exits after", async () => {
    let sentLogMessage: string | undefined;
    const adapter = scriptedAdapter({
      initialize: (_args, push) => {
        push({ type: "event", event: "initialized" });
        return { supportsConfigurationDoneRequest: true };
      },
      setBreakpoints: (args) => {
        const req = args as { breakpoints: Array<{ line: number; logMessage?: string }> };
        sentLogMessage = req.breakpoints.find((b) => b.logMessage !== undefined)?.logMessage;
        return { breakpoints: req.breakpoints.map((b) => ({ verified: true, line: b.line })) };
      },
      configurationDone: (_args, push) => {
        // The adapter interpolates the logpoint and prints — no source is edited.
        for (const n of ["1", "2", "3"]) {
          push({
            type: "event",
            event: "output",
            body: {
              category: "stdout",
              output: `${interpolateLogMessage(sentLogMessage ?? "", { n })}\n`,
            },
          });
        }
        push({ type: "event", event: "terminated" });
        push({ type: "event", event: "exited", body: { exitCode: 0 } });
        return {};
      },
      launch: () => ({}),
    });

    const session = new DebugSession("/proj", () => adapter.transport);
    const bp = await session.setLogpoint("/proj/loop.js", 5, "n={n}");
    expect(bp.pending).toBe(true);

    const stop = await session.launch({ program: "/proj/loop.js" });
    expect(sentLogMessage).toBe("n={n}");
    expect(stop.finished).toBe(true);
    expect(stop.output).toEqual(["n=1", "n=2", "n=3"]);
    expect(adapter.disposed()).toBe(true);
  });
});

function fakeBackend(): DebugBackend {
  const stopped: StopInfo = {
    reason: "breakpoint",
    threadId: 1,
    frame: { path: "/proj/a.js", line: 3, name: "main" },
    output: [],
    finished: false,
  };
  return {
    launch: async () => stopped,
    attach: async () => ({ reason: "entry", threadId: 1, output: [], finished: false }),
    setBreakpoint: async (file, line) => ({ file, line, verified: true, pending: false }),
    setLogpoint: async (file, line) => ({ file, line, verified: false, pending: true }),
    step: async () => ({
      reason: "step",
      threadId: 1,
      frame: { path: "/proj/a.js", line: 4, name: "main" },
      output: ["hello"],
      finished: false,
    }),
    inspect: async () => [
      { name: "Local", expensive: false, variables: [{ name: "x", value: "42", type: "number" }] },
    ],
    evaluate: async () => "42",
    terminate: async () => ["done"],
    isFinished: () => false,
    dispose: () => {},
  };
}

describe("debug tool", () => {
  it("does not create the optional adapter while only queueing a breakpoint", async () => {
    const adapter = scriptedAdapter({});
    let connections = 0;
    const session = new DebugSession("/proj", () => {
      connections += 1;
      return adapter.transport;
    });

    await expect(session.setBreakpoint("/proj/a.js", 3)).resolves.toMatchObject({ pending: true });
    expect(connections).toBe(0);
    session.dispose();
  });

  it("leaves launch behind the host permission gate", async () => {
    const h = createHarness();
    h.hasUI = false;
    writeProfile({ name: "personal", permissions: "debug-denied" });
    writeRuleset("debug-denied", [{ action: "deny", tool: "debug" }]);
    registerPermissions(h.pi);
    registerDebug(h.pi, () => fakeBackend());

    const blocked = await h.runToolCall({
      toolName: "debug",
      toolCallId: "debug-launch",
      input: { op: "launch", program: "a.js" },
    });
    expect(blocked?.block).toBe(true);
    expect(blocked?.reason).toContain("approval policy");
  });

  it("dispatches ops through the backend", async () => {
    const h = createHarness();
    registerDebug(h.pi, () => fakeBackend());

    const launch = await h.callTool("debug", { op: "launch", program: "a.js" });
    expect(launch.content[0]?.text).toContain("stopped (breakpoint)");
    expect(launch.content[0]?.text).toContain("main at /proj/a.js:3");

    const brk = await h.callTool("debug", { op: "break", file: "a.js", line: 3 });
    expect(brk.content[0]?.text).toContain("breakpoint set at");

    const trace = await h.callTool("debug", {
      op: "trace",
      file: "a.js",
      line: 5,
      message: "x={x}",
    });
    expect(trace.content[0]?.text).toContain("logpoint queued");

    const inspect = await h.callTool("debug", { op: "inspect" });
    expect(inspect.content[0]?.text).toContain("x = 42");

    const evalResult = await h.callTool("debug", { op: "eval", expression: "x" });
    expect(evalResult.content[0]?.text).toBe("42");

    const step = await h.callTool("debug", { op: "step", granularity: "over" });
    expect(step.content[0]?.text).toContain("output:");
    expect(step.content[0]?.text).toContain("hello");

    const term = await h.callTool("debug", { op: "terminate" });
    expect(term.content[0]?.text).toContain("done");
  });

  it("passes live project trust into the debug session factory", async () => {
    const h = createHarness();
    const trusts: boolean[] = [];
    registerDebug(h.pi, (_root, _warn, projectTrusted) => {
      trusts.push(projectTrusted === true);
      return fakeBackend();
    });

    h.projectTrusted = true;
    await h.callTool("debug", { op: "launch", program: "a.js" });

    expect(trusts).toEqual([true]);
  });

  it("errors on missing required args", async () => {
    const h = createHarness();
    registerDebug(h.pi, () => fakeBackend());
    expect((await h.callTool("debug", { op: "launch" })).isError).toBe(true);
    expect((await h.callTool("debug", { op: "attach" })).isError).toBe(true);
    expect((await h.callTool("debug", { op: "break", file: "a.js" })).isError).toBe(true);
    expect((await h.callTool("debug", { op: "trace", file: "a.js", line: 1 })).isError).toBe(true);
    expect((await h.callTool("debug", { op: "eval" })).isError).toBe(true);
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });

  it("drives a breakpoint + inspect end-to-end through the tool", async () => {
    const adapter = stoppedAdapter();
    const h = createHarness({ cwd: "/proj" });
    registerDebug(h.pi, (root) => new DebugSession(root, () => adapter.transport));

    const brk = await h.callTool("debug", { op: "break", file: "/proj/fail.js", line: 3 });
    expect(brk.content[0]?.text).toContain("queued");

    const launch = await h.callTool("debug", { op: "launch", program: "/proj/fail.js" });
    expect(launch.content[0]?.text).toContain("stopped (breakpoint)");

    const inspect = await h.callTool("debug", { op: "inspect" });
    expect(inspect.content[0]?.text).toContain("n = 0");
  });
});

/** Run `body` with SYPI_JS_DEBUG pointing at `command`, restoring env after. */
async function withAdapter(command: string, body: () => Promise<void>): Promise<void> {
  const saved = process.env[ADAPTER_ENV];
  process.env[ADAPTER_ENV] = command;
  try {
    await body();
  } finally {
    if (saved === undefined) delete process.env[ADAPTER_ENV];
    else process.env[ADAPTER_ENV] = saved;
  }
}

describe("debug spawn failure (real DebugSession)", () => {
  it("fails closed with an install hint when the adapter binary is missing", async () => {
    await withAdapter("/nonexistent/sypi-missing-dap", async () => {
      const h = createHarness();
      registerDebug(h.pi, (root) => new DebugSession(root));
      const result = await h.callTool("debug", { op: "launch", program: "x.js" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("not found");
      expect(result.content[0]?.text).toContain(ADAPTER_ENV);
    });
  });
});

/** Write the `personal` profile with a `debug.jsAdapter` value into the harness's
 * temp PI_CODING_AGENT_DIR. `debug` isn't on the Profile type, so write raw JSON. */
function writeDebugAdapterProfile(jsAdapter: unknown): void {
  writeFileSync(profilePath("personal"), JSON.stringify({ debug: { jsAdapter } }));
}

/** Run `body` with SYPI_JS_DEBUG unset, restoring it after. */
function withoutAdapterEnv(body: () => void): void {
  const saved = process.env[ADAPTER_ENV];
  delete process.env[ADAPTER_ENV];
  try {
    body();
  } finally {
    if (saved !== undefined) process.env[ADAPTER_ENV] = saved;
  }
}

describe("debug adapter resolution (profile + env)", () => {
  it("honors profile.debug.jsAdapter when no env override is set", () => {
    createHarness(); // side effect: a fresh temp PI_CODING_AGENT_DIR to read/write the profile under
    writeDebugAdapterProfile("my-adapter --flag");
    withoutAdapterEnv(() => {
      const adapter = resolveAdapter();
      expect(adapter.command).toBe("my-adapter");
      expect(adapter.args).toEqual(["--flag"]);
    });
  });

  it("lets SYPI_JS_DEBUG override the profile value (env wins)", async () => {
    createHarness();
    writeDebugAdapterProfile("profile-adapter");
    await withAdapter("node /path/dapServer.js", async () => {
      const adapter = resolveAdapter();
      expect(adapter.command).toBe("node");
      expect(adapter.args).toEqual(["/path/dapServer.js"]);
    });
  });

  it("uses debug adapter project override only after project trust", () => {
    const h = createHarness();
    writeDebugAdapterProfile("global-adapter");
    const overrideDir = join(h.cwd, ".sypi");
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(
      join(overrideDir, "profile.json"),
      JSON.stringify({ debug: { jsAdapter: "project-adapter" } }),
    );

    withoutAdapterEnv(() => {
      expect(resolveAdapter(h.cwd).command).toBe("global-adapter");
      expect(resolveAdapter(h.cwd, undefined, true).command).toBe("project-adapter");
    });
  });

  it("warns once and falls back to the default when debug.jsAdapter is not a string", () => {
    resetExtConfigWarnings();
    createHarness();
    writeDebugAdapterProfile(123);
    const warnings: string[] = [];
    withoutAdapterEnv(() => {
      const first = resolveAdapter(undefined, (message) => warnings.push(message));
      const second = resolveAdapter(undefined, (message) => warnings.push(message));
      expect(first.command).toBe("js-debug-adapter");
      expect(second.command).toBe("js-debug-adapter");
      // one notice per key per session — the second bad read stays silent
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("debug.jsAdapter");
    });
  });

  it("defaults to js-debug-adapter with no profile block and no env", () => {
    createHarness();
    withoutAdapterEnv(() => {
      expect(resolveAdapter().command).toBe("js-debug-adapter");
    });
  });
});
