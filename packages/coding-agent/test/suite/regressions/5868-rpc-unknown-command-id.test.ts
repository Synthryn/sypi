import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentSessionRuntime } from "../../../src/core/agent-session-runtime.ts";
import { runRpcMode } from "../../../src/modes/rpc/rpc-mode.ts";
import { createHarness, type Harness } from "../harness.ts";

// Regression: an unknown RPC command answered with a response that dropped the
// request id, so a client could not correlate the error with the call it made.

const rpcIo = vi.hoisted(() => ({
  outputLines: [] as string[],
  lineHandler: undefined as ((line: string) => void) | undefined,
}));

vi.mock("../../../src/core/output-guard.js", () => ({
  flushRawStdout: vi.fn<() => Promise<void>>(async () => {}),
  takeOverStdout: vi.fn<() => void>(),
  waitForRawStdoutBackpressure: vi.fn<() => Promise<void>>(async () => {}),
  writeRawStdout: (line: string) => {
    rpcIo.outputLines.push(line);
  },
}));

vi.mock("../../../src/modes/interactive/theme/theme.js", () => ({
  theme: {},
  darkCanvas: "#15121f",
}));

vi.mock("../../../src/modes/rpc/jsonl.js", () => ({
  attachJsonlLineReader: vi.fn<
    (stream: NodeJS.ReadableStream, onLine: (line: string) => void) => () => void
  >((_stream: NodeJS.ReadableStream, onLine: (line: string) => void) => {
    rpcIo.lineHandler = onLine;
    return () => {
      rpcIo.lineHandler = undefined;
    };
  }),
  serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

type NodeListener = Parameters<typeof process.on>[1];

type ListenerSnapshot = {
  stdinEnd: NodeListener[];
  signals: Map<NodeJS.Signals, NodeListener[]>;
};

function takeListenerSnapshot(): ListenerSnapshot {
  const signals: NodeJS.Signals[] =
    process.platform === "win32" ? ["SIGTERM"] : ["SIGTERM", "SIGHUP"];
  return {
    stdinEnd: process.stdin.listeners("end") as NodeListener[],
    signals: new Map(
      signals.map((signal) => [signal, process.listeners(signal) as NodeListener[]]),
    ),
  };
}

function restoreListeners(snapshot: ListenerSnapshot): void {
  for (const listener of process.stdin.listeners("end") as NodeListener[]) {
    if (!snapshot.stdinEnd.includes(listener)) {
      process.stdin.off("end", listener);
    }
  }

  for (const [signal, previousListeners] of snapshot.signals) {
    for (const listener of process.listeners(signal) as NodeListener[]) {
      if (!previousListeners.includes(listener)) {
        process.off(signal, listener);
      }
    }
  }
}

function parseOutputLines(): Array<Record<string, unknown>> {
  return rpcIo.outputLines
    .flatMap((line) => line.split("\n"))
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function createRuntimeHost(harness: Harness): AgentSessionRuntime {
  return {
    session: harness.session,
    services: {
      agentDir: harness.tempDir,
      cwd: harness.tempDir,
      modelRuntime: { getAuth: async () => undefined },
      settingsManager: harness.settingsManager,
    },
    newSession: vi.fn<() => Promise<{ cancelled: boolean }>>(async () => ({ cancelled: true })),
    switchSession: vi.fn<() => Promise<{ cancelled: boolean }>>(async () => ({ cancelled: true })),
    fork: vi.fn<() => Promise<{ cancelled: boolean; selectedText: string }>>(async () => ({
      cancelled: true,
      selectedText: "",
    })),
    dispose: vi.fn<() => Promise<void>>(async () => {}),
    setRebindSession: vi.fn<() => void>(),
  } as unknown as AgentSessionRuntime;
}

describe("RPC unknown command responses (#5868)", () => {
  afterEach(() => {
    rpcIo.outputLines = [];
    rpcIo.lineHandler = undefined;
  });

  test("preserves the request id on unknown command errors", async () => {
    const listenerSnapshot = takeListenerSnapshot();
    const harness = await createHarness();

    try {
      void runRpcMode(createRuntimeHost(harness));
      await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());

      rpcIo.lineHandler?.(JSON.stringify({ id: "test", type: "foobar" }));

      // The id is what #5868 was about: a rejected command still has to come
      // back correlated. The rejection wording belongs to the boundary
      // validator (rpc-command-validation.test.ts), so only assert that the
      // rejected type is echoed rather than pinning its phrasing here.
      await vi.waitFor(() => {
        expect(parseOutputLines()).toContainEqual({
          id: "test",
          type: "response",
          command: "foobar",
          success: false,
          error: expect.stringContaining("foobar"),
        });
      });
    } finally {
      harness.cleanup();
      restoreListeners(listenerSnapshot);
    }
  });
});
