import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionContext, ExtensionUIContext } from "../src/core/extensions/types.ts";
import { createStatuslineLiveHooks } from "../src/core/tui/statusline/controller.ts";
import { toolActivity } from "../src/core/tui/activity.ts";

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
});
