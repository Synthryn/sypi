import type { AssistantMessage, ImageContent } from "@synthryn/sypi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionShutdownEvent } from "../src/index.ts";
import type { AgentSessionEvent, SessionStats } from "../src/core/agent-session.ts";
import { runPrintMode } from "../src/modes/print-mode.ts";

type EmitEvent = SessionShutdownEvent;

type FakeExtensionRunner = {
  hasHandlers: (eventType: string) => boolean;
  emit: ReturnType<typeof vi.fn<(event: EmitEvent) => Promise<void>>>;
};

type FakeSession = {
  sessionManager: {
    getHeader: () => object | undefined;
    getSessionId: () => string;
  };
  agent: { waitForIdle: () => Promise<void> };
  state: { messages: AssistantMessage[] };
  extensionRunner: FakeExtensionRunner;
  getSessionStats: () => SessionStats;
  bindExtensions: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  prompt: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
};

type FakeRuntimeHost = {
  session: FakeSession;
  newSession: ReturnType<typeof vi.fn>;
  fork: ReturnType<typeof vi.fn>;
  switchSession: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  setRebindSession: ReturnType<typeof vi.fn>;
};

const outputIo = vi.hoisted(() => ({ lines: [] as string[] }));

vi.mock("../src/core/output-guard.ts", () => ({
  flushRawStdout: vi.fn<() => Promise<void>>(async () => {}),
  writeRawStdout: (line: string) => {
    if (line.length > 0) {
      outputIo.lines.push(line);
    }
  },
}));

function createAssistantMessage(options?: {
  text?: string;
  stopReason?: AssistantMessage["stopReason"];
  errorMessage?: string;
  usage?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    cost?: number;
  };
}): AssistantMessage {
  const usage = options?.usage;
  return {
    role: "assistant",
    content: options?.text ? [{ type: "text", text: options.text }] : [],
    api: "openai-responses",
    provider: "openai",
    model: "gpt-4o-mini",
    usage: {
      input: usage?.input ?? 0,
      output: usage?.output ?? 0,
      cacheRead: usage?.cacheRead ?? 0,
      cacheWrite: usage?.cacheWrite ?? 0,
      totalTokens: (usage?.input ?? 0) + (usage?.output ?? 0),
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: usage?.cost ?? 0,
      },
    },
    stopReason: options?.stopReason ?? "stop",
    errorMessage: options?.errorMessage,
    timestamp: Date.now(),
  };
}

function computeSessionStats(messages: AssistantMessage[]): SessionStats {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let cost = 0;
  for (const message of messages) {
    input += message.usage.input;
    output += message.usage.output;
    cacheRead += message.usage.cacheRead;
    cacheWrite += message.usage.cacheWrite;
    cost += message.usage.cost.total;
  }
  return {
    sessionFile: undefined,
    sessionId: "test-session-1",
    userMessages: 0,
    assistantMessages: messages.length,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: messages.length,
    tokens: {
      input,
      output,
      cacheRead,
      cacheWrite,
      total: input + output + cacheRead + cacheWrite,
    },
    cost,
  };
}

function createRuntimeHost(assistantMessage: AssistantMessage): FakeRuntimeHost {
  const extensionRunner: FakeExtensionRunner = {
    hasHandlers: (eventType: string) => eventType === "session_shutdown",
    emit: vi.fn<(event: EmitEvent) => Promise<void>>(async () => {}),
  };

  const state = { messages: [assistantMessage] };

  const session: FakeSession = {
    sessionManager: {
      getHeader: () => undefined,
      getSessionId: () => "test-session-1",
    },
    agent: { waitForIdle: async () => {} },
    state,
    extensionRunner,
    getSessionStats: vi.fn<() => SessionStats>(() => computeSessionStats(state.messages)),
    bindExtensions: vi.fn<() => Promise<void>>(async () => {}),
    subscribe: vi.fn<() => () => void>(() => () => {}),
    prompt: vi.fn<() => Promise<void>>(async () => {}),
    reload: vi.fn<() => Promise<void>>(async () => {}),
  };

  return {
    session,
    newSession: vi.fn<() => Promise<undefined>>(async () => undefined),
    fork: vi.fn<() => Promise<{ selectedText: string }>>(async () => ({ selectedText: "" })),
    switchSession: vi.fn<() => Promise<undefined>>(async () => undefined),
    dispose: vi.fn<() => Promise<void>>(async () => {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    }),
    setRebindSession: vi.fn<() => void>(),
  };
}

/** Emit stream events while a prompt is running, mirroring a live agent run. */
function emitDuringPrompt(session: FakeSession, events: AgentSessionEvent[]): void {
  let handler: ((event: AgentSessionEvent) => void) | undefined;
  session.subscribe.mockImplementation((callback: (event: AgentSessionEvent) => void) => {
    handler = callback;
    return () => {};
  });
  // oxlint-disable-next-line typescript/no-misused-promises -- vi.fn<() => Promise<void>> loses its generic through ReturnType<typeof vi.fn>
  session.prompt.mockImplementation(async () => {
    for (const event of events) {
      handler?.(event);
    }
  });
}

function lastLine(): string {
  const line = outputIo.lines.at(-1);
  if (line === undefined) throw new Error("no output lines captured");
  return line;
}

function parsedLines(): unknown[] {
  return outputIo.lines.map((line) => JSON.parse(line) as unknown);
}

afterEach(() => {
  outputIo.lines.splice(0);
  vi.restoreAllMocks();
});

describe("runPrintMode", () => {
  it("emits session_shutdown in text mode", async () => {
    const runtimeHost = createRuntimeHost(createAssistantMessage({ text: "done" }));
    const { session } = runtimeHost;
    const images: ImageContent[] = [{ type: "image", mimeType: "image/png", data: "abc" }];

    const exitCode = await runPrintMode(
      runtimeHost as unknown as Parameters<typeof runPrintMode>[0],
      {
        mode: "text",
        initialMessage: "Say done",
        initialImages: images,
      },
    );

    expect(exitCode).toBe(0);
    expect(session.prompt).toHaveBeenCalledWith("Say done", { images });
    expect(session.extensionRunner.emit).toHaveBeenCalledTimes(1);
    expect(session.extensionRunner.emit).toHaveBeenCalledWith({
      type: "session_shutdown",
      reason: "quit",
    });
  });

  it("emits session_shutdown in json mode", async () => {
    const runtimeHost = createRuntimeHost(createAssistantMessage({ text: "done" }));
    const { session } = runtimeHost;

    const exitCode = await runPrintMode(
      runtimeHost as unknown as Parameters<typeof runPrintMode>[0],
      {
        mode: "json",
        messages: ["hello"],
      },
    );

    expect(exitCode).toBe(0);
    expect(session.prompt).toHaveBeenCalledWith("hello");
    expect(session.extensionRunner.emit).toHaveBeenCalledTimes(1);
    expect(session.extensionRunner.emit).toHaveBeenCalledWith({
      type: "session_shutdown",
      reason: "quit",
    });
  });

  it("emits session_shutdown and returns non-zero on assistant error", async () => {
    const runtimeHost = createRuntimeHost(
      createAssistantMessage({ stopReason: "error", errorMessage: "provider failure" }),
    );
    const { session } = runtimeHost;
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const exitCode = await runPrintMode(
      runtimeHost as unknown as Parameters<typeof runPrintMode>[0],
      {
        mode: "text",
      },
    );

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith("provider failure\n");
    expect(session.extensionRunner.emit).toHaveBeenCalledTimes(1);
    expect(session.extensionRunner.emit).toHaveBeenCalledWith({
      type: "session_shutdown",
      reason: "quit",
    });
  });

  it("keeps text mode output unchanged and without a result envelope", async () => {
    const runtimeHost = createRuntimeHost(createAssistantMessage({ text: "plain answer" }));
    const { session } = runtimeHost;

    const exitCode = await runPrintMode(
      runtimeHost as unknown as Parameters<typeof runPrintMode>[0],
      {
        mode: "text",
        initialMessage: "hi",
      },
    );

    expect(exitCode).toBe(0);
    expect(outputIo.lines).toEqual(["plain answer\n"]);
    expect(session.getSessionStats).not.toHaveBeenCalled();
  });

  it("emits a success result envelope as the last line of a valid json stream", async () => {
    const assistantMessage = createAssistantMessage({
      text: "done",
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, cost: 0.0042 },
    });
    const runtimeHost = createRuntimeHost(assistantMessage);
    const { session } = runtimeHost;
    emitDuringPrompt(session, [
      { type: "message_start", message: assistantMessage },
      { type: "message_end", message: assistantMessage },
      { type: "turn_end", message: assistantMessage, toolResults: [] },
      { type: "agent_settled" },
    ]);

    const exitCode = await runPrintMode(
      runtimeHost as unknown as Parameters<typeof runPrintMode>[0],
      {
        mode: "json",
        messages: ["hello"],
      },
    );

    expect(exitCode).toBe(0);

    // The whole stream remains valid NDJSON (every line parses).
    const parsed = parsedLines();
    expect(parsed.map((line) => (line as { type?: string }).type)).toEqual([
      "message_start",
      "message_end",
      "turn_end",
      "agent_settled",
      "result",
    ]);

    const envelope = JSON.parse(lastLine()) as {
      type: string;
      subtype: string;
      is_error: boolean;
      result: string;
      session_id: string;
      total_cost_usd: number;
      duration_ms: number;
      num_turns: number;
      stop_reason: string;
      usage: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        total: number;
      };
    };
    expect(envelope.type).toBe("result");
    expect(envelope.subtype).toBe("success");
    expect(envelope.is_error).toBe(false);
    expect(envelope.result).toBe("done");
    expect(envelope.session_id).toBe("test-session-1");
    expect(envelope.total_cost_usd).toBe(0.0042);
    expect(typeof envelope.duration_ms).toBe("number");
    expect(envelope.num_turns).toBe(1);
    expect(envelope.stop_reason).toBe("stop");
    expect(envelope.usage).toEqual({
      input: 10,
      output: 5,
      cacheRead: 2,
      cacheWrite: 1,
      total: 18,
    });
  });

  it("emits an error envelope and returns non-zero when the assistant stops with error", async () => {
    const runtimeHost = createRuntimeHost(
      createAssistantMessage({ stopReason: "error", errorMessage: "provider failure" }),
    );

    const exitCode = await runPrintMode(
      runtimeHost as unknown as Parameters<typeof runPrintMode>[0],
      {
        mode: "json",
      },
    );

    expect(exitCode).toBe(1);
    const envelope = JSON.parse(lastLine()) as {
      subtype: string;
      is_error: boolean;
      result: string;
      stop_reason: string;
    };
    expect(envelope.subtype).toBe("error");
    expect(envelope.is_error).toBe(true);
    expect(envelope.result).toBe("provider failure");
    expect(envelope.stop_reason).toBe("error");
  });

  it("emits an aborted envelope and returns non-zero when the assistant stops aborted", async () => {
    const runtimeHost = createRuntimeHost(
      createAssistantMessage({ stopReason: "aborted", errorMessage: "cancelled by user" }),
    );

    const exitCode = await runPrintMode(
      runtimeHost as unknown as Parameters<typeof runPrintMode>[0],
      {
        mode: "json",
      },
    );

    expect(exitCode).toBe(1);
    const envelope = JSON.parse(lastLine()) as {
      subtype: string;
      is_error: boolean;
      result: string;
    };
    expect(envelope.subtype).toBe("aborted");
    expect(envelope.is_error).toBe(true);
    expect(envelope.result).toBe("cancelled by user");
  });

  it("emits an error envelope when the run throws", async () => {
    const runtimeHost = createRuntimeHost(createAssistantMessage({ text: "done" }));
    const { session } = runtimeHost;
    session.prompt.mockRejectedValue(new Error("boom"));
    const errorSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const exitCode = await runPrintMode(
      runtimeHost as unknown as Parameters<typeof runPrintMode>[0],
      {
        mode: "json",
        messages: ["hello"],
      },
    );

    expect(exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalledWith("boom\n");
    const envelope = JSON.parse(lastLine()) as {
      type: string;
      subtype: string;
      is_error: boolean;
      result: string;
      stop_reason: string;
      usage: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        total: number;
      };
    };
    expect(envelope.type).toBe("result");
    expect(envelope.subtype).toBe("error");
    expect(envelope.is_error).toBe(true);
    expect(envelope.result).toBe("boom");
    expect(envelope.stop_reason).toBe("error");
    expect(envelope.usage).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
  });
});
