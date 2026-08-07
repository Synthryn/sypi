/**
 * Tests for AgentSession concurrent prompt guard.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@synthryn/sypi-agent-core";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  EventStream,
  getModel,
  type ImageContent,
  type TextContent,
} from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentSession } from "../src/core/agent-session.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import type { BuildSystemPromptOptions } from "../src/core/system-prompt.ts";
import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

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

/** Placeholder deferred resolve, replaced synchronously by the Promise executor before any use. */
function noopResolve(): void {}

function deferredVoid(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = noopResolve;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function createAssistantMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "anthropic-messages",
    provider: "anthropic",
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

describe("AgentSession concurrent prompt guard", () => {
  let session: AgentSession;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-concurrent-test-"));
  });

  afterEach(async () => {
    delete (globalThis as typeof globalThis & { testExtensionApi?: unknown }).testExtensionApi;
    delete (globalThis as typeof globalThis & { testCommandRuns?: unknown }).testCommandRuns;
    if (session) {
      session.dispose();
    }
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true });
    }
  });

  async function createSession() {
    const model = getModel("anthropic", "claude-sonnet-4-5");
    if (!model) {
      throw new Error("expected anthropic model");
    }
    let abortSignal: AbortSignal | undefined;

    // Use a stream function that responds to abort
    const agent = new Agent({
      getApiKey: () => "test-key",
      initialState: {
        model,
        systemPrompt: "Test",
        tools: [],
      },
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

    const sessionManager = SessionManager.inMemory();
    const settingsManager = SettingsManager.create(tempDir, tempDir);
    const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
    const modelRegistry = await createModelRegistry(authStorage, tempDir);
    // Set a runtime API key so validation passes
    await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));

    session = new AgentSession({
      agent,
      sessionManager,
      settingsManager,
      cwd: tempDir,
      modelRuntime: getModelRuntime(modelRegistry),
      resourceLoader: createTestResourceLoader(),
    });

    return session;
  }

  it("should throw when prompt() called while streaming", async () => {
    await createSession();

    // Start first prompt (don't await, it will block until abort)
    const firstPrompt = session.prompt("First message");

    // Wait a tick for isStreaming to be set
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Verify we're streaming
    expect(session.isStreaming).toBe(true);

    // Second prompt should reject
    await expect(session.prompt("Second message")).rejects.toThrow(
      "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
    );

    // Cleanup
    await session.abort();
    await firstPrompt.catch(() => {}); // Ignore abort error
  });

  it("should allow steer() while streaming", async () => {
    await createSession();

    // Start first prompt
    const firstPrompt = session.prompt("First message");
    await new Promise((resolve) => setTimeout(resolve, 10));

    // steer should work while streaming
    expect(() => session.steer("Steering message")).not.toThrow();
    expect(session.pendingMessageCount).toBe(1);

    // Cleanup
    await session.abort();
    await firstPrompt.catch(() => {});
  });

  it("should allow followUp() while streaming", async () => {
    await createSession();

    // Start first prompt
    const firstPrompt = session.prompt("First message");
    await new Promise((resolve) => setTimeout(resolve, 10));

    // followUp should work while streaming
    expect(() => session.followUp("Follow-up message")).not.toThrow();
    expect(session.pendingMessageCount).toBe(1);

    // Cleanup
    await session.abort();
    await firstPrompt.catch(() => {});
  });

  it("removes the newest composer-owned message across both lanes", async () => {
    await createSession();

    await session.steer("first steer");
    await session.followUp("middle follow-up");
    await session.steer("newest steer");

    expect(session.removeLastQueuedMessage()).toEqual({ lane: "steer", text: "newest steer" });
    expect(session.getSteeringMessages()).toEqual(["first steer"]);
    expect(session.getFollowUpMessages()).toEqual(["middle follow-up"]);
    expect(session.removeLastQueuedMessage()).toEqual({
      lane: "followUp",
      text: "middle follow-up",
    });
    expect(session.removeLastQueuedMessage()).toEqual({ lane: "steer", text: "first steer" });
    expect(session.removeLastQueuedMessage()).toBeUndefined();
    expect(session.pendingMessageCount).toBe(0);
  });

  it("should queue extension-origin steering messages while streaming", async () => {
    const model = getModel("anthropic", "claude-sonnet-4-5");
    if (!model) {
      throw new Error("expected anthropic model");
    }
    let abortSignal: AbortSignal | undefined;
    let sawSteeringMessage = false;
    let lastInputSource: string | undefined;
    const queueEvents: Array<{ steering: readonly string[]; followUp: readonly string[] }> = [];

    const agent = new Agent({
      getApiKey: () => "test-key",
      initialState: {
        model,
        systemPrompt: "Test",
        tools: [],
      },
      streamFn: (_model, context, options) => {
        abortSignal = options?.signal;
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          const userTexts = context.messages
            .filter((message) => message.role === "user")
            .map((message) => {
              if (typeof message.content === "string") {
                return message.content;
              }
              return message.content
                .filter(
                  (part): part is TextContent | ImageContent =>
                    typeof part === "object" && part !== null,
                )
                .filter((part): part is TextContent => part.type === "text")
                .map((part) => part.text)
                .join("\n");
            });

          if (userTexts.includes("Steer from extension")) {
            sawSteeringMessage = true;
            stream.push({ type: "start", partial: createAssistantMessage("") });
            stream.push({
              type: "done",
              reason: "stop",
              message: createAssistantMessage("Steered"),
            });
            return;
          }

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

    const sessionManager = SessionManager.inMemory();
    const settingsManager = SettingsManager.create(tempDir, tempDir);
    const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
    const modelRegistry = await createModelRegistry(authStorage, tempDir);
    await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));

    const extensionsResult = await createTestExtensionsResult([
      (api) => {
        (globalThis as typeof globalThis & { testExtensionApi?: unknown }).testExtensionApi = api;
      },
      (api) => {
        api.on("input", async (event) => {
          lastInputSource = event.source;
        });
      },
    ]);

    session = new AgentSession({
      agent,
      sessionManager,
      settingsManager,
      cwd: tempDir,
      modelRuntime: getModelRuntime(modelRegistry),
      resourceLoader: createTestResourceLoader({ extensionsResult }),
    });
    session.subscribe((event) => {
      if (event.type === "queue_update") {
        queueEvents.push({ steering: event.steering, followUp: event.followUp });
      }
    });

    const firstPrompt = session.prompt("First message");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(session.isStreaming).toBe(true);

    const api = (
      globalThis as typeof globalThis & {
        testExtensionApi?: {
          sendUserMessage: (
            content: string,
            options?: { deliverAs?: "steer" | "followUp" },
          ) => void;
        };
      }
    ).testExtensionApi;
    expect(api).toBeDefined();
    if (!api) {
      throw new Error("expected test extension api");
    }

    api.sendUserMessage("Steer from extension", { deliverAs: "steer" });
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(session.pendingMessageCount).toBe(1);
    expect(session.getSteeringMessages()).toContain("Steer from extension");
    expect(lastInputSource).toBe("extension");
    expect(queueEvents.some((event) => event.steering.includes("Steer from extension"))).toBe(true);

    await session.abort();
    await firstPrompt.catch(() => {});

    expect(sawSteeringMessage).toBe(true);
  });

  it("should allow prompt() after previous completes", async () => {
    // Create session with a stream that completes immediately
    const model = getModel("anthropic", "claude-sonnet-4-5");
    if (!model) {
      throw new Error("expected anthropic model");
    }
    const agent = new Agent({
      getApiKey: () => "test-key",
      initialState: {
        model,
        systemPrompt: "Test",
        tools: [],
      },
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({ type: "start", partial: createAssistantMessage("") });
          stream.push({ type: "done", reason: "stop", message: createAssistantMessage("Done") });
        });
        return stream;
      },
    });

    const sessionManager = SessionManager.inMemory();
    const settingsManager = SettingsManager.create(tempDir, tempDir);
    const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
    const modelRegistry = await createModelRegistry(authStorage, tempDir);
    await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));

    session = new AgentSession({
      agent,
      sessionManager,
      settingsManager,
      cwd: tempDir,
      modelRuntime: getModelRuntime(modelRegistry),
      resourceLoader: createTestResourceLoader(),
    });

    // First prompt completes
    await session.prompt("First message");

    // Should not be streaming anymore
    expect(session.isStreaming).toBe(false);

    // Second prompt should work
    await expect(session.prompt("Second message")).resolves.not.toThrow();
  });

  // Session whose first prompt() blocks inside preflight (at before_agent_start),
  // exposing the window between the isStreaming gate and the agent run start.
  async function createPreflightGatedSession() {
    const model = getModel("anthropic", "claude-sonnet-4-5");
    if (!model) {
      throw new Error("expected anthropic model");
    }
    const agent = new Agent({
      getApiKey: () => "test-key",
      initialState: {
        model,
        systemPrompt: "Test",
        tools: [],
      },
      streamFn: () => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          stream.push({ type: "start", partial: createAssistantMessage("") });
          stream.push({ type: "done", reason: "stop", message: createAssistantMessage("Done") });
        });
        return stream;
      },
    });

    const sessionManager = SessionManager.inMemory();
    const settingsManager = SettingsManager.create(tempDir, tempDir);
    const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
    const modelRegistry = await createModelRegistry(authStorage, tempDir);
    await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));

    session = new AgentSession({
      agent,
      sessionManager,
      settingsManager,
      cwd: tempDir,
      modelRuntime: getModelRuntime(modelRegistry),
      resourceLoader: createTestResourceLoader(),
    });

    const enteredPreflight = deferredVoid();
    const releasePreflight = deferredVoid();
    let beforeAgentStartCalls = 0;
    const sessionWithRunner = session as unknown as {
      extensionRunnerValue?: {
        hasHandlers: (eventType: string) => boolean;
        emit: (event: { type: string }) => Promise<void>;
        emitMessageEnd: (event: { type: string }) => Promise<undefined>;
        emitInput: (
          text: string,
          images: unknown,
          source: "interactive" | "rpc" | "extension",
          streamingBehavior?: "steer" | "followUp",
        ) => Promise<{ action: "continue" }>;
        emitBeforeAgentStart: (
          prompt: string,
          images: unknown,
          systemPrompt: string,
          systemPromptOptions: BuildSystemPromptOptions,
        ) => Promise<undefined>;
        invalidate: (message?: string) => void;
      };
    };
    sessionWithRunner["extensionRunnerValue"] = {
      hasHandlers: () => false,
      emit: async () => {},
      emitMessageEnd: async () => undefined,
      emitInput: async () => ({ action: "continue" }),
      emitBeforeAgentStart: async () => {
        beforeAgentStartCalls += 1;
        if (beforeAgentStartCalls === 1) {
          enteredPreflight.resolve();
          await releasePreflight.promise;
        }
        return undefined;
      },
      invalidate: () => {},
    };

    let agentStartCount = 0;
    session.subscribe((event) => {
      if (event.type === "agent_start") {
        agentStartCount += 1;
      }
    });

    return { enteredPreflight, releasePreflight, agentStarts: () => agentStartCount };
  }

  it("queues sendCustomMessage(triggerTurn) that lands during prompt preflight", async () => {
    const fixture = await createPreflightGatedSession();

    const firstPrompt = session.prompt("First message");
    await fixture.enteredPreflight.promise;

    // Lands in the preflight window; must not start a second overlapping run.
    await session.sendCustomMessage(
      { customType: "test-event", content: [{ type: "text", text: "triggered" }], display: false },
      { triggerTurn: true },
    );

    fixture.releasePreflight.resolve();
    await firstPrompt;
    await session.waitForIdle();

    expect(fixture.agentStarts()).toBe(1);
    expect(session.agent.state.messages.some((message) => message.role === "custom")).toBe(true);
  });

  it("refuses a second prompt() that lands during prompt preflight", async () => {
    const fixture = await createPreflightGatedSession();

    const firstPrompt = session.prompt("First message");
    await fixture.enteredPreflight.promise;

    await expect(session.prompt("Second message")).rejects.toThrow(
      "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
    );

    fixture.releasePreflight.resolve();
    await expect(firstPrompt).resolves.toBeUndefined();
    await session.waitForIdle();
    expect(fixture.agentStarts()).toBe(1);
  });

  it("queues a second prompt() with streamingBehavior during prompt preflight", async () => {
    const fixture = await createPreflightGatedSession();

    const firstPrompt = session.prompt("First message");
    await fixture.enteredPreflight.promise;

    await session.prompt("Queued follow-up", { streamingBehavior: "followUp" });

    fixture.releasePreflight.resolve();
    await firstPrompt;
    await session.waitForIdle();

    const userTexts = session.agent.state.messages
      .filter((message) => message.role === "user")
      .flatMap((message) =>
        Array.isArray(message.content)
          ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
          : [message.content],
      );
    expect(userTexts).toContain("Queued follow-up");
  });

  it("should wait for queued agent events before emitting tool_call", async () => {
    const model = getModel("anthropic", "claude-sonnet-4-5");
    if (!model) {
      throw new Error("expected anthropic model");
    }
    const tool = {
      name: "dummy",
      description: "Dummy tool",
      label: "dummy",
      parameters: Type.Object({ q: Type.String() }),
      execute: async (_toolCallId: string, params: unknown) => {
        const q =
          typeof params === "object" && params !== null && "q" in params
            ? String((params as { q: unknown }).q)
            : "";
        return {
          content: [{ type: "text" as const, text: `result:${q}` }],
          details: {},
        };
      },
    };

    const agent = new Agent({
      getApiKey: () => "test-key",
      initialState: {
        model,
        systemPrompt: "Test",
        tools: [tool],
      },
      streamFn: async (_model, context) => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          const toolResultCount = context.messages.filter(
            (message) => message.role === "toolResult",
          ).length;
          if (toolResultCount > 0) {
            const message: AssistantMessage = {
              role: "assistant",
              content: [{ type: "text", text: "done" }],
              api: "anthropic-messages",
              provider: "anthropic",
              model: "mock",
              usage: {
                input: 1,
                output: 1,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 2,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "stop",
              timestamp: Date.now(),
            };
            stream.push({ type: "start", partial: { ...message, content: [] } });
            stream.push({ type: "done", reason: "stop", message });
            return;
          }

          const message: AssistantMessage = {
            role: "assistant",
            content: [
              { type: "toolCall", id: "toolu_1", name: "dummy", arguments: { q: "x" } },
              { type: "toolCall", id: "toolu_2", name: "dummy", arguments: { q: "y" } },
            ],
            api: "anthropic-messages",
            provider: "anthropic",
            model: "mock",
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "toolUse",
            timestamp: Date.now(),
          };

          stream.push({ type: "start", partial: { ...message, content: [] } });
          stream.push({ type: "done", reason: "toolUse", message });
        });
        return stream;
      },
    });

    const sessionManager = SessionManager.inMemory();
    const settingsManager = SettingsManager.create(tempDir, tempDir);
    const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
    const modelRegistry = await createModelRegistry(authStorage, tempDir);
    await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));

    session = new AgentSession({
      agent,
      sessionManager,
      settingsManager,
      cwd: tempDir,
      modelRuntime: getModelRuntime(modelRegistry),
      resourceLoader: createTestResourceLoader(),
      baseToolsOverride: { dummy: tool },
    });

    const snapshots: string[][] = [];
    const sessionWithRunner = session as unknown as {
      extensionRunnerValue?: {
        hasHandlers: (eventType: string) => boolean;
        emit: (event: { type: string; message?: { role?: string } }) => Promise<void>;
        emitMessageEnd: (event: {
          type: string;
          message?: { role?: string };
        }) => Promise<undefined>;
        emitToolCall: (event: { type: string; toolCallId: string }) => Promise<undefined>;
        emitInput: (
          text: string,
          images: unknown,
          source: "interactive" | "rpc" | "extension",
          streamingBehavior?: "steer" | "followUp",
        ) => Promise<{ action: "continue" }>;
        emitBeforeAgentStart: (
          prompt: string,
          images: unknown,
          systemPrompt: string,
          systemPromptOptions: BuildSystemPromptOptions,
        ) => Promise<undefined>;
        invalidate: (message?: string) => void;
      };
    };
    sessionWithRunner["extensionRunnerValue"] = {
      hasHandlers: (eventType) => eventType === "tool_call",
      emit: async () => {},
      emitMessageEnd: async () => undefined,
      emitToolCall: async () => {
        snapshots.push(
          sessionManager
            .getEntries()
            .filter((entry) => entry.type === "message")
            .map((entry) => entry.message.role),
        );
        return undefined;
      },
      emitInput: async () => ({ action: "continue" }),
      emitBeforeAgentStart: async () => undefined,
      invalidate: () => {},
    };

    await session.prompt("hi");
    await session.agent.waitForIdle();

    expect(snapshots).toEqual([
      ["user", "assistant"],
      ["user", "assistant"],
    ]);
  });

  it("should persist message_end events in order with slow extension handlers", async () => {
    const model = getModel("anthropic", "claude-sonnet-4-5");
    if (!model) {
      throw new Error("expected anthropic model");
    }
    const tool = {
      name: "dummy",
      description: "Dummy tool",
      label: "dummy",
      parameters: Type.Object({ q: Type.String() }),
      execute: async (_toolCallId: string, params: unknown) => {
        const q =
          typeof params === "object" && params !== null && "q" in params
            ? String((params as { q: unknown }).q)
            : "";
        return {
          content: [{ type: "text" as const, text: `result:${q}` }],
          details: {},
        };
      },
    };

    const agent = new Agent({
      getApiKey: () => "test-key",
      initialState: {
        model,
        systemPrompt: "Test",
        tools: [tool],
      },
      streamFn: async (_model, context) => {
        const stream = new MockAssistantStream();
        queueMicrotask(() => {
          const hasToolResult = context.messages.some((message) => message.role === "toolResult");

          if (hasToolResult) {
            const message: AssistantMessage = {
              role: "assistant",
              content: [{ type: "text", text: "done" }],
              api: "anthropic-messages",
              provider: "anthropic",
              model: "mock",
              usage: {
                input: 1,
                output: 1,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 2,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "stop",
              timestamp: Date.now(),
            };
            stream.push({ type: "start", partial: { ...message, content: [] } });
            stream.push({ type: "done", reason: "stop", message });
            return;
          }

          const message: AssistantMessage = {
            role: "assistant",
            content: [
              { type: "text", text: "calling tool" },
              { type: "toolCall", id: "toolu_1", name: "dummy", arguments: { q: "x" } },
            ],
            api: "anthropic-messages",
            provider: "anthropic",
            model: "mock",
            usage: {
              input: 1,
              output: 1,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "toolUse",
            timestamp: Date.now(),
          };

          stream.push({ type: "start", partial: { ...message, content: [] } });
          stream.push({ type: "done", reason: "toolUse", message });
        });
        return stream;
      },
    });

    const sessionManager = SessionManager.inMemory();
    const settingsManager = SettingsManager.create(tempDir, tempDir);
    const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
    const modelRegistry = await createModelRegistry(authStorage, tempDir);
    await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));

    session = new AgentSession({
      agent,
      sessionManager,
      settingsManager,
      cwd: tempDir,
      modelRuntime: getModelRuntime(modelRegistry),
      resourceLoader: createTestResourceLoader(),
      baseToolsOverride: { dummy: tool },
    });

    const sessionWithRunner = session as unknown as {
      extensionRunnerValue?: {
        hasHandlers: (eventType: string) => boolean;
        emit: (event: { type: string; message?: { role?: string } }) => Promise<void>;
        emitMessageEnd: (event: {
          type: string;
          message?: { role?: string };
        }) => Promise<undefined>;
        emitInput: (
          text: string,
          images: unknown,
          source: "interactive" | "rpc" | "extension",
          streamingBehavior?: "steer" | "followUp",
        ) => Promise<{ action: "continue" }>;
        emitBeforeAgentStart: (
          prompt: string,
          images: unknown,
          systemPrompt: string,
          systemPromptOptions: BuildSystemPromptOptions,
        ) => Promise<undefined>;
        invalidate: (message?: string) => void;
      };
    };
    sessionWithRunner["extensionRunnerValue"] = {
      hasHandlers: () => false,
      emit: async () => {},
      emitMessageEnd: async (event) => {
        if (event.type === "message_end" && event.message?.role === "assistant") {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        return undefined;
      },
      emitInput: async () => ({ action: "continue" }),
      emitBeforeAgentStart: async () => undefined,
      invalidate: () => {},
    };

    await session.prompt("hi");
    await session.agent.waitForIdle();
    await new Promise((resolve) => setTimeout(resolve, 100));

    const messageEntries = sessionManager.getEntries().filter((entry) => entry.type === "message");
    expect(messageEntries.map((entry) => entry.message.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "assistant",
    ]);
  });
});
