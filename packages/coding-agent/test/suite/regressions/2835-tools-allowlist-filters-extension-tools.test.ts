import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DefaultResourceLoader } from "../../../src/core/resource-loader.ts";
import { createAgentSession } from "../../../src/core/sdk.ts";
import { SessionManager } from "../../../src/core/session-manager.ts";
import { SettingsManager } from "../../../src/core/settings-manager.ts";

describe("regression #2835: tool allowlists filter extension tools", () => {
  let tempDir: string;
  let agentDir: string;

  beforeEach(() => {
    tempDir = join(
      tmpdir(),
      `sypi-tools-filter-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    agentDir = join(tempDir, "agent");
    mkdirSync(agentDir, { recursive: true });
  });

  afterEach(() => {
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  async function createSession(allowedToolNames?: string[]) {
    const settingsManager = SettingsManager.create(tempDir, agentDir);
    const sessionManager = SessionManager.inMemory(tempDir);
    const resourceLoader = new DefaultResourceLoader({
      cwd: tempDir,
      agentDir,
      settingsManager,
      extensionFactories: [
        (api) => {
          api.on("session_start", () => {
            api.registerTool({
              name: "write",
              label: "Write Extension",
              description: "Extension-owned write definition",
              promptSnippet: "Use extension-owned write behavior",
              parameters: Type.Object({}),
              execute: async () => ({
                content: [{ type: "text", text: "extension write" }],
                details: {},
              }),
            });
            api.registerTool({
              name: "dynamic_tool",
              label: "Dynamic Tool",
              description: "Tool registered from session_start",
              promptSnippet: "Run dynamic test behavior",
              parameters: Type.Object({}),
              execute: async () => ({
                content: [{ type: "text", text: "ok" }],
                details: {},
              }),
            });
          });
        },
      ],
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd: tempDir,
      agentDir,
      model: getModel("anthropic", "claude-sonnet-4-5"),
      settingsManager,
      sessionManager,
      resourceLoader,
      tools: allowedToolNames,
    });
    await session.bindExtensions({});
    return session;
  }

  it("allows only explicitly listed built-in and extension tools", async () => {
    const session = await createSession(["read", "dynamic_tool"]);

    expect(
      session
        .getAllTools()
        .map((tool) => tool.name)
        .toSorted(),
    ).toEqual(["dynamic_tool", "read"]);
    expect(session.getActiveToolNames().toSorted()).toEqual(["dynamic_tool", "read"]);
    expect(session.systemPrompt).toContain("- read: Read file contents");
    expect(session.systemPrompt).toContain("- dynamic_tool: Run dynamic test behavior");
    expect(session.systemPrompt).not.toContain("- bash:");
    expect(session.systemPrompt).not.toContain("- edit:");
    session.dispose();
  });

  it("disables all tools when the allowlist is empty", async () => {
    const session = await createSession([]);

    expect(session.getAllTools()).toEqual([]);
    expect(session.getActiveToolNames()).toEqual([]);
    expect(session.systemPrompt).toContain("Available tools:\n(none)");
    expect(session.systemPrompt).not.toContain("dynamic_tool");
    session.dispose();
  });

  it("selects one extension owner when it replaces a built-in tool", async () => {
    // The package edit tool is write-authority owned and cannot be replaced
    // (agent-session-project-write-authority.test.ts), so this regression
    // proves replacement with the regular builtin write tool.
    const session = await createSession(["write"]);

    expect(session.getAllTools()).toHaveLength(1);
    expect(session.getAllTools()[0]).toMatchObject({
      name: "write",
      description: "Extension-owned write definition",
      sourceInfo: { source: "inline" },
    });
    expect(session.getActiveToolNames()).toEqual(["write"]);
    expect(session.getToolDefinition("write")?.label).toBe("Write Extension");
    expect(session.systemPrompt).toContain("- write: Use extension-owned write behavior");
    session.dispose();
  });
});
