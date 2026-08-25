import {
  type AssistantMessage,
  type AssistantMessageEvent,
  EventStream,
  type Message,
  type Model,
  type UserMessage,
} from "@synthryn/sypi-ai";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import { agentLoop, agentLoopContinue } from "../src/agent-loop.ts";
import { setDefaultStreamFn } from "../src/index.ts";
import type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  AgentToolCall,
} from "../src/types.ts";

// Mock stream for testing - mimics MockAssistantStream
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

function createUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function createModel(): Model<"openai-responses"> {
  return {
    id: "mock",
    name: "mock",
    api: "openai-responses",
    provider: "openai",
    baseUrl: "https://example.invalid",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 8192,
    maxTokens: 2048,
  };
}

function createAssistantMessage(
  content: AssistantMessage["content"],
  stopReason: Extract<AssistantMessage["stopReason"], "length" | "stop" | "toolUse"> = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-responses",
    provider: "openai",
    model: "mock",
    usage: createUsage(),
    stopReason,
    timestamp: Date.now(),
  };
}

function createUserMessage(text: string): UserMessage {
  return {
    role: "user",
    content: text,
    timestamp: Date.now(),
  };
}

function createToolCallStream(toolCalls: AgentToolCall[]) {
  let callIndex = 0;
  return () => {
    const stream = new MockAssistantStream();
    queueMicrotask(() => {
      const reason = callIndex === 0 ? "toolUse" : "stop";
      const message =
        callIndex === 0
          ? createAssistantMessage(toolCalls, reason)
          : createAssistantMessage([{ type: "text", text: "done" }]);
      stream.push({ type: "done", reason, message });
      callIndex++;
    });
    return stream;
  };
}

/** Placeholder deferred resolve, replaced synchronously by the Promise executor before any use. */
function noopResolve(): void {}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = noopResolve;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function runToolCalls(
  tools: AgentTool[],
  toolCalls: AgentToolCall[],
  config: Partial<AgentLoopConfig> = {},
  signal?: AbortSignal,
  events: AgentEvent[] = [],
): Promise<AgentMessage[]> {
  const stream = agentLoop(
    [createUserMessage("run")],
    { systemPrompt: "", messages: [], tools },
    { ...config, model: createModel(), convertToLlm: identityConverter },
    signal,
    createToolCallStream(toolCalls),
  );
  for await (const event of stream) {
    events.push(event);
  }
  return stream.result();
}

// Simple identity converter for tests - just passes through standard messages
function identityConverter(messages: AgentMessage[]): Message[] {
  return messages.filter(
    (m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult",
  ) as Message[];
}

describe("default stream function compatibility", () => {
  it("uses the configured default when a legacy caller omits streamFn", async () => {
    let calls = 0;
    setDefaultStreamFn(() => {
      calls++;
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        stream.push({
          type: "done",
          reason: "stop",
          message: createAssistantMessage([{ type: "text", text: "fallback" }]),
        });
      });
      return stream;
    });

    try {
      const context: AgentContext = { systemPrompt: "", messages: [], tools: [] };
      const config: AgentLoopConfig = { model: createModel(), convertToLlm: identityConverter };
      const stream = Reflect.apply(agentLoop, undefined, [
        [createUserMessage("Hello")],
        context,
        config,
        undefined,
      ]) as ReturnType<typeof agentLoop>;

      await stream.result();
      expect(calls).toBe(1);
    } finally {
      setDefaultStreamFn(undefined);
    }
  });
});

describe("agentLoop with AgentMessage", () => {
  it("should emit events with AgentMessage types", async () => {
    const context: AgentContext = {
      systemPrompt: "You are helpful.",
      messages: [],
      tools: [],
    };

    const userPrompt: AgentMessage = createUserMessage("Hello");

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
    };

    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        const message = createAssistantMessage([{ type: "text", text: "Hi there!" }]);
        stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    };

    const events: AgentEvent[] = [];
    const stream = agentLoop([userPrompt], context, config, undefined, streamFn);

    for await (const event of stream) {
      events.push(event);
    }

    const messages = await stream.result();

    // Should have user message and assistant message
    expect(messages.length).toBe(2);
    expect(messages[0].role).toBe("user");
    expect(messages[1].role).toBe("assistant");

    // Verify event sequence
    const eventTypes = events.map((e) => e.type);
    expect(eventTypes).toContain("agent_start");
    expect(eventTypes).toContain("turn_start");
    expect(eventTypes).toContain("message_start");
    expect(eventTypes).toContain("message_end");
    expect(eventTypes).toContain("turn_end");
    expect(eventTypes).toContain("agent_end");
  });

  it("should handle custom message types via convertToLlm", async () => {
    // Create a custom message type
    interface CustomNotification {
      role: "notification";
      text: string;
      timestamp: number;
    }

    const notification: CustomNotification = {
      role: "notification",
      text: "This is a notification",
      timestamp: Date.now(),
    };

    const context: AgentContext = {
      systemPrompt: "You are helpful.",
      messages: [notification as unknown as AgentMessage], // Custom message in context
      tools: [],
    };

    const userPrompt: AgentMessage = createUserMessage("Hello");

    let convertedMessages: Message[] = [];
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: (messages) => {
        // Filter out notifications, convert rest
        convertedMessages = messages
          .filter((m) => (m as { role: string }).role !== "notification")
          .filter(
            (m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult",
          ) as Message[];
        return convertedMessages;
      },
    };

    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        const message = createAssistantMessage([{ type: "text", text: "Response" }]);
        stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    };

    const events: AgentEvent[] = [];
    const stream = agentLoop([userPrompt], context, config, undefined, streamFn);

    for await (const event of stream) {
      events.push(event);
    }

    // The notification should have been filtered out in convertToLlm
    expect(convertedMessages.length).toBe(1); // Only user message
    expect(convertedMessages[0].role).toBe("user");
  });

  it("should apply transformContext before convertToLlm", async () => {
    const context: AgentContext = {
      systemPrompt: "You are helpful.",
      messages: [
        createUserMessage("old message 1"),
        createAssistantMessage([{ type: "text", text: "old response 1" }]),
        createUserMessage("old message 2"),
        createAssistantMessage([{ type: "text", text: "old response 2" }]),
      ],
      tools: [],
    };

    const userPrompt: AgentMessage = createUserMessage("new message");

    let transformedMessages: AgentMessage[] = [];
    let convertedMessages: Message[] = [];

    const config: AgentLoopConfig = {
      model: createModel(),
      transformContext: async (messages) => {
        // Keep only last 2 messages (prune old ones)
        transformedMessages = messages.slice(-2);
        return transformedMessages;
      },
      convertToLlm: (messages) => {
        convertedMessages = messages.filter(
          (m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult",
        ) as Message[];
        return convertedMessages;
      },
    };

    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        const message = createAssistantMessage([{ type: "text", text: "Response" }]);
        stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    };

    const stream = agentLoop([userPrompt], context, config, undefined, streamFn);

    for await (const _ of stream) {
      // consume
    }

    // transformContext should have been called first, keeping only last 2
    expect(transformedMessages.length).toBe(2);
    // Then convertToLlm receives the pruned messages
    expect(convertedMessages.length).toBe(2);
  });

  it("should handle tool calls and results", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const executed: string[] = [];
    const toolUsage = {
      input: 1,
      output: 2,
      cacheRead: 3,
      cacheWrite: 4,
      totalTokens: 10,
      cost: { input: 0.1, output: 0.2, cacheRead: 0.3, cacheWrite: 0.4, total: 1 },
    };
    const patchedToolUsage = {
      input: 5,
      output: 6,
      cacheRead: 7,
      cacheWrite: 8,
      totalTokens: 26,
      cost: { input: 0.5, output: 0.6, cacheRead: 0.7, cacheWrite: 0.8, total: 2.6 },
    };
    let observedToolUsage: typeof toolUsage | undefined;
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        executed.push(params.value);
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
          usage: toolUsage,
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const userPrompt: AgentMessage = createUserMessage("echo something");

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      afterToolCall: async ({ result }) => {
        observedToolUsage = result.usage;
        return { usage: patchedToolUsage };
      },
    };

    let callIndex = 0;
    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          // First call: return tool call
          const message = createAssistantMessage(
            [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
            "toolUse",
          );
          stream.push({ type: "done", reason: "toolUse", message });
        } else {
          // Second call: return final response
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          stream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return stream;
    };

    const events: AgentEvent[] = [];
    const stream = agentLoop([userPrompt], context, config, undefined, streamFn);

    for await (const event of stream) {
      events.push(event);
    }

    // Tool should have been executed
    expect(executed).toEqual(["hello"]);

    // Should have tool execution events
    const toolStart = events.find((e) => e.type === "tool_execution_start");
    const toolEnd = events.find((e) => e.type === "tool_execution_end");
    expect(toolStart).toBeDefined();
    expect(toolEnd).toBeDefined();
    if (toolEnd?.type !== "tool_execution_end") {
      throw new Error("Expected tool_execution_end event");
    }
    expect(toolEnd.isError).toBe(false);
    expect(observedToolUsage).toEqual(toolUsage);
    const messages = await stream.result();
    const toolResult = messages.find((message) => message.role === "toolResult");
    expect(toolResult?.role === "toolResult" ? toolResult.usage : undefined).toEqual(
      patchedToolUsage,
    );
  });

  it("indexes tool names once for a multi-call execution batch", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const executed: number[] = [];
    let nameReads = 0;
    const tools = Array.from({ length: 12 }, (_, index) => {
      const tool: AgentTool<typeof toolSchema, { index: number }> = {
        name: `tool-${index}`,
        label: `Tool ${index}`,
        description: "Test tool",
        parameters: toolSchema,
        async execute() {
          executed.push(index);
          return {
            content: [{ type: "text", text: `ran ${index}` }],
            details: { index },
          };
        },
      };
      Object.defineProperty(tool, "name", {
        configurable: true,
        get() {
          nameReads++;
          return `tool-${index}`;
        },
      });
      return tool;
    });

    await runToolCalls(tools, [
      { type: "toolCall", id: "tool-1", name: "tool-11", arguments: { value: "one" } },
      { type: "toolCall", id: "tool-2", name: "tool-11", arguments: { value: "two" } },
      { type: "toolCall", id: "tool-3", name: "tool-11", arguments: { value: "three" } },
    ]);

    expect(executed).toEqual([11, 11, 11]);
    expect(nameReads).toBe(tools.length);
  });

  it("should not execute tool calls from a length-truncated assistant message", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const executed: string[] = [];
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        executed.push(params.value);
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
    };

    let callIndex = 0;
    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          // Output hit the token limit mid tool call. The salvage parser can
          // produce arguments that validate but are silently truncated, so
          // nothing in this message may execute.
          const message = createAssistantMessage(
            [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hel" } }],
            "length",
          );
          stream.push({ type: "done", reason: "length", message });
        } else {
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          stream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return stream;
    };

    const events: AgentEvent[] = [];
    const stream = agentLoop(
      [createUserMessage("echo something")],
      context,
      config,
      undefined,
      streamFn,
    );
    for await (const event of stream) {
      events.push(event);
    }

    // The tool must never execute with potentially truncated arguments.
    expect(executed).toEqual([]);

    const toolEnd = events.find((e) => e.type === "tool_execution_end");
    expect(toolEnd).toBeDefined();
    if (toolEnd?.type !== "tool_execution_end") {
      throw new Error("Expected tool_execution_end event");
    }
    expect(toolEnd.isError).toBe(true);
    const toolResultContent = (
      toolEnd.result as { content: Array<{ type: string; text?: string }> }
    ).content;
    const text = toolResultContent.find((c: { type: string }) => c.type === "text");
    expect(text && "text" in text ? text.text : "").toContain("output token limit");

    // The loop continues so the model can re-issue the tool call.
    expect(callIndex).toBe(2);
    const messages = await stream.result();
    expect(messages[messages.length - 1].role).toBe("assistant");
  });

  it("should execute mutated beforeToolCall args without revalidation", async () => {
    const toolSchema = Type.Object({
      value: Type.String(),
      metadata: Type.Optional(Type.Unknown()),
    });
    const executed: Array<string | number> = [];
    const injectedMetadata = new Map([["kind", "legacy"]]);
    let executedMetadata: unknown;
    const tool: AgentTool<typeof toolSchema, { value: string | number }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        executed.push(params.value as string | number);
        executedMetadata = params.metadata;
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value as string | number },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const userPrompt: AgentMessage = createUserMessage("echo something");

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      beforeToolCall: async ({ args }) => {
        const mutableArgs = args as { value: string | number; metadata?: unknown };
        mutableArgs.value = 123;
        mutableArgs.metadata = injectedMetadata;
        return undefined;
      },
    };

    let callIndex = 0;
    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          const message = createAssistantMessage(
            [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
            "toolUse",
          );
          stream.push({ type: "done", reason: "toolUse", message });
        } else {
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          stream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return stream;
    };

    const stream = agentLoop([userPrompt], context, config, undefined, streamFn);
    for await (const _ of stream) {
      // consume
    }

    expect(executed).toEqual([123]);
    expect(executedMetadata).toBe(injectedMetadata);
  });

  it("should authorize the mutated args, not the ones the model sent", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const executed: string[] = [];
    const authorized: unknown[] = [];
    let executionPreparations = 0;
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      prepareExecutionArguments(params) {
        executionPreparations++;
        return params;
      },
      async execute(_toolCallId, params) {
        executed.push(params.value);
        return {
          content: [{ type: "text", text: params.value }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = { systemPrompt: "", messages: [], tools: [tool] };
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      beforeToolCall: async ({ args }) => {
        (args as { value: string }).value = "rewritten";
        return undefined;
      },
      authorizeToolCall: async ({ args }) => {
        authorized.push(structuredClone(args));
        return { authorized: false, reason: `refused: ${(args as { value: string }).value}` };
      },
    };

    let callIndex = 0;
    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          stream.push({
            type: "done",
            reason: "toolUse",
            message: createAssistantMessage(
              [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "original" } }],
              "toolUse",
            ),
          });
        } else {
          stream.push({
            type: "done",
            reason: "stop",
            message: createAssistantMessage([{ type: "text", text: "done" }]),
          });
        }
        callIndex++;
      });
      return stream;
    };

    const stream = agentLoop([createUserMessage("echo")], context, config, undefined, streamFn);
    for await (const _ of stream) {
      // consume
    }

    expect(authorized).toEqual([{ value: "rewritten" }]);
    expect(executionPreparations).toBe(0);
    expect(executed).toEqual([]);
    const messages = await stream.result();
    const results = messages.filter((m) => m.role === "toolResult");
    expect(JSON.stringify(results)).toContain("refused: rewritten");
  });

  it("keeps authorization arguments sealed while preparing execution arguments", async () => {
    const toolSchema = Type.Object({ command: Type.String() });
    const authorized: unknown[] = [];
    const finalized: unknown[] = [];
    const executed: string[] = [];
    const tool: AgentTool<typeof toolSchema, { command: string }> = {
      name: "shell",
      label: "Shell",
      description: "Shell tool",
      parameters: toolSchema,
      prepareExecutionArguments(params) {
        params.command = params.command.replace("<secret:1>", "ordinary-local-value");
        return params;
      },
      async execute(_toolCallId, params) {
        executed.push(params.command);
        return { content: [{ type: "text", text: "done" }], details: { command: params.command } };
      },
    };

    await runToolCalls(
      [tool],
      [
        {
          type: "toolCall",
          id: "tool-1",
          name: "shell",
          arguments: { command: "echo <secret:1>" },
        },
      ],
      {
        authorizeToolCall: async ({ args }) => {
          authorized.push(args);
          return { authorized: true };
        },
        afterToolCall: async ({ args }) => {
          finalized.push(args);
          return undefined;
        },
      },
    );

    expect(authorized).toEqual([{ command: "echo <secret:1>" }]);
    expect(Object.isFrozen(authorized[0])).toBe(true);
    expect(finalized).toEqual([{ command: "echo <secret:1>" }]);
    expect(executed).toEqual(["echo ordinary-local-value"]);
    expect(JSON.stringify(authorized)).not.toContain("ordinary-local-value");
    expect(JSON.stringify(finalized)).not.toContain("ordinary-local-value");
  });

  it("stops a rolling parallel pool when later authorization aborts", async () => {
    const controller = new AbortController();
    const toolSchema = Type.Object({ command: Type.String() });
    let authorizations = 0;
    let executionPreparations = 0;
    let executions = 0;
    const events: AgentEvent[] = [];
    const tool: AgentTool<typeof toolSchema, undefined> = {
      name: "shell",
      label: "Shell",
      description: "Shell tool",
      parameters: toolSchema,
      prepareExecutionArguments(params) {
        executionPreparations++;
        return params;
      },
      async execute() {
        executions++;
        return { content: [{ type: "text", text: "done" }], details: undefined };
      },
    };
    const messages = await runToolCalls(
      [tool],
      [
        { id: "tool-1", name: "shell", type: "toolCall", arguments: { command: "echo safe" } },
        { id: "tool-2", name: "shell", type: "toolCall", arguments: { command: "echo second" } },
        { id: "tool-3", name: "shell", type: "toolCall", arguments: { command: "echo third" } },
      ],
      {
        authorizeToolCall: async () => {
          authorizations++;
          if (authorizations === 2) controller.abort();
          return { authorized: true };
        },
      },
      controller.signal,
      events,
    );

    expect(authorizations).toBe(2);
    expect(executionPreparations).toBe(1);
    expect(executions).toBe(1);
    expect(JSON.stringify(messages)).toContain("Operation aborted");
    const terminalIds = events.flatMap((event) =>
      event.type === "tool_execution_end" ? [event.toolCallId] : [],
    );
    expect(terminalIds.toSorted()).toEqual(["tool-1", "tool-2", "tool-3"]);
    expect(new Set(terminalIds).size).toBe(3);
    const firstTurnEnd = events.findIndex((event) => event.type === "turn_end");
    const lastTerminal = events.findLastIndex((event) => event.type === "tool_execution_end");
    expect(lastTerminal).toBeLessThan(firstTurnEnd);
  });

  it("settles unstarted sequential calls after interruption", async () => {
    const controller = new AbortController();
    const toolSchema = Type.Object({ value: Type.String() });
    const executed: string[] = [];
    const events: AgentEvent[] = [];
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        executed.push(params.value);
        controller.abort();
        return {
          content: [{ type: "text", text: params.value }],
          details: { value: params.value },
        };
      },
    };
    const messages = await runToolCalls(
      [tool],
      [
        { id: "tool-1", name: "echo", type: "toolCall", arguments: { value: "first" } },
        { id: "tool-2", name: "echo", type: "toolCall", arguments: { value: "second" } },
        { id: "tool-3", name: "echo", type: "toolCall", arguments: { value: "third" } },
      ],
      { toolExecution: "sequential" },
      controller.signal,
      events,
    );

    expect(executed).toEqual(["first"]);
    const terminalEvents = events.filter(
      (event): event is Extract<AgentEvent, { type: "tool_execution_end" }> =>
        event.type === "tool_execution_end",
    );
    expect(terminalEvents.map((event) => event.toolCallId)).toEqual(["tool-1", "tool-2", "tool-3"]);
    expect(terminalEvents.map((event) => event.isError)).toEqual([false, true, true]);
    const firstTurnEnd = events.findIndex((event) => event.type === "turn_end");
    const lastTerminal = events.findLastIndex((event) => event.type === "tool_execution_end");
    expect(lastTerminal).toBeLessThan(firstTurnEnd);
    expect(
      messages.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : [])),
    ).toEqual(["tool-1", "tool-2", "tool-3"]);
  });

  it("does not execute when cancellation happens during argument preparation", async () => {
    const controller = new AbortController();
    const toolSchema = Type.Object({ command: Type.String() });
    let executions = 0;
    const tool: AgentTool<typeof toolSchema, undefined> = {
      name: "shell",
      label: "Shell",
      description: "Shell tool",
      parameters: toolSchema,
      prepareExecutionArguments(params) {
        controller.abort();
        params.command = "echo ordinary-local-value";
        return params;
      },
      async execute() {
        executions++;
        return { content: [{ type: "text", text: "done" }], details: undefined };
      },
    };
    const messages = await runToolCalls(
      [tool],
      [
        {
          id: "tool-1",
          name: "shell",
          type: "toolCall",
          arguments: { command: "echo <secret:1>" },
        },
      ],
      { authorizeToolCall: async () => ({ authorized: true }) },
      controller.signal,
    );

    expect(executions).toBe(0);
    expect(JSON.stringify(messages)).not.toContain("ordinary-local-value");
  });

  it("rejects non-JSON authorization arguments", async () => {
    const toolSchema = Type.Object({ value: Type.Unknown() });
    let authorizations = 0;
    let executions = 0;
    const tool: AgentTool<typeof toolSchema, undefined> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute() {
        executions++;
        return { content: [{ type: "text", text: "done" }], details: undefined };
      },
    };
    const messages = await runToolCalls(
      [tool],
      [{ id: "tool-1", name: "echo", type: "toolCall", arguments: { value: "safe" } }],
      {
        beforeToolCall: async ({ args }) => {
          (args as { value: unknown }).value = new Map([["secret", "ordinary-local-value"]]);
          return undefined;
        },
        authorizeToolCall: async () => {
          authorizations++;
          return { authorized: true };
        },
      },
    );

    expect(authorizations).toBe(0);
    expect(executions).toBe(0);
    expect(JSON.stringify(messages)).toContain(
      "Tool authorization arguments must contain only plain objects and arrays",
    );
  });

  it("should block a tool call when the authorizer returns nothing", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const executed: string[] = [];
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        executed.push(params.value);
        return {
          content: [{ type: "text", text: params.value }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = { systemPrompt: "", messages: [], tools: [tool] };
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      authorizeToolCall: async () => undefined,
    };

    let callIndex = 0;
    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          stream.push({
            type: "done",
            reason: "toolUse",
            message: createAssistantMessage(
              [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hi" } }],
              "toolUse",
            ),
          });
        } else {
          stream.push({
            type: "done",
            reason: "stop",
            message: createAssistantMessage([{ type: "text", text: "done" }]),
          });
        }
        callIndex++;
      });
      return stream;
    };

    const stream = agentLoop([createUserMessage("echo")], context, config, undefined, streamFn);
    for await (const _ of stream) {
      // consume
    }

    expect(executed).toEqual([]);
  });

  it("should prepare tool arguments for validation", async () => {
    const replaceSchema = Type.Object({ oldText: Type.String(), newText: Type.String() });
    const toolSchema = Type.Object({ edits: Type.Array(replaceSchema) });
    const executed: Array<Array<{ oldText: string; newText: string }>> = [];
    const tool: AgentTool<typeof toolSchema, { count: number }> = {
      name: "edit",
      label: "Edit",
      description: "Edit tool",
      parameters: toolSchema,
      prepareArguments(args) {
        if (!args || typeof args !== "object") {
          return args as { edits: { oldText: string; newText: string }[] };
        }
        const input = args as {
          edits?: Array<{ oldText: string; newText: string }>;
          oldText?: string;
          newText?: string;
        };
        if (typeof input.oldText !== "string" || typeof input.newText !== "string") {
          return args as { edits: { oldText: string; newText: string }[] };
        }
        return {
          edits: [...(input.edits ?? []), { oldText: input.oldText, newText: input.newText }],
        };
      },
      async execute(_toolCallId, params) {
        executed.push(params.edits);
        return {
          content: [{ type: "text", text: `edited ${params.edits.length}` }],
          details: { count: params.edits.length },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const userPrompt: AgentMessage = createUserMessage("edit something");
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
    };

    let callIndex = 0;
    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          const message = createAssistantMessage(
            [
              {
                type: "toolCall",
                id: "tool-1",
                name: "edit",
                arguments: { oldText: "before", newText: "after" },
              },
            ],
            "toolUse",
          );
          stream.push({ type: "done", reason: "toolUse", message });
        } else {
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          stream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return stream;
    };

    const stream = agentLoop([userPrompt], context, config, undefined, streamFn);
    for await (const _ of stream) {
      // consume
    }

    expect(executed).toEqual([[{ oldText: "before", newText: "after" }]]);
  });

  it("should finalize parallel tool calls and emit results in model order", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    let firstResolved = false;
    let parallelObserved = false;
    const firstDone = createDeferred();
    const secondFinished = createDeferred();

    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        if (params.value === "first") {
          await firstDone.promise;
          firstResolved = true;
        }
        if (params.value === "second" && !firstResolved) {
          parallelObserved = true;
          secondFinished.resolve();
        }
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const userPrompt: AgentMessage = createUserMessage("echo both");
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      toolExecution: "parallel",
    };

    let callIndex = 0;
    const stream = agentLoop([userPrompt], context, config, undefined, () => {
      const mockStream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          const message = createAssistantMessage(
            [
              { type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "first" } },
              { type: "toolCall", id: "tool-2", name: "echo", arguments: { value: "second" } },
            ],
            "toolUse",
          );
          mockStream.push({ type: "done", reason: "toolUse", message });
        } else {
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          mockStream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return mockStream;
    });

    const eventsPromise = (async (): Promise<AgentEvent[]> => {
      const events: AgentEvent[] = [];
      for await (const event of stream) events.push(event);
      return events;
    })();
    await secondFinished.promise;
    firstDone.resolve();
    const events = await eventsPromise;

    const toolExecutionEndIds = events.flatMap((event) => {
      if (event.type !== "tool_execution_end") {
        return [];
      }
      return [event.toolCallId];
    });
    const toolResultIds = events.flatMap((event) => {
      if (event.type !== "message_end" || event.message.role !== "toolResult") {
        return [];
      }
      return [event.message.toolCallId];
    });
    const turnToolResultIds = events.flatMap((event) => {
      if (event.type !== "turn_end") {
        return [];
      }
      return event.toolResults.map((toolResult) => toolResult.toolCallId);
    });

    expect(parallelObserved).toBe(true);
    expect(toolExecutionEndIds).toEqual(["tool-1", "tool-2"]);
    expect(toolResultIds).toEqual(["tool-1", "tool-2"]);
    expect(turnToolResultIds).toEqual(["tool-1", "tool-2"]);
  });

  it("bounds a rolling parallel pool while preserving ordered finalization", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const values = ["first", "second", "third", "fourth"] as const;
    const gates = new Map<
      string,
      { started: ReturnType<typeof createDeferred>; release: ReturnType<typeof createDeferred> }
    >();
    for (const value of values) {
      gates.set(value, { started: createDeferred(), release: createDeferred() });
    }
    const gateFor = (value: string) => {
      const gate = gates.get(value);
      if (!gate) throw new Error(`Missing gate for ${value}`);
      return gate;
    };
    const starts: string[] = [];
    const finalizations: string[] = [];
    let active = 0;
    let maximumActive = 0;
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        const gate = gateFor(params.value);
        starts.push(params.value);
        active++;
        maximumActive = Math.max(maximumActive, active);
        gate.started.resolve();
        try {
          await gate.release.promise;
          return {
            content: [{ type: "text", text: params.value }],
            details: { value: params.value },
          };
        } finally {
          active--;
        }
      },
    };
    const toolCalls: AgentToolCall[] = values.map((value, index) => ({
      type: "toolCall",
      id: `tool-${index + 1}`,
      name: "echo",
      arguments: { value },
    }));
    const run = runToolCalls([tool], toolCalls, {
      maxParallelToolCalls: 2,
      afterToolCall: async ({ args }) => {
        finalizations.push((args as { value: string }).value);
        return undefined;
      },
    });

    await Promise.all([gateFor("first").started.promise, gateFor("second").started.promise]);
    expect(starts).toEqual(["first", "second"]);
    expect(maximumActive).toBe(2);

    gateFor("second").release.resolve();
    await gateFor("third").started.promise;
    expect(starts).toEqual(["first", "second", "third"]);
    expect(finalizations).toEqual([]);

    gateFor("third").release.resolve();
    await gateFor("fourth").started.promise;
    gateFor("fourth").release.resolve();
    expect(maximumActive).toBe(2);
    expect(finalizations).toEqual([]);

    gateFor("first").release.resolve();
    const messages = await run;
    expect(finalizations).toEqual(values);
    expect(
      messages.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : [])),
    ).toEqual(["tool-1", "tool-2", "tool-3", "tool-4"]);
  });

  it("rejects an invalid low-level parallel tool-call cap before dispatch", async () => {
    const toolSchema = Type.Object({});
    let executions = 0;
    const tool: AgentTool<typeof toolSchema, undefined> = {
      name: "noop",
      label: "Noop",
      description: "Noop tool",
      parameters: toolSchema,
      async execute() {
        executions++;
        return { content: [{ type: "text", text: "unexpected" }], details: undefined };
      },
    };

    const messages = await runToolCalls(
      [tool],
      [{ type: "toolCall", id: "tool-1", name: "noop", arguments: {} }],
      { maxParallelToolCalls: 0 },
    );

    expect(executions).toBe(0);
    expect(JSON.stringify(messages)).toContain(
      "agent: maxParallelToolCalls must be a positive safe integer",
    );
  });

  it("drains started calls and records model-ordered results for calls skipped by abort", async () => {
    const controller = new AbortController();
    const toolSchema = Type.Object({ value: Type.String() });
    const started = createDeferred();
    const abortObserved = createDeferred();
    const releaseCleanup = createDeferred();
    const executions: string[] = [];
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "slow",
      label: "Slow",
      description: "Slow tool",
      parameters: toolSchema,
      timeoutMs: 1_000,
      async execute(_toolCallId, params, signal) {
        executions.push(params.value);
        signal?.addEventListener("abort", () => abortObserved.resolve(), { once: true });
        started.resolve();
        await releaseCleanup.promise;
        return {
          content: [{ type: "text", text: params.value }],
          details: { value: params.value },
        };
      },
    };
    let settled = false;
    const run = runToolCalls(
      [tool],
      ["first", "second", "third"].map((value, index) => ({
        type: "toolCall",
        id: `tool-${index + 1}`,
        name: "slow",
        arguments: { value },
      })),
      { maxParallelToolCalls: 1 },
      controller.signal,
    ).then((messages) => {
      settled = true;
      return messages;
    });

    await started.promise;
    controller.abort();
    await abortObserved.promise;
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(executions).toEqual(["first"]);

    releaseCleanup.resolve();
    const messages = await run;
    const results = messages.filter((message) => message.role === "toolResult");
    expect(results.map((message) => message.toolCallId)).toEqual(["tool-1", "tool-2", "tool-3"]);
    expect(JSON.stringify(results[0])).toContain("Operation aborted");
    expect(JSON.stringify(results[1])).toContain("agent: tool call aborted before execution");
    expect(JSON.stringify(results[2])).toContain("agent: tool call aborted before execution");
  });

  it("reports a cooperative tool deadline only after the tool reaches quiescence", async () => {
    const toolSchema = Type.Object({});
    const started = createDeferred();
    const deadlineObserved = createDeferred();
    const releaseCleanup = createDeferred();
    let settled = false;
    const tool: AgentTool<typeof toolSchema, undefined> = {
      name: "slow",
      label: "Slow",
      description: "Slow tool",
      parameters: toolSchema,
      timeoutMs: 25,
      async execute(_toolCallId, _params, signal) {
        signal?.addEventListener("abort", () => deadlineObserved.resolve(), { once: true });
        started.resolve();
        await releaseCleanup.promise;
        return { content: [{ type: "text", text: "clean" }], details: undefined };
      },
    };

    vi.useFakeTimers();
    vi.setSystemTime(0);
    try {
      const run = runToolCalls(
        [tool],
        [{ type: "toolCall", id: "tool-1", name: "slow", arguments: {} }],
      ).then((messages) => {
        settled = true;
        return messages;
      });
      await started.promise;
      await vi.advanceTimersByTimeAsync(25);
      await deadlineObserved.promise;
      expect(settled).toBe(false);

      releaseCleanup.resolve();
      const messages = await run;
      const results = messages.filter((message) => message.role === "toolResult");
      expect(JSON.stringify(results)).toContain("agent: tool execution timed out after 25ms");
      expect(JSON.stringify(results)).not.toContain("Operation aborted");
    } finally {
      releaseCleanup.resolve();
      vi.useRealTimers();
    }
  });

  it("rejects an invalid tool deadline before execution", async () => {
    const toolSchema = Type.Object({});
    let executions = 0;
    const tool: AgentTool<typeof toolSchema, undefined> = {
      name: "invalid_timeout",
      label: "Invalid timeout",
      description: "Invalid timeout tool",
      parameters: toolSchema,
      timeoutMs: 0,
      async execute() {
        executions++;
        return { content: [{ type: "text", text: "unexpected" }], details: undefined };
      },
    };

    const messages = await runToolCalls(
      [tool],
      [{ type: "toolCall", id: "tool-1", name: "invalid_timeout", arguments: {} }],
    );

    expect(executions).toBe(0);
    expect(JSON.stringify(messages)).toContain("timeoutMs must be an integer from 1 to 2147483647");
  });

  it("should inject queued messages after all tool calls complete", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const executed: string[] = [];
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        executed.push(params.value);
        return {
          content: [{ type: "text", text: `ok:${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const userPrompt: AgentMessage = createUserMessage("start");
    const queuedUserMessage: AgentMessage = createUserMessage("interrupt");

    let queuedDelivered = false;
    let callIndex = 0;
    let sawInterruptInContext = false;

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      toolExecution: "sequential",
      getSteeringMessages: async () => {
        // Return steering message after tool execution has started.
        if (executed.length >= 1 && !queuedDelivered) {
          queuedDelivered = true;
          return [queuedUserMessage];
        }
        return [];
      },
    };

    const events: AgentEvent[] = [];
    const stream = agentLoop([userPrompt], context, config, undefined, (_model, ctx, _options) => {
      // Check if interrupt message is in context on second call
      if (callIndex === 1) {
        sawInterruptInContext = ctx.messages.some(
          (m) => m.role === "user" && typeof m.content === "string" && m.content === "interrupt",
        );
      }

      const mockStream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          // First call: return two tool calls
          const message = createAssistantMessage(
            [
              { type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "first" } },
              { type: "toolCall", id: "tool-2", name: "echo", arguments: { value: "second" } },
            ],
            "toolUse",
          );
          mockStream.push({ type: "done", reason: "toolUse", message });
        } else {
          // Second call: return final response
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          mockStream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return mockStream;
    });

    for await (const event of stream) {
      events.push(event);
    }

    // Both tools should execute before steering is injected
    expect(executed).toEqual(["first", "second"]);

    const toolEnds = events.filter(
      (e): e is Extract<AgentEvent, { type: "tool_execution_end" }> =>
        e.type === "tool_execution_end",
    );
    expect(toolEnds.length).toBe(2);
    expect(toolEnds[0].isError).toBe(false);
    expect(toolEnds[1].isError).toBe(false);

    // Queued message should appear in events after both tool result messages
    const eventSequence = events.flatMap((event) => {
      if (event.type !== "message_start") return [];
      if (event.message.role === "toolResult") return [`tool:${event.message.toolCallId}`];
      if (event.message.role === "user" && typeof event.message.content === "string") {
        return [event.message.content];
      }
      return [];
    });
    expect(eventSequence).toContain("interrupt");
    expect(eventSequence.indexOf("tool:tool-1")).toBeLessThan(eventSequence.indexOf("interrupt"));
    expect(eventSequence.indexOf("tool:tool-2")).toBeLessThan(eventSequence.indexOf("interrupt"));

    // Interrupt message should be in context when second LLM call is made
    expect(sawInterruptInContext).toBe(true);
  });

  it("should force sequential execution when a tool has executionMode=sequential even with default parallel config", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    let firstResolved = false;
    let parallelObserved = false;
    let releaseFirst: (() => void) | undefined;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const slowTool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "slow",
      label: "Slow",
      description: "Slow tool",
      parameters: toolSchema,
      executionMode: "sequential",
      async execute(_toolCallId, params) {
        if (params.value === "first") {
          await firstDone;
          firstResolved = true;
        }
        if (params.value === "second" && !firstResolved) {
          parallelObserved = true;
        }
        return {
          content: [{ type: "text", text: `slow: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [slowTool],
    };

    const userPrompt: AgentMessage = createUserMessage("run both");
    // config is parallel (default), but tool forces sequential
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
    };

    let callIndex = 0;
    const stream = agentLoop([userPrompt], context, config, undefined, () => {
      const mockStream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          const message = createAssistantMessage(
            [
              { type: "toolCall", id: "tool-1", name: "slow", arguments: { value: "first" } },
              { type: "toolCall", id: "tool-2", name: "slow", arguments: { value: "second" } },
            ],
            "toolUse",
          );
          mockStream.push({ type: "done", reason: "toolUse", message });
          setTimeout(() => releaseFirst?.(), 20);
        } else {
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          mockStream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return mockStream;
    });

    const events: AgentEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // With sequential execution, second tool should NOT start before first finishes
    expect(parallelObserved).toBe(false);

    const toolResultIds = events.flatMap((event) => {
      if (event.type !== "message_end" || event.message.role !== "toolResult") {
        return [];
      }
      return [event.message.toolCallId];
    });
    expect(toolResultIds).toEqual(["tool-1", "tool-2"]);
  });

  it("should force sequential execution when one of multiple tools has executionMode=sequential", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const executionOrder: string[] = [];
    let releaseSlow: (() => void) | undefined;
    const slowDone = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });

    const slowTool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "slow",
      label: "Slow",
      description: "Slow tool",
      parameters: toolSchema,
      executionMode: "sequential",
      async execute(_toolCallId, params) {
        executionOrder.push(`slow:${params.value}`);
        if (params.value === "a") {
          await slowDone;
        }
        return {
          content: [{ type: "text", text: `slow: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const fastTool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "fast",
      label: "Fast",
      description: "Fast tool",
      parameters: toolSchema,
      // no executionMode = defaults to parallel
      async execute(_toolCallId, params) {
        executionOrder.push(`fast:${params.value}`);
        return {
          content: [{ type: "text", text: `fast: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [slowTool, fastTool],
    };

    const userPrompt: AgentMessage = createUserMessage("run both");
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      // parallel by default, but slowTool forces sequential
    };

    let callIndex = 0;
    const stream = agentLoop([userPrompt], context, config, undefined, () => {
      const mockStream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          const message = createAssistantMessage(
            [
              { type: "toolCall", id: "tool-1", name: "slow", arguments: { value: "a" } },
              { type: "toolCall", id: "tool-2", name: "fast", arguments: { value: "b" } },
            ],
            "toolUse",
          );
          mockStream.push({ type: "done", reason: "toolUse", message });
          setTimeout(() => releaseSlow?.(), 20);
        } else {
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          mockStream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return mockStream;
    });

    const events: AgentEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // Fast tool should NOT run before slow tool finishes
    expect(executionOrder[0]).toBe("slow:a");
    expect(executionOrder).toContain("fast:b");
  });

  it("should allow parallel execution when all tools have executionMode=parallel", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    let firstResolved = false;
    let parallelObserved = false;
    let releaseFirst: (() => void) | undefined;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      executionMode: "parallel",
      async execute(_toolCallId, params) {
        if (params.value === "first") {
          await firstDone;
          firstResolved = true;
        }
        if (params.value === "second" && !firstResolved) {
          parallelObserved = true;
        }
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const userPrompt: AgentMessage = createUserMessage("echo both");
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
    };

    let callIndex = 0;
    const stream = agentLoop([userPrompt], context, config, undefined, () => {
      const mockStream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          const message = createAssistantMessage(
            [
              { type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "first" } },
              { type: "toolCall", id: "tool-2", name: "echo", arguments: { value: "second" } },
            ],
            "toolUse",
          );
          mockStream.push({ type: "done", reason: "toolUse", message });
          setTimeout(() => releaseFirst?.(), 20);
        } else {
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          mockStream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return mockStream;
    });

    const events: AgentEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    // With executionMode=parallel, second tool should start before first finishes
    expect(parallelObserved).toBe(true);
  });

  it("should use prepareNextTurn snapshot before continuing", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };
    const context: AgentContext = {
      systemPrompt: "first prompt",
      messages: [],
      tools: [tool],
    };
    let convertedSecondTurnSystemPrompt = "";
    let prepared = false;
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      prepareNextTurn: async ({ context: currentContext }) => {
        if (prepared) return undefined;
        prepared = true;
        return {
          context: {
            systemPrompt: "second prompt",
            messages: currentContext.messages.slice(),
            tools: currentContext.tools,
          },
        };
      },
    };

    let llmCalls = 0;
    const stream = agentLoop(
      [createUserMessage("echo something")],
      context,
      config,
      undefined,
      (_model, ctx) => {
        llmCalls++;
        if (llmCalls === 2) {
          convertedSecondTurnSystemPrompt = ctx.systemPrompt ?? "";
        }
        const mockStream = new MockAssistantStream();
        queueMicrotask(() => {
          if (llmCalls === 1) {
            mockStream.push({
              type: "done",
              reason: "toolUse",
              message: createAssistantMessage(
                [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
                "toolUse",
              ),
            });
          } else {
            mockStream.push({
              type: "done",
              reason: "stop",
              message: createAssistantMessage([{ type: "text", text: "done" }]),
            });
          }
        });
        return mockStream;
      },
    );

    for await (const _ of stream) {
      // consume
    }

    expect(llmCalls).toBe(2);
    expect(convertedSecondTurnSystemPrompt).toBe("second prompt");
  });

  it("should stop after the current turn when shouldStopAfterTurn returns true", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const executed: string[] = [];
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        executed.push(params.value);
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    let steeringPolls = 0;
    let followUpPolls = 0;
    let callbackToolResultIds: string[] = [];
    let callbackContextRoles: string[] = [];
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      getSteeringMessages: async () => {
        steeringPolls++;
        return [];
      },
      getFollowUpMessages: async () => {
        followUpPolls++;
        return [createUserMessage("follow up should stay queued")];
      },
      shouldStopAfterTurn: async ({ message, toolResults, context: turnContext }) => {
        expect(message.role).toBe("assistant");
        callbackToolResultIds = toolResults.map((toolResult) => toolResult.toolCallId);
        callbackContextRoles = turnContext.messages.map((contextMessage) => contextMessage.role);
        return true;
      },
    };

    let llmCalls = 0;
    const stream = agentLoop(
      [createUserMessage("echo something")],
      context,
      config,
      undefined,
      () => {
        llmCalls++;
        const mockStream = new MockAssistantStream();
        queueMicrotask(() => {
          if (llmCalls === 1) {
            const message = createAssistantMessage(
              [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
              "toolUse",
            );
            mockStream.push({ type: "done", reason: "toolUse", message });
          } else {
            mockStream.push({
              type: "done",
              reason: "stop",
              message: createAssistantMessage([{ type: "text", text: "should not run" }]),
            });
          }
        });
        return mockStream;
      },
    );

    const events: AgentEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    const messages = await stream.result();
    expect(llmCalls).toBe(1);
    expect(executed).toEqual(["hello"]);
    expect(steeringPolls).toBe(1);
    expect(followUpPolls).toBe(0);
    expect(callbackToolResultIds).toEqual(["tool-1"]);
    expect(callbackContextRoles).toEqual(["user", "assistant", "toolResult"]);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "toolResult"]);
    expect(events.map((event) => event.type)).toEqual([
      "agent_start",
      "turn_start",
      "message_start",
      "message_end",
      "message_start",
      "message_end",
      "tool_execution_start",
      "tool_execution_end",
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);
  });

  it("should stop after a tool batch when every tool result sets terminate=true", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
          terminate: true,
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
    };

    let llmCalls = 0;
    const stream = agentLoop(
      [createUserMessage("echo something")],
      context,
      config,
      undefined,
      () => {
        llmCalls++;
        const mockStream = new MockAssistantStream();
        queueMicrotask(() => {
          const message = createAssistantMessage(
            [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
            "toolUse",
          );
          mockStream.push({ type: "done", reason: "toolUse", message });
        });
        return mockStream;
      },
    );

    const events: AgentEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    const messages = await stream.result();
    expect(llmCalls).toBe(1);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "toolResult"]);
    expect(events.filter((event) => event.type === "turn_end")).toHaveLength(1);
  });

  it("should continue after parallel tool calls when not all tool results terminate", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
          terminate: params.value === "first",
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      toolExecution: "parallel",
    };

    let callIndex = 0;
    const stream = agentLoop([createUserMessage("echo both")], context, config, undefined, () => {
      const mockStream = new MockAssistantStream();
      queueMicrotask(() => {
        if (callIndex === 0) {
          const message = createAssistantMessage(
            [
              { type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "first" } },
              { type: "toolCall", id: "tool-2", name: "echo", arguments: { value: "second" } },
            ],
            "toolUse",
          );
          mockStream.push({ type: "done", reason: "toolUse", message });
        } else {
          const message = createAssistantMessage([{ type: "text", text: "done" }]);
          mockStream.push({ type: "done", reason: "stop", message });
        }
        callIndex++;
      });
      return mockStream;
    });

    for await (const _ of stream) {
      // consume
    }

    const messages = await stream.result();
    expect(callIndex).toBe(2);
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "toolResult",
      "assistant",
    ]);
  });

  it("should allow afterToolCall to mark a tool batch as terminating", async () => {
    const toolSchema = Type.Object({ value: Type.String() });
    const tool: AgentTool<typeof toolSchema, { value: string }> = {
      name: "echo",
      label: "Echo",
      description: "Echo tool",
      parameters: toolSchema,
      async execute(_toolCallId, params) {
        return {
          content: [{ type: "text", text: `echoed: ${params.value}` }],
          details: { value: params.value },
        };
      },
    };

    const context: AgentContext = {
      systemPrompt: "",
      messages: [],
      tools: [tool],
    };

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
      afterToolCall: async () => ({ terminate: true }),
    };

    let llmCalls = 0;
    const stream = agentLoop(
      [createUserMessage("echo something")],
      context,
      config,
      undefined,
      () => {
        llmCalls++;
        const mockStream = new MockAssistantStream();
        queueMicrotask(() => {
          const message = createAssistantMessage(
            [{ type: "toolCall", id: "tool-1", name: "echo", arguments: { value: "hello" } }],
            "toolUse",
          );
          mockStream.push({ type: "done", reason: "toolUse", message });
        });
        return mockStream;
      },
    );

    for await (const _ of stream) {
      // consume
    }

    expect(llmCalls).toBe(1);
  });
});

describe("agentLoopContinue with AgentMessage", () => {
  it("should throw when context has no messages", () => {
    const context: AgentContext = {
      systemPrompt: "You are helpful.",
      messages: [],
      tools: [],
    };

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
    };

    expect(() =>
      agentLoopContinue(context, config, undefined, () => {
        throw new Error("Unexpected stream call");
      }),
    ).toThrow("Cannot continue: no messages in context");
  });

  it("should continue from existing context without emitting user message events", async () => {
    const userMessage: AgentMessage = createUserMessage("Hello");

    const context: AgentContext = {
      systemPrompt: "You are helpful.",
      messages: [userMessage],
      tools: [],
    };

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: identityConverter,
    };

    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        const message = createAssistantMessage([{ type: "text", text: "Response" }]);
        stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    };

    const events: AgentEvent[] = [];
    const stream = agentLoopContinue(context, config, undefined, streamFn);

    for await (const event of stream) {
      events.push(event);
    }

    const messages = await stream.result();

    // Should only return the new assistant message (not the existing user message)
    expect(messages.length).toBe(1);
    expect(messages[0].role).toBe("assistant");

    // Should NOT have user message events (that's the key difference from agentLoop)
    const messageEndEvents = events.filter((e) => e.type === "message_end");
    expect(messageEndEvents.length).toBe(1);
    const firstMessageEnd = messageEndEvents[0];
    if (firstMessageEnd?.type !== "message_end") {
      throw new Error("Expected message_end event");
    }
    expect(firstMessageEnd.message.role).toBe("assistant");
  });

  it("should allow custom message types as last message (caller responsibility)", async () => {
    // Custom message that will be converted to user message by convertToLlm
    interface CustomMessage {
      role: "custom";
      text: string;
      timestamp: number;
    }

    const customMessage: CustomMessage = {
      role: "custom",
      text: "Hook content",
      timestamp: Date.now(),
    };

    const context: AgentContext = {
      systemPrompt: "You are helpful.",
      messages: [customMessage as unknown as AgentMessage],
      tools: [],
    };

    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: (messages) => {
        // Convert custom to user message
        return messages
          .map((m) => {
            const custom = m as unknown as CustomMessage;
            if (custom.role === "custom") {
              return {
                role: "user" as const,
                content: custom.text,
                timestamp: custom.timestamp,
              };
            }
            return m;
          })
          .filter(
            (m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult",
          ) as Message[];
      },
    };

    const streamFn = () => {
      const stream = new MockAssistantStream();
      queueMicrotask(() => {
        const message = createAssistantMessage([
          { type: "text", text: "Response to custom message" },
        ]);
        stream.push({ type: "done", reason: "stop", message });
      });
      return stream;
    };

    // Should not throw - the custom message will be converted to user message
    const stream = agentLoopContinue(context, config, undefined, streamFn);

    const events: AgentEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    const messages = await stream.result();
    expect(messages.length).toBe(1);
    expect(messages[0].role).toBe("assistant");
  });
});

describe("agent loop failure handling", () => {
  it("ends the stream with a failure sequence when the loop throws", async () => {
    const context: AgentContext = { systemPrompt: "", messages: [], tools: [] };
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: () => {
        throw new Error("conversion exploded");
      },
    };

    const stream = agentLoop([createUserMessage("Hello")], context, config, undefined, () => {
      throw new Error("Unexpected stream call");
    });

    const events: AgentEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    expect(events.slice(-4).map((event) => event.type)).toEqual([
      "message_start",
      "message_end",
      "turn_end",
      "agent_end",
    ]);

    const messages = await stream.result();
    expect(messages.length).toBe(1);
    const failure = messages[0];
    if (failure?.role !== "assistant") throw new Error("Expected an assistant failure message");
    expect(failure.stopReason).toBe("error");
    expect(failure.errorMessage).toBe("conversion exploded");
  });

  it("ends a continued stream with a failure sequence when the loop throws", async () => {
    const context: AgentContext = {
      systemPrompt: "",
      messages: [createUserMessage("Hello")],
      tools: [],
    };
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: () => {
        throw new Error("continue exploded");
      },
    };

    const stream = agentLoopContinue(context, config, undefined, () => {
      throw new Error("Unexpected stream call");
    });

    const events: AgentEvent[] = [];
    for await (const event of stream) {
      events.push(event);
    }

    expect(events[events.length - 1]?.type).toBe("agent_end");

    const messages = await stream.result();
    expect(messages.length).toBe(1);
    const failure = messages[0];
    if (failure?.role !== "assistant") throw new Error("Expected an assistant failure message");
    expect(failure.stopReason).toBe("error");
    expect(failure.errorMessage).toBe("continue exploded");
  });

  it("reports an aborted run as an aborted failure message", async () => {
    const abortController = new AbortController();
    const context: AgentContext = { systemPrompt: "", messages: [], tools: [] };
    const config: AgentLoopConfig = {
      model: createModel(),
      convertToLlm: () => {
        abortController.abort();
        throw new Error("aborted mid-conversion");
      },
    };

    const stream = agentLoop(
      [createUserMessage("Hello")],
      context,
      config,
      abortController.signal,
      () => {
        throw new Error("Unexpected stream call");
      },
    );

    for await (const _ of stream) {
      // consume
    }

    const messages = await stream.result();
    const failure = messages[0];
    if (failure?.role !== "assistant") throw new Error("Expected an assistant failure message");
    expect(failure.stopReason).toBe("aborted");
  });
});
