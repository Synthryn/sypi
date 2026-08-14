import {
  type AssistantMessage,
  type AssistantMessageEvent,
  EventStream,
  getModel,
} from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type AgentToolUpdateCallback,
  type StreamFn,
  setDefaultStreamFn,
} from "../src/index.ts";

// Mock stream that mimics AssistantMessageEventStream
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
    api: "openai-responses",
    provider: "openai",
    model: "mock",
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

type ToolCallContent = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

function createAssistantToolUseMessage(content: ToolCallContent[]): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-responses",
    provider: "openai",
    model: "mock",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: Date.now(),
  };
}

const unusedStreamFunction: StreamFn = () => {
  throw new Error("Unexpected stream call");
};

/** Placeholder deferred resolve, replaced synchronously by the Promise executor before any use. */
function noopResolve(): void {}

function createDeferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolve = noopResolve;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("Agent", () => {
  it("uses the configured default when a legacy caller omits streamFn", async () => {
    let calls = 0;
    setDefaultStreamFn(() => {
      calls++;
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        const message = createAssistantMessage("fallback");
        stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    });

    try {
      const agent = Reflect.construct(Agent, [{}]) as Agent;
      await agent.prompt("Hello");
      expect(calls).toBe(1);
    } finally {
      setDefaultStreamFn(undefined);
    }
  });

  it("should create an agent instance with default state", () => {
    const agent = new Agent({ streamFn: unusedStreamFunction });

    expect(agent.state).toBeDefined();
    expect(agent.state.systemPrompt).toBe("");
    expect(agent.state.model).toBeDefined();
    expect(agent.state.thinkingLevel).toBe("off");
    expect(agent.state.tools).toEqual([]);
    expect(agent.state.messages).toEqual([]);
    expect(agent.state.isStreaming).toBe(false);
    expect(agent.state.streamingMessage).toBe(undefined);
    expect(agent.state.pendingToolCalls).toEqual(new Set());
    expect(agent.state.errorMessage).toBeUndefined();
  });

  it("should create an agent instance with custom initial state", () => {
    const customModel = getModel("openai", "gpt-4o-mini");
    const agent = new Agent({
      streamFn: unusedStreamFunction,
      initialState: {
        systemPrompt: "You are a helpful assistant.",
        model: customModel,
        thinkingLevel: "low",
      },
    });

    expect(agent.state.systemPrompt).toBe("You are a helpful assistant.");
    expect(agent.state.model).toBe(customModel);
    expect(agent.state.thinkingLevel).toBe("low");
  });

  it("validates the configurable parallel tool-call cap", () => {
    expect(() => new Agent({ streamFn: unusedStreamFunction, maxParallelToolCalls: 0 })).toThrow(
      "agent: maxParallelToolCalls must be a positive safe integer",
    );
    expect(() => new Agent({ streamFn: unusedStreamFunction, maxParallelToolCalls: 1.5 })).toThrow(
      "agent: maxParallelToolCalls must be a positive safe integer",
    );

    const agent = new Agent({ streamFn: unusedStreamFunction, maxParallelToolCalls: 2 });
    expect(agent.maxParallelToolCalls).toBe(2);
    expect(() => {
      agent.maxParallelToolCalls = Number.POSITIVE_INFINITY;
    }).toThrow("agent: maxParallelToolCalls must be a positive safe integer");
  });

  it("should subscribe to events", () => {
    const agent = new Agent({ streamFn: unusedStreamFunction });

    let eventCount = 0;
    const unsubscribe = agent.subscribe((_event) => {
      eventCount++;
    });

    // No initial event on subscribe
    expect(eventCount).toBe(0);

    // State mutators don't emit events
    agent.state.systemPrompt = "Test prompt";
    expect(eventCount).toBe(0);
    expect(agent.state.systemPrompt).toBe("Test prompt");

    // Unsubscribe should work
    unsubscribe();
    agent.state.systemPrompt = "Another prompt";
    expect(eventCount).toBe(0); // Should not increase
  });

  it("emits full lifecycle events for thrown run failures", async () => {
    const agent = new Agent({
      streamFn: () => {
        throw new Error("provider exploded");
      },
    });
    const events: string[] = [];
    agent.subscribe((event) => {
      events.push(event.type);
    });

    await agent.prompt("hello");

    expect(events).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
    const lastMessage = agent.state.messages[agent.state.messages.length - 1];
    expect(lastMessage?.role).toBe("assistant");
    if (lastMessage?.role !== "assistant") throw new Error("Expected assistant message");
    expect(lastMessage.stopReason).toBe("error");
    expect(lastMessage.errorMessage).toBe("provider exploded");
    expect(agent.state.errorMessage).toBe("provider exploded");
  });

  it("does not re-emit a terminal agent_end when a subscriber throws", async () => {
    const agent = new Agent({
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
        });
        return stream;
      },
    });
    const events: string[] = [];
    agent.subscribe((event) => {
      events.push(event.type);
      if (event.type === "agent_end") throw new Error("subscriber exploded");
    });

    await expect(agent.prompt("hello")).rejects.toThrow("subscriber exploded");

    expect(events.filter((type) => type === "agent_end")).toEqual(["agent_end"]);
    expect(agent.state.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    const lastMessage = agent.state.messages[agent.state.messages.length - 1];
    if (lastMessage?.role !== "assistant") throw new Error("Expected assistant message");
    expect(lastMessage.errorMessage).toBeUndefined();
    expect(agent.state.isStreaming).toBe(false);
  });

  it("should await async subscribers before prompt resolves", async () => {
    const barrier = createDeferred();
    const agent = new Agent({
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
        });
        return stream;
      },
    });

    let listenerFinished = false;
    agent.subscribe(async (event) => {
      if (event.type === "agent_end") {
        await barrier.promise;
        listenerFinished = true;
      }
    });

    let promptResolved = false;
    const promptPromise = agent.prompt("hello").then(() => (promptResolved = true));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(promptResolved).toBe(false);
    expect(listenerFinished).toBe(false);
    expect(agent.state.isStreaming).toBe(true);

    barrier.resolve();
    await promptPromise;

    expect(listenerFinished).toBe(true);
    expect(promptResolved).toBe(true);
    expect(agent.state.isStreaming).toBe(false);
  });

  it("waitForIdle should wait for async subscribers", async () => {
    const barrier = createDeferred();
    const agent = new Agent({
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({ type: "done", reason: "stop", message: createAssistantMessage("ok") });
        });
        return stream;
      },
    });

    agent.subscribe(async (event) => {
      if (event.type === "message_end" && event.message.role === "assistant") {
        await barrier.promise;
      }
    });

    const promptPromise = agent.prompt("hello");
    let idleResolved = false;
    const idlePromise = agent.waitForIdle().then(() => (idleResolved = true));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(idleResolved).toBe(false);
    expect(agent.state.isStreaming).toBe(true);

    barrier.resolve();
    await Promise.all([promptPromise, idlePromise]);

    expect(idleResolved).toBe(true);
    expect(agent.state.isStreaming).toBe(false);
  });

  it("coalesces queue wakes admitted by terminal listeners before becoming idle", async () => {
    const lateRunStarted = createDeferred();
    const releaseLateRun = createDeferred();
    let requestCount = 0;
    let agentEndCount = 0;
    const eventTypes: string[] = [];
    const agent = new Agent({
      streamFn: () => {
        requestCount++;
        const currentRequest = requestCount;
        const stream = new MockAssistantStream();
        if (currentRequest === 1) {
          queueMicrotask(() => {
            stream.push({
              type: "done",
              reason: "stop",
              message: createAssistantMessage("initial"),
            });
          });
        } else {
          lateRunStarted.resolve();
          void releaseLateRun.promise.then(() => {
            stream.push({
              type: "done",
              reason: "stop",
              message: createAssistantMessage(`late ${currentRequest}`),
            });
            return undefined;
          });
        }
        return stream;
      },
    });
    agent.subscribe((event) => {
      eventTypes.push(event.type);
      if (event.type !== "agent_end") return;
      agentEndCount++;
      if (agentEndCount !== 1) return;
      agent.followUp({ role: "user", content: "late one", timestamp: Date.now() });
      agent.followUp({ role: "user", content: "late two", timestamp: Date.now() + 1 });
    });

    const promptPromise = agent.prompt("initial");
    let idleResolved = false;
    const idlePromise = agent.awaitIdle().then(() => {
      idleResolved = true;
      return undefined;
    });

    expect(agent.active).toBe(true);
    await lateRunStarted.promise;
    expect(idleResolved).toBe(false);
    expect(requestCount).toBe(2);

    releaseLateRun.resolve();
    await Promise.all([promptPromise, idlePromise]);

    expect(agent.active).toBe(false);
    expect(idleResolved).toBe(true);
    expect(requestCount).toBe(3);
    expect(eventTypes.filter((type) => type === "agent_start")).toHaveLength(2);
    expect(eventTypes.filter((type) => type === "agent_end")).toHaveLength(2);
    expect(agent.hasQueuedMessages()).toBe(false);
  });

  it("wakes queued idle work explicitly", async () => {
    let requestCount = 0;
    const agent = new Agent({
      streamFn: () => {
        requestCount++;
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "stop",
            message: createAssistantMessage("awake"),
          });
        });
        return stream;
      },
    });
    agent.steer({ role: "user", content: "queued", timestamp: Date.now() });

    expect(agent.active).toBe(false);
    expect(requestCount).toBe(0);
    await agent.wake();

    expect(agent.active).toBe(false);
    expect(requestCount).toBe(1);
    expect(agent.hasQueuedMessages()).toBe(false);
  });

  it("interrupts with a reason and waits for owned cleanup", async () => {
    const started = createDeferred();
    let receivedSignal: AbortSignal | undefined;
    const agent = new Agent({
      streamFn: (_model, _context, options) => {
        const stream = new MockAssistantStream();
        receivedSignal = options?.signal;
        receivedSignal?.addEventListener(
          "abort",
          () => {
            stream.push({
              type: "error",
              reason: "aborted",
              error: {
                ...createAssistantMessage("aborted"),
                stopReason: "aborted",
                errorMessage: "interrupted",
              },
            });
          },
          { once: true },
        );
        started.resolve();
        return stream;
      },
    });

    const promptPromise = agent.prompt("wait");
    await started.promise;
    const reason = new Error("stop requested");
    await agent.interrupt(reason);
    await promptPromise;

    expect(receivedSignal?.aborted).toBe(true);
    expect(receivedSignal?.reason).toBe(reason);
    expect(agent.active).toBe(false);
  });

  it("should pass the active abort signal to subscribers", async () => {
    let receivedSignal: AbortSignal | undefined;
    const agent = new Agent({
      streamFn: (_model, _context, options) => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({ type: "start", partial: createAssistantMessage("") });
          const checkAbort = () => {
            if (options?.signal?.aborted) {
              stream.push({
                type: "error",
                reason: "aborted",
                error: createAssistantMessage("Aborted"),
              });
            } else {
              setTimeout(checkAbort, 5);
            }
          };
          checkAbort();
        });
        return stream;
      },
    });

    agent.subscribe((event, signal) => {
      if (event.type === "agent_start") {
        receivedSignal = signal;
      }
    });

    const promptPromise = agent.prompt("hello");
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(receivedSignal).toBeDefined();
    expect(receivedSignal?.aborted).toBe(false);

    agent.abort();
    await promptPromise;

    expect(receivedSignal?.aborted).toBe(true);
  });

  it("should ignore tool updates after the tool execution settles", async () => {
    const toolSchema = Type.Object({});
    let delayedUpdate: AgentToolUpdateCallback<{ status: string }> | undefined;
    const events: AgentEvent[] = [];
    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (error: unknown) => {
      unhandledRejections.push(error);
    };
    const tool: AgentTool<typeof toolSchema, { status: string }> = {
      name: "delayed_tool",
      label: "Delayed Tool",
      description: "Captures progress callbacks",
      parameters: toolSchema,
      async execute(_toolCallId, _params, _signal, onUpdate) {
        delayedUpdate = onUpdate;
        onUpdate?.({
          content: [{ type: "text", text: "running" }],
          details: { status: "running" },
        });
        return {
          content: [{ type: "text", text: "ok" }],
          details: { status: "done" },
          terminate: true,
        };
      },
    };
    const agent = new Agent({
      initialState: { tools: [tool] },
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "toolUse",
            message: createAssistantToolUseMessage([
              { type: "toolCall", id: "call-1", name: "delayed_tool", arguments: {} },
            ]),
          });
        });
        return stream;
      },
    });
    agent.subscribe((event) => {
      events.push(event);
    });

    process.on("unhandledRejection", onUnhandledRejection);
    try {
      await agent.prompt("run tool");
      const eventCountAfterPrompt = events.length;

      delayedUpdate?.({
        content: [{ type: "text", text: "late" }],
        details: { status: "late" },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(events.filter((event) => event.type === "tool_execution_update")).toHaveLength(1);
      expect(events).toHaveLength(eventCountAfterPrompt);
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandledRejection);
    }
  });

  it("should ignore a settled parallel tool update while another tool is still running", async () => {
    const toolSchema = Type.Object({});
    const slowStarted = createDeferred();
    const settledToolEnded = createDeferred();
    const releaseSlow = createDeferred();
    let settledToolUpdate: AgentToolUpdateCallback<{ status: string }> | undefined;
    const events: AgentEvent[] = [];
    const settledTool: AgentTool<typeof toolSchema, { status: string }> = {
      name: "settled_tool",
      label: "Settled Tool",
      description: "Captures progress callbacks",
      parameters: toolSchema,
      async execute(_toolCallId, _params, _signal, onUpdate) {
        settledToolUpdate = onUpdate;
        return {
          content: [{ type: "text", text: "done" }],
          details: { status: "done" },
          terminate: true,
        };
      },
    };
    const slowTool: AgentTool<typeof toolSchema, { status: string }> = {
      name: "slow_tool",
      label: "Slow Tool",
      description: "Keeps the agent run active",
      parameters: toolSchema,
      async execute() {
        slowStarted.resolve();
        await releaseSlow.promise;
        return {
          content: [{ type: "text", text: "done" }],
          details: { status: "done" },
          terminate: true,
        };
      },
    };
    const agent = new Agent({
      initialState: { tools: [settledTool, slowTool] },
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "toolUse",
            message: createAssistantToolUseMessage([
              { type: "toolCall", id: "call-1", name: "settled_tool", arguments: {} },
              { type: "toolCall", id: "call-2", name: "slow_tool", arguments: {} },
            ]),
          });
        });
        return stream;
      },
    });
    agent.subscribe((event) => {
      events.push(event);
      if (
        event.type === "message_end" &&
        event.message.role === "toolResult" &&
        event.message.toolCallId === "call-1"
      ) {
        settledToolEnded.resolve();
      }
    });

    const promptPromise = agent.prompt("run tools");
    await Promise.all([slowStarted.promise, settledToolEnded.promise]);
    const eventCountBeforeLateUpdate = events.length;

    settledToolUpdate?.({
      content: [{ type: "text", text: "late" }],
      details: { status: "late" },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toHaveLength(eventCountBeforeLateUpdate);

    releaseSlow.resolve();
    await promptPromise;
    expect(events.filter((event) => event.type === "tool_execution_update")).toHaveLength(0);
  });

  it("settles every parallel tool before reporting a terminal listener failure", async () => {
    const toolSchema = Type.Object({});
    const slowStarted = createDeferred();
    const firstTerminal = createDeferred();
    const releaseSlow = createDeferred();
    const fastTool: AgentTool<typeof toolSchema, undefined> = {
      name: "fast_tool",
      label: "Fast Tool",
      description: "Completes immediately",
      parameters: toolSchema,
      async execute() {
        return { content: [{ type: "text", text: "fast" }], details: undefined };
      },
    };
    const slowTool: AgentTool<typeof toolSchema, undefined> = {
      name: "slow_tool",
      label: "Slow Tool",
      description: "Waits for release",
      parameters: toolSchema,
      async execute() {
        slowStarted.resolve();
        await releaseSlow.promise;
        return { content: [{ type: "text", text: "slow" }], details: undefined };
      },
    };
    const events: AgentEvent[] = [];
    const agent = new Agent({
      initialState: { tools: [fastTool, slowTool] },
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "toolUse",
            message: createAssistantToolUseMessage([
              { type: "toolCall", id: "call-fast", name: "fast_tool", arguments: {} },
              { type: "toolCall", id: "call-slow", name: "slow_tool", arguments: {} },
            ]),
          });
        });
        return stream;
      },
    });
    let shouldThrow = true;
    agent.subscribe((event) => {
      events.push(event);
      if (shouldThrow && event.type === "tool_execution_end" && event.toolCallId === "call-fast") {
        shouldThrow = false;
        firstTerminal.resolve();
        throw new Error("terminal listener failed");
      }
    });

    const promptPromise = agent.prompt("run tools");
    await Promise.all([slowStarted.promise, firstTerminal.promise]);

    expect(events.some((event) => event.type === "agent_end")).toBe(false);
    expect(agent.active).toBe(true);
    releaseSlow.resolve();
    await promptPromise;

    const terminalEvents = events.filter(
      (event): event is Extract<AgentEvent, { type: "tool_execution_end" }> =>
        event.type === "tool_execution_end",
    );
    expect(terminalEvents.map((event) => event.toolCallId)).toEqual(["call-fast", "call-slow"]);
    expect(terminalEvents.map((event) => event.isError)).toEqual([false, false]);
    const agentEndIndex = events.findIndex((event) => event.type === "agent_end");
    const lastTerminalIndex = events.findLastIndex((event) => event.type === "tool_execution_end");
    expect(lastTerminalIndex).toBeLessThan(agentEndIndex);
    expect(agent.state.pendingToolCalls).toEqual(new Set());
    expect(agent.state.errorMessage).toBe("terminal listener failed");
  });

  it("should update state with mutators", () => {
    const agent = new Agent({ streamFn: unusedStreamFunction });

    agent.state.systemPrompt = "Custom prompt";
    expect(agent.state.systemPrompt).toBe("Custom prompt");

    const newModel = getModel("google", "gemini-2.5-flash");
    agent.state.model = newModel;
    expect(agent.state.model).toBe(newModel);

    agent.state.thinkingLevel = "high";
    expect(agent.state.thinkingLevel).toBe("high");

    const tools = [{ name: "test", description: "test tool" } as unknown as AgentTool];
    agent.state.tools = tools;
    expect(agent.state.tools).toEqual(tools);
    expect(agent.state.tools).not.toBe(tools); // Should be a copy

    const messages = [{ role: "user" as const, content: "Hello", timestamp: Date.now() }];
    agent.state.messages = messages;
    expect(agent.state.messages).toEqual(messages);
    expect(agent.state.messages).not.toBe(messages); // Should be a copy

    const newMessage = {
      role: "assistant" as const,
      content: [{ type: "text" as const, text: "Hi" }],
    };
    agent.state.messages.push(newMessage as unknown as AgentMessage);
    expect(agent.state.messages).toHaveLength(2);
    expect(agent.state.messages[1]).toBe(newMessage);

    agent.state.messages = [];
    expect(agent.state.messages).toEqual([]);
  });

  it("should support steering message queue", async () => {
    const agent = new Agent({ streamFn: unusedStreamFunction });

    const message = { role: "user" as const, content: "Steering message", timestamp: Date.now() };
    agent.steer(message);

    expect(agent.hasQueuedMessages()).toBe(true);
    expect(agent.state.messages).not.toContainEqual(message);
    expect(agent.removeSteeringMessage(message)).toBe(true);
    expect(agent.hasQueuedMessages()).toBe(false);
  });

  it("should support follow-up message queue", async () => {
    const agent = new Agent({ streamFn: unusedStreamFunction });

    const message = { role: "user" as const, content: "Follow-up message", timestamp: Date.now() };
    agent.followUp(message);

    expect(agent.hasQueuedMessages()).toBe(true);
    expect(agent.state.messages).not.toContainEqual(message);
    expect(agent.removeFollowUpMessage(message)).toBe(true);
    expect(agent.hasQueuedMessages()).toBe(false);
  });

  it("removes only the exact queued message", () => {
    const agent = new Agent({ streamFn: unusedStreamFunction });
    const first = { role: "user" as const, content: "same", timestamp: 1 };
    const second = { role: "user" as const, content: "same", timestamp: 2 };
    agent.steer(first);
    agent.steer(second);

    expect(agent.removeSteeringMessage(first)).toBe(true);
    expect(agent.removeSteeringMessage(first)).toBe(false);
    expect(agent.hasQueuedMessages()).toBe(true);
    expect(agent.removeSteeringMessage(second)).toBe(true);
    expect(agent.hasQueuedMessages()).toBe(false);
  });

  it("should handle abort controller", () => {
    const agent = new Agent({ streamFn: unusedStreamFunction });

    agent.steer({ role: "user", content: "keep", timestamp: 1 });
    const result = agent.abort();

    expect(result).toEqual({
      runWasActive: false,
      queuedWork: "preserve",
      clearedSteeringMessages: 0,
      clearedFollowUpMessages: 0,
    });
    expect(agent.hasQueuedMessages()).toBe(true);
  });

  it("applies queue disposition atomically and waits for aborted tool cleanup", async () => {
    const schema = Type.Object({});
    const started = createDeferred();
    const abortObserved = createDeferred();
    const releaseCleanup = createDeferred();
    const tool: AgentTool<typeof schema, undefined> = {
      name: "slow",
      label: "Slow",
      description: "Slow tool",
      parameters: schema,
      async execute(_toolCallId, _params, signal) {
        signal?.addEventListener("abort", () => abortObserved.resolve(), { once: true });
        started.resolve();
        await releaseCleanup.promise;
        return { content: [{ type: "text", text: "clean" }], details: undefined };
      },
    };
    let requests = 0;
    const agent = new Agent({
      initialState: { tools: [tool] },
      maxParallelToolCalls: 1,
      streamFn: () => {
        requests++;
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "toolUse",
            message: createAssistantToolUseMessage([
              { type: "toolCall", id: "call-1", name: "slow", arguments: {} },
            ]),
          });
        });
        return stream;
      },
    });

    const prompt = agent.prompt("run");
    await started.promise;
    agent.steer({ role: "user", content: "discard steer", timestamp: 2 });
    agent.followUp({ role: "user", content: "discard follow-up", timestamp: 3 });
    const result = agent.abort({ queuedWork: "discard" });
    agent.followUp({ role: "user", content: "next run", timestamp: 4 });

    expect(result).toEqual({
      runWasActive: true,
      queuedWork: "discard",
      clearedSteeringMessages: 1,
      clearedFollowUpMessages: 1,
    });
    await abortObserved.promise;
    let idle = false;
    const idlePromise = agent.waitForIdle().then(() => {
      idle = true;
      return idle;
    });
    await Promise.resolve();
    expect(idle).toBe(false);
    expect(agent.state.isStreaming).toBe(true);

    releaseCleanup.resolve();
    await Promise.all([prompt, idlePromise]);
    expect(requests).toBe(1);
    expect(agent.state.isStreaming).toBe(false);
    expect(agent.state.pendingToolCalls).toEqual(new Set());
    expect(agent.hasQueuedMessages()).toBe(true);
  });

  it("restores a preserved queue claim and suppresses its stale wakeup", async () => {
    const schema = Type.Object({});
    const queuedMessage = { role: "user" as const, content: "next run", timestamp: 5 };
    const tool: AgentTool<typeof schema, undefined> = {
      name: "fast",
      label: "Fast",
      description: "Fast tool",
      parameters: schema,
      async execute() {
        return { content: [{ type: "text", text: "done" }], details: undefined };
      },
    };
    let requests = 0;
    let turns = 0;
    const agent = new Agent({
      initialState: { tools: [tool] },
      streamFn: () => {
        requests++;
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "toolUse",
            message: createAssistantToolUseMessage([
              { type: "toolCall", id: "call-1", name: "fast", arguments: {} },
            ]),
          });
        });
        return stream;
      },
    });
    agent.subscribe((event) => {
      if (event.type === "tool_execution_end") agent.steer(queuedMessage);
      if (event.type === "turn_start") {
        turns++;
        if (turns === 2) agent.abort({ queuedWork: "preserve" });
      }
    });

    await agent.prompt("run");

    expect(requests).toBe(1);
    expect(turns).toBe(2);
    expect(agent.hasQueuedMessages()).toBe(true);
    expect(agent.removeSteeringMessage(queuedMessage)).toBe(true);
  });

  it("should throw when prompt() called while streaming", async () => {
    let abortSignal: AbortSignal | undefined;
    const agent = new Agent({
      // Use a stream function that responds to abort
      streamFn: (_model, _context, options) => {
        abortSignal = options?.signal;
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({ type: "start", partial: createAssistantMessage("") });
          // Check abort signal periodically
          const checkAbort = () => {
            if (abortSignal?.aborted) {
              stream.push({
                type: "error",
                reason: "aborted",
                error: createAssistantMessage("Aborted"),
              });
            } else {
              setTimeout(checkAbort, 5);
            }
          };
          checkAbort();
        });
        return stream;
      },
    });

    // Start first prompt (don't await, it will block until abort)
    const firstPrompt = agent.prompt("First message");

    // Wait a tick for isStreaming to be set
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(agent.state.isStreaming).toBe(true);

    // Second prompt should reject
    await expect(agent.prompt("Second message")).rejects.toThrow(
      "Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.",
    );

    // Cleanup - abort to stop the stream
    agent.abort();
    await firstPrompt.catch(() => {}); // Ignore abort error
  });

  it("should throw when continue() called while streaming", async () => {
    let abortSignal: AbortSignal | undefined;
    const agent = new Agent({
      streamFn: (_model, _context, options) => {
        abortSignal = options?.signal;
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({ type: "start", partial: createAssistantMessage("") });
          const checkAbort = () => {
            if (abortSignal?.aborted) {
              stream.push({
                type: "error",
                reason: "aborted",
                error: createAssistantMessage("Aborted"),
              });
            } else {
              setTimeout(checkAbort, 5);
            }
          };
          checkAbort();
        });
        return stream;
      },
    });

    // Start first prompt
    const firstPrompt = agent.prompt("First message");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(agent.state.isStreaming).toBe(true);

    // continue() should reject
    await expect(agent.continue()).rejects.toThrow(
      "Agent is already processing. Wait for completion before continuing.",
    );

    // Cleanup
    agent.abort();
    await firstPrompt.catch(() => {});
  });

  it("continue() should process queued follow-up messages after an assistant turn", async () => {
    const agent = new Agent({
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "stop",
            message: createAssistantMessage("Processed"),
          });
        });
        return stream;
      },
    });

    agent.state.messages = [
      {
        role: "user",
        content: [{ type: "text", text: "Initial" }],
        timestamp: Date.now() - 10,
      },
      createAssistantMessage("Initial response"),
    ];

    agent.followUp({
      role: "user",
      content: [{ type: "text", text: "Queued follow-up" }],
      timestamp: Date.now(),
    });

    await expect(agent.continue()).resolves.toBeUndefined();

    const hasQueuedFollowUp = agent.state.messages.some((message) => {
      if (message.role !== "user") return false;
      if (typeof message.content === "string") return message.content === "Queued follow-up";
      return message.content.some(
        (part) => part.type === "text" && part.text === "Queued follow-up",
      );
    });

    expect(hasQueuedFollowUp).toBe(true);
    expect(agent.state.messages[agent.state.messages.length - 1].role).toBe("assistant");
  });

  it("continue() should keep one-at-a-time steering semantics from assistant tail", async () => {
    let responseCount = 0;
    const agent = new Agent({
      streamFn: () => {
        const stream = new MockAssistantStream();
        responseCount++;
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "stop",
            message: createAssistantMessage(`Processed ${responseCount}`),
          });
        });
        return stream;
      },
    });

    agent.state.messages = [
      {
        role: "user",
        content: [{ type: "text", text: "Initial" }],
        timestamp: Date.now() - 10,
      },
      createAssistantMessage("Initial response"),
    ];

    agent.steer({
      role: "user",
      content: [{ type: "text", text: "Steering 1" }],
      timestamp: Date.now(),
    });
    agent.steer({
      role: "user",
      content: [{ type: "text", text: "Steering 2" }],
      timestamp: Date.now() + 1,
    });

    await expect(agent.continue()).resolves.toBeUndefined();

    const recentMessages = agent.state.messages.slice(-4);
    expect(recentMessages.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(responseCount).toBe(2);
  });

  it("keeps legacy prepareNextTurn signal callback behavior", async () => {
    const schema = Type.Object({});
    const tool: AgentTool<typeof schema> = {
      name: "noop",
      label: "Noop",
      description: "Noop tool",
      parameters: schema,
      execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
    };
    let requestCount = 0;
    let sawAbortSignal = false;
    const agent = new Agent({
      initialState: { tools: [tool] },
      prepareNextTurn: async (signal) => {
        sawAbortSignal = signal instanceof AbortSignal;
        return undefined;
      },
      streamFn: () => {
        requestCount++;
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          if (requestCount === 1) {
            const message = createAssistantToolUseMessage([
              { type: "toolCall", id: "tool-1", name: "noop", arguments: {} },
            ]);
            stream.push({ type: "done", reason: "toolUse", message });
            return;
          }
          const message = createAssistantMessage("done");
          stream.push({ type: "done", reason: "stop", message });
        });
        return stream;
      },
    });

    await agent.prompt("start");

    expect(requestCount).toBe(2);
    expect(sawAbortSignal).toBe(true);
  });

  it("forwards sessionId to streamFunction options", async () => {
    let receivedSessionId: string | undefined;
    const agent = new Agent({
      sessionId: "session-abc",
      streamFn: (_model, _context, options) => {
        receivedSessionId = options?.sessionId;
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          const message = createAssistantMessage("ok");
          stream.push({ type: "done", reason: "stop", message });
        });
        return stream;
      },
    });

    await agent.prompt("hello");
    expect(receivedSessionId).toBe("session-abc");

    // Test setter
    agent.sessionId = "session-def";
    expect(agent.sessionId).toBe("session-def");

    await agent.prompt("hello again");
    expect(receivedSessionId).toBe("session-def");
  });
});
