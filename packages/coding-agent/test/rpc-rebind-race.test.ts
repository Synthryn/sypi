import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@synthryn/sypi-agent-core";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  EventStream,
  getModel,
} from "@synthryn/sypi-ai/compat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentSession } from "../src/core/agent-session.ts";
import type { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { runRpcMode } from "../src/modes/rpc/rpc-mode.ts";
import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createTestResourceLoader } from "./utilities.ts";

// Regression coverage: new_session/switch_session/fork all trigger
// rebindSession() and are dispatched with `void` in handleInputLine, so two
// can race. Before the fix, a rebind that finished LAST (in wall-clock time)
// always won the module-level `session`/`unsubscribe` pointers even if it was
// enqueued FIRST — tearing down a fresher subscription and leaving output
// wired to a stale session. This test drives that overlap deterministically
// with gated bindExtensions calls instead of a sleep.

const rpcIo = vi.hoisted(() => ({
  outputLines: [] as string[],
  lineHandler: undefined as ((line: string) => void) | undefined,
}));

vi.mock("../src/core/output-guard.js", () => ({
  flushRawStdout: vi.fn<() => Promise<void>>(async () => {}),
  takeOverStdout: vi.fn<() => void>(),
  waitForRawStdoutBackpressure: vi.fn<() => Promise<void>>(async () => {}),
  writeRawStdout: (line: string) => {
    rpcIo.outputLines.push(line);
  },
}));

vi.mock("../src/modes/interactive/theme/theme.js", () => ({ theme: {}, darkCanvas: "#15121f" }));

vi.mock("../src/modes/rpc/jsonl.js", () => ({
  attachJsonlLineReader: vi.fn<
    (_stream: NodeJS.ReadableStream, onLine: (line: string) => void) => () => void
  >((_stream, onLine) => {
    rpcIo.lineHandler = onLine;
    return () => {};
  }),
  serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

class MockAssistantStream extends EventStream<AssistantMessageEvent, AssistantMessage> {
  constructor() {
    super(
      (event) => event.type === "done" || event.type === "error",
      (event) => {
        if (event.type === "done") return event.message;
        if (event.type === "error") return event.error;
        throw new Error("Unexpected event type");
      },
    );
  }
}

function createAssistantMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

/** Placeholder deferred resolve, replaced synchronously by the Promise executor before any use. */
function noopResolve(): void {}

function deferredVoid(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = noopResolve;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function createSession(tempDir: string): Promise<AgentSession> {
  const model = getModel("anthropic", "claude-sonnet-4-5");
  if (!model) {
    throw new Error("Test model not found");
  }
  const agent = new Agent({
    getApiKey: () => "test-key",
    initialState: { model, systemPrompt: "Test", tools: [] },
    streamFn: () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        stream.push({ type: "start", partial: createAssistantMessage("") });
        stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") });
      });
      return stream;
    },
  });

  const sessionManager = SessionManager.inMemory();
  const settingsManager = SettingsManager.create(tempDir, tempDir);
  const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
  const modelRegistry = await createModelRegistry(authStorage, tempDir);
  await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));

  return new AgentSession({
    agent,
    sessionManager,
    settingsManager,
    cwd: tempDir,
    modelRuntime: getModelRuntime(modelRegistry),
    resourceLoader: createTestResourceLoader(),
  });
}

type ParsedOutputLine = Record<string, unknown>;

function parseOutputLines(outputLines: string[]): ParsedOutputLine[] {
  return outputLines
    .flatMap((line) => line.split("\n"))
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as ParsedOutputLine);
}

describe("RPC rebindSession concurrency", () => {
  afterEach(() => {
    rpcIo.outputLines = [];
    rpcIo.lineHandler = undefined;
  });

  it("serializes overlapping rebinds so the surviving subscription matches the active session", async () => {
    const tempDir = join(
      tmpdir(),
      `sypi-rpc-rebind-race-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });

    const sessionA = await createSession(join(tempDir, "a"));
    const sessionB = await createSession(join(tempDir, "b"));

    const switchSession = vi.fn<() => Promise<{ cancelled: boolean }>>();
    // `session` is a read-only getter on the real AgentSessionRuntime class,
    // backed by a private field that changes as newSession/switchSession/fork
    // succeed. Mirror that shape here — a getter over a mutable closure
    // variable — instead of writing through the read-only-typed mock.
    let currentSession = sessionA;
    const runtimeHost = {
      get session(): AgentSession {
        return currentSession;
      },
      services: {
        agentDir: tempDir,
        cwd: tempDir,
        modelRuntime: sessionA.modelRuntime,
        settingsManager: SettingsManager.create(tempDir, tempDir),
      },
      newSession: vi.fn<() => Promise<{ cancelled: boolean }>>(async () => ({ cancelled: true })),
      switchSession,
      fork: vi.fn<() => Promise<{ cancelled: boolean; selectedText: string }>>(async () => ({
        cancelled: true,
        selectedText: "",
      })),
      dispose: vi.fn<() => Promise<void>>(async () => {}),
      setRebindSession: vi.fn<() => void>(),
    } as unknown as AgentSessionRuntime;

    switchSession
      .mockImplementationOnce(async () => {
        currentSession = sessionA;
        return { cancelled: false };
      })
      .mockImplementationOnce(async () => {
        currentSession = sessionB;
        return { cancelled: false };
      });

    try {
      void runRpcMode(runtimeHost);
      await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());
      const lineHandler = rpcIo.lineHandler;
      if (!lineHandler) {
        throw new Error("expected line handler to be attached");
      }

      const callOrder: string[] = [];
      const gateA = deferredVoid();
      const gateB = deferredVoid();
      const originalBindA = sessionA.bindExtensions.bind(sessionA);
      const originalBindB = sessionB.bindExtensions.bind(sessionB);
      vi.spyOn(sessionA, "bindExtensions").mockImplementation(async (bindings) => {
        callOrder.push("start:A");
        await gateA.promise;
        await originalBindA(bindings);
        callOrder.push("end:A");
      });
      vi.spyOn(sessionB, "bindExtensions").mockImplementation(async (bindings) => {
        callOrder.push("start:B");
        await gateB.promise;
        await originalBindB(bindings);
        callOrder.push("end:B");
      });

      // Command 1 rebinds onto sessionA and blocks on gateA (its bindExtensions).
      lineHandler(JSON.stringify({ id: "s1", type: "switch_session", sessionPath: "a" }));
      await vi.waitFor(() => expect(callOrder).toEqual(["start:A"]));

      // Command 2 switches runtimeHost.session to B and races a second rebind.
      lineHandler(JSON.stringify({ id: "s2", type: "switch_session", sessionPath: "b" }));

      gateA.resolve();
      await vi.waitFor(() => expect(callOrder).toEqual(["start:A", "end:A", "start:B"]));

      gateB.resolve();
      await vi.waitFor(() => expect(callOrder).toEqual(["start:A", "end:A", "start:B", "end:B"]));

      // The surviving subscription must forward events from B (the last rebind
      // requested), not from A (left stale by an interleaved unsubscribe).
      rpcIo.outputLines = [];
      (sessionB as unknown as { emit: (event: { type: string }) => void }).emit({
        type: "agent_settled",
      });
      await vi.waitFor(() => {
        const events = parseOutputLines(rpcIo.outputLines).filter(
          (record) => record.type === "agent_settled",
        );
        expect(events).toHaveLength(1);
      });

      // AgentSession.emit dispatches to listeners synchronously, so the absence of
      // a forwarded event is observable immediately after emit — no wait needed.
      rpcIo.outputLines = [];
      (sessionA as unknown as { emit: (event: { type: string }) => void }).emit({
        type: "agent_settled",
      });
      expect(
        parseOutputLines(rpcIo.outputLines).filter((record) => record.type === "agent_settled"),
      ).toHaveLength(0);

      // And subsequent commands must operate on B, not the stale A pointer.
      rpcIo.outputLines = [];
      lineHandler(JSON.stringify({ id: "g1", type: "get_state" }));
      await vi.waitFor(() => {
        const response = parseOutputLines(rpcIo.outputLines).find(
          (record) => record.id === "g1" && record.type === "response",
        );
        expect(response).toBeDefined();
        expect((response?.data as { sessionId: string } | undefined)?.sessionId).toBe(
          sessionB.sessionId,
        );
      });
    } finally {
      sessionA.dispose();
      sessionB.dispose();
      if (existsSync(tempDir)) {
        rmSync(tempDir, { recursive: true });
      }
    }
  });

  it("a rejecting bindExtensions still swaps the subscription instead of leaving the old session streaming", async () => {
    const tempDir = join(
      tmpdir(),
      `sypi-rpc-rebind-reject-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });

    const sessionA = await createSession(join(tempDir, "a"));
    const sessionB = await createSession(join(tempDir, "b"));

    const switchSession = vi.fn<() => Promise<{ cancelled: boolean }>>();
    let currentSession = sessionA;
    const runtimeHost = {
      get session(): AgentSession {
        return currentSession;
      },
      services: {
        agentDir: tempDir,
        cwd: tempDir,
        modelRuntime: sessionA.modelRuntime,
        settingsManager: SettingsManager.create(tempDir, tempDir),
      },
      newSession: vi.fn<() => Promise<{ cancelled: boolean }>>(async () => ({ cancelled: true })),
      switchSession,
      fork: vi.fn<() => Promise<{ cancelled: boolean; selectedText: string }>>(async () => ({
        cancelled: true,
        selectedText: "",
      })),
      dispose: vi.fn<() => Promise<void>>(async () => {}),
      setRebindSession: vi.fn<() => void>(),
    } as unknown as AgentSessionRuntime;

    switchSession.mockImplementationOnce(async () => {
      currentSession = sessionB;
      return { cancelled: false };
    });

    try {
      void runRpcMode(runtimeHost);
      await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());
      const lineHandler = rpcIo.lineHandler;
      if (!lineHandler) {
        throw new Error("expected line handler to be attached");
      }

      // runRpcMode's own startup rebind (onto sessionA) has already resolved by the
      // time the line reader is attached, since attachJsonlLineReader is wired up
      // after the initial `await rebindSession()` — so A's subscription is live here.
      vi.spyOn(sessionB, "bindExtensions").mockRejectedValueOnce(new Error("boom"));

      rpcIo.outputLines = [];
      lineHandler(JSON.stringify({ id: "s1", type: "switch_session", sessionPath: "b" }));
      await vi.waitFor(() => {
        const response = parseOutputLines(rpcIo.outputLines).find(
          (record) => record.id === "s1" && record.type === "response",
        );
        expect(response).toBeDefined();
        expect(response?.success).toBe(false);
      });

      // The failed rebind must still have torn down A's subscription and installed
      // B's — exactly one session streams, and it is the one runtimeHost now reports.
      rpcIo.outputLines = [];
      (sessionA as unknown as { emit: (event: { type: string }) => void }).emit({
        type: "agent_settled",
      });
      expect(
        parseOutputLines(rpcIo.outputLines).filter((record) => record.type === "agent_settled"),
      ).toHaveLength(0);

      rpcIo.outputLines = [];
      (sessionB as unknown as { emit: (event: { type: string }) => void }).emit({
        type: "agent_settled",
      });
      expect(
        parseOutputLines(rpcIo.outputLines).filter((record) => record.type === "agent_settled"),
      ).toHaveLength(1);
    } finally {
      sessionA.dispose();
      sessionB.dispose();
      if (existsSync(tempDir)) {
        rmSync(tempDir, { recursive: true });
      }
    }
  });
});
