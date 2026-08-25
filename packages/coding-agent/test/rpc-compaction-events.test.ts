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

type ParsedOutputLine = Record<string, unknown>;

function parseOutputLines(outputLines: string[]): ParsedOutputLine[] {
  return outputLines
    .flatMap((line) => line.split("\n"))
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as ParsedOutputLine);
}

async function startRpcMode(): Promise<{
  lineHandler: (line: string) => void;
  cleanup: () => Promise<void>;
}> {
  rpcIo.outputLines = [];
  rpcIo.lineHandler = undefined;

  const tempDir = join(
    tmpdir(),
    `sypi-rpc-compaction-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(tempDir, { recursive: true });

  const model = getModel("anthropic", "claude-sonnet-4-5");
  if (!model) {
    throw new Error("Test model not found");
  }

  const agent = new Agent({
    getApiKey: () => "test-key",
    initialState: {
      model,
      systemPrompt: "Test",
      tools: [],
    },
    streamFn: (_model, _context, _options) => {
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

  if (!rpcIo.lineHandler) {
    throw new Error("expected line handler to be attached");
  }
  return {
    lineHandler: rpcIo.lineHandler,
    cleanup: async () => {
      try {
        if (session.isStreaming) {
          await session.abort();
        }
      } catch {
        // ignore test cleanup failures
      }
      session.dispose();
      if (existsSync(tempDir)) {
        rmSync(tempDir, { recursive: true });
      }
    },
  };
}

describe("RPC compaction event forwarding", () => {
  afterEach(() => {
    rpcIo.outputLines = [];
    rpcIo.lineHandler = undefined;
  });

  it("forwards compaction_start and compaction_end as distinct messages with the reason", async () => {
    const { lineHandler, cleanup } = await startRpcMode();

    try {
      lineHandler(JSON.stringify({ id: "c1", type: "compact" }));

      await vi.waitFor(() => {
        const lines = parseOutputLines(rpcIo.outputLines);
        const start = lines.find((record) => record.type === "compaction_start");
        const end = lines.find((record) => record.type === "compaction_end");
        expect(start).toMatchObject({ type: "compaction_start", reason: "manual" });
        expect(end).toMatchObject({ type: "compaction_end", reason: "manual" });
      });

      // The empty session cannot compact; the failure still reaches the
      // client both as a compaction_end notification and as the response.
      const lines = parseOutputLines(rpcIo.outputLines);
      const end = lines.find((record) => record.type === "compaction_end");
      expect(end?.errorMessage).toContain("Compaction failed");
      const response = lines.find(
        (record) =>
          record.id === "c1" && record.type === "response" && record.command === "compact",
      );
      expect(response).toMatchObject({ success: false });
    } finally {
      await cleanup();
    }
  });
});
