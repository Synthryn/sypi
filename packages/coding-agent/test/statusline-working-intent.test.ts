import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage } from "@synthryn/sypi-ai";
import type { ExtensionContext, ExtensionUIContext } from "../src/core/extensions/types.ts";
import { createStatuslineLiveHooks } from "../src/core/tui/statusline/controller.ts";
import { toolActivity } from "../src/core/tui/activity.ts";

function assistantMessage(content: AssistantMessage["content"]): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "test",
    model: "test",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "pending",
    timestamp: 0,
  };
}

function createContext(): {
  context: ExtensionContext;
  setWorkingMessage: ReturnType<typeof vi.fn<ExtensionUIContext["setWorkingMessage"]>>;
} {
  const setWorkingMessage = vi.fn<ExtensionUIContext["setWorkingMessage"]>();
  const context = {
    mode: "tui",
    cwd: process.cwd(),
    model: { name: "test", id: "test", provider: "test" },
    activeProfileName: "personal",
    readScopedSettings: () => undefined,
    getContextUsage: () => undefined,
    sessionManager: { getEntries: () => [], getHeader: () => undefined },
    modelRegistry: { find: () => undefined, isUsingOAuth: () => false },
    ui: {
      readUsageSnapshot: async () => ({
        providers: [],
        warnAt: 75,
        criticalAt: 90,
        freshnessMs: 60_000,
      }),
      setFooter: vi.fn<ExtensionUIContext["setFooter"]>(),
      setWorkingIndicator: vi.fn<ExtensionUIContext["setWorkingIndicator"]>(),
      setWorkingMessage,
      notify: vi.fn<ExtensionUIContext["notify"]>(),
      theme: { fg: (_color: string, text: string) => text },
    },
  } as unknown as ExtensionContext;
  return { context, setWorkingMessage };
}

function lastWorking(
  setWorkingMessage: ReturnType<typeof vi.fn<ExtensionUIContext["setWorkingMessage"]>>,
): string | undefined {
  const call = setWorkingMessage.mock.calls.at(-1);
  return call?.[0];
}

describe("statusline working indicator intent path", () => {
  afterEach(() => {
    toolActivity.reset();
  });

  it("labels work from the model intent phrase when the call carries one", async () => {
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const { context, setWorkingMessage } = createContext();

    await hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    toolActivity.declare("bash", {
      verb: "running",
      subject: (args) => (args as { command?: string }).command ?? "",
    });
    toolActivity.begin("call-1", "bash", { i: "installing deps", command: "npm install" });
    await hooks.toolExecutionStart(
      {
        type: "tool_execution_start",
        toolCallId: "call-1",
        toolName: "bash",
        args: { command: "npm install" },
      },
      context,
    );

    expect(lastWorking(setWorkingMessage)).toMatch(/^running installing deps/);
    expect(lastWorking(setWorkingMessage)).not.toContain("npm install");
  });

  it("keeps the derived subject when the call has no intent", async () => {
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const { context, setWorkingMessage } = createContext();

    await hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    toolActivity.declare("bash", {
      verb: "running",
      subject: (args) => (args as { command?: string }).command ?? "",
    });
    toolActivity.begin("call-1", "bash", { command: "npm install" });
    await hooks.toolExecutionStart(
      {
        type: "tool_execution_start",
        toolCallId: "call-1",
        toolName: "bash",
        args: { command: "npm install" },
      },
      context,
    );

    expect(lastWorking(setWorkingMessage)).toMatch(/^running npm/);
  });

  it("marks additional concurrent calls with a +N suffix", async () => {
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const { context, setWorkingMessage } = createContext();

    await hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    toolActivity.declare("bash", {
      verb: "running",
      subject: (args) => (args as { command?: string }).command ?? "",
    });
    toolActivity.begin("call-1", "bash", { i: "installing deps", command: "npm install" });
    toolActivity.begin("call-2", "bash", { i: "running tests", command: "npm test" });
    await hooks.toolExecutionStart(
      {
        type: "tool_execution_start",
        toolCallId: "call-1",
        toolName: "bash",
        args: { command: "npm install" },
      },
      context,
    );

    expect(lastWorking(setWorkingMessage)).toMatch(/^running running tests \+1/);
  });

  it("shows an observable phase while waiting for the model", async () => {
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const { context, setWorkingMessage } = createContext();

    await hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    await hooks.agentStart({ type: "agent_start" }, context);

    expect(lastWorking(setWorkingMessage)).toMatch(/^thinking \| waiting for model \| \d+s$/);
  });

  it("updates the phase as assistant content starts streaming", async () => {
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const { context, setWorkingMessage } = createContext();

    await hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    await hooks.agentStart({ type: "agent_start" }, context);

    const thinking = assistantMessage([{ type: "thinking", thinking: "partial" }]);
    await hooks.messageUpdate(
      {
        type: "message_update",
        message: thinking,
        assistantMessageEvent: {
          type: "thinking_delta",
          contentIndex: 0,
          delta: "partial",
          partial: thinking,
        },
      },
      context,
    );
    expect(lastWorking(setWorkingMessage)).toMatch(/^thinking \| receiving reasoning/);

    const response = assistantMessage([{ type: "text", text: "answer" }]);
    await hooks.messageUpdate(
      {
        type: "message_update",
        message: response,
        assistantMessageEvent: {
          type: "text_delta",
          contentIndex: 0,
          delta: "answer",
          partial: response,
        },
      },
      context,
    );
    expect(lastWorking(setWorkingMessage)).toMatch(/^thinking \| receiving response/);
  });

  it("names a tool while its call is being prepared", async () => {
    const hooks = createStatuslineLiveHooks({
      exec: async () => ({ stdout: "", stderr: "", code: 1, killed: false }),
    });
    const { context, setWorkingMessage } = createContext();

    await hooks.sessionStart({ type: "session_start", reason: "new" }, context);
    await hooks.agentStart({ type: "agent_start" }, context);
    const toolCall = assistantMessage([
      { type: "toolCall", id: "call-1", name: "bash", arguments: {} },
    ]);

    await hooks.messageUpdate(
      {
        type: "message_update",
        message: toolCall,
        assistantMessageEvent: {
          type: "toolcall_start",
          contentIndex: 0,
          partial: toolCall,
        },
      },
      context,
    );

    expect(lastWorking(setWorkingMessage)).toMatch(/^thinking \| preparing bash/);
  });
});
