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

function resetRpcIo(): void {
  rpcIo.outputLines = [];
  rpcIo.lineHandler = undefined;
}

type ParsedOutputLine = Record<string, unknown>;

function outputRecords(): ParsedOutputLine[] {
  return rpcIo.outputLines
    .flatMap((line) => line.split("\n"))
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as ParsedOutputLine);
}

function responseFor(id: string): ParsedOutputLine | undefined {
  return outputRecords().find((record) => record.id === id && record.type === "response");
}

async function startRpcMode(): Promise<{
  send: (frame: unknown) => void;
  streamFn: ReturnType<typeof vi.fn>;
  cleanup: () => Promise<void>;
}> {
  resetRpcIo();

  const tempDir = join(tmpdir(), `sypi-rpc-boundary-${Date.now()}-${process.pid}`);
  mkdirSync(tempDir, { recursive: true });

  const model = getModel("anthropic", "claude-sonnet-4-5");
  if (!model) throw new Error("Test model not found");

  const streamFn = vi.fn<() => MockAssistantStream>(() => new MockAssistantStream());
  const agent = new Agent({
    getApiKey: () => "test-key",
    initialState: { model, systemPrompt: "Test", tools: [] },
    streamFn,
  });

  const sessionManager = SessionManager.inMemory();
  const settingsManager = SettingsManager.create(tempDir, tempDir);
  const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
  const modelRegistry = await createModelRegistry(authStorage, tempDir);
  await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));

  const session = new AgentSession({
    agent,
    sessionManager,
    settingsManager,
    cwd: tempDir,
    modelRuntime: getModelRuntime(modelRegistry),
    resourceLoader: createTestResourceLoader(),
  });

  const runtimeHost = {
    session,
    services: {
      agentDir: tempDir,
      cwd: tempDir,
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager,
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

  void runRpcMode(runtimeHost);
  await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());
  const lineHandler = rpcIo.lineHandler;
  if (!lineHandler) throw new Error("expected line handler to be attached");

  return {
    send: (frame: unknown) => {
      lineHandler(JSON.stringify(frame));
    },
    streamFn,
    cleanup: async () => {
      session.dispose();
      if (existsSync(tempDir)) rmSync(tempDir, { recursive: true });
    },
  };
}

describe("RPC stdin boundary", () => {
  afterEach(resetRpcIo);

  it("answers malformed frames without reaching session internals", async () => {
    const { send, streamFn, cleanup } = await startRpcMode();

    try {
      send({ id: "m1", type: "prompt", message: 123 });
      send({ id: "m2", type: "bash", command: 42 });
      send({ id: "m3", type: "bogus" });
      send({ id: "m4", type: "prompt" });

      await vi.waitFor(() => {
        expect(responseFor("m1")).toMatchObject({
          command: "prompt",
          success: false,
          error: 'invalid "prompt" command: message must be string',
        });
        expect(responseFor("m2")).toMatchObject({
          command: "bash",
          success: false,
          error: 'invalid "bash" command: command must be string',
        });
        expect(responseFor("m3")).toMatchObject({ command: "bogus", success: false });
        expect(responseFor("m4")).toMatchObject({ command: "prompt", success: false });
      });

      expect(streamFn).not.toHaveBeenCalled();

      send({ id: "state", type: "get_state" });
      await vi.waitFor(() => {
        expect(responseFor("state")).toMatchObject({ success: true });
      });
      expect(responseFor("state")).toMatchObject({ data: { messageCount: 0 } });
    } finally {
      await cleanup();
    }
  }, 30000);

  it("reports unparsable JSON instead of throwing", async () => {
    const { send: _send, cleanup } = await startRpcMode();

    try {
      rpcIo.lineHandler?.("{not json");

      await vi.waitFor(() => {
        const parseFailure = outputRecords().find((record) => record.command === "parse");
        expect(parseFailure).toMatchObject({ type: "response", success: false });
      });
    } finally {
      await cleanup();
    }
  }, 30000);

  it("still round-trips a valid frame", async () => {
    const { send, cleanup } = await startRpcMode();

    try {
      send({ id: "ok1", type: "get_available_thinking_levels" });

      await vi.waitFor(() => {
        expect(responseFor("ok1")).toMatchObject({
          command: "get_available_thinking_levels",
          success: true,
        });
      });
    } finally {
      await cleanup();
    }
  }, 30000);
});
