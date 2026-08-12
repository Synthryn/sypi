import { existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@synthryn/sypi-ai";
import { getModel } from "@synthryn/sypi-ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

/** Resolve the test model, failing the test loudly instead of a non-null assertion. */
function resolveModel() {
  const model = getModel("anthropic", "claude-sonnet-4-5");
  expect(model).toBeTruthy();
  if (!model) {
    throw new Error("getModel('anthropic', 'claude-sonnet-4-5') returned null");
  }
  return model;
}

function onlyHighThinkingModel(): Model<"openai-completions"> {
  return {
    id: "only-high",
    name: "Only High",
    api: "openai-completions",
    provider: "test",
    baseUrl: "https://example.test/v1",
    reasoning: true,
    thinkingLevelMap: { off: null, minimal: null, low: null, medium: null },
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096,
  };
}

describe("createAgentSession session manager defaults", () => {
  let tempDir: string;
  let cwd: string;
  let agentDir: string;

  beforeEach(() => {
    tempDir = join(
      tmpdir(),
      `sypi-sdk-session-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    cwd = join(tempDir, "project");
    agentDir = join(tempDir, "agent");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
  });

  afterEach(() => {
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("uses the effective profile for the default persisted session path", async () => {
    const model = resolveModel();

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model,
    });

    const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
    const expectedSessionDir = join(agentDir, "profiles", "trusted", "sessions", safePath);
    const sessionDir = session.sessionManager.getSessionDir();
    const sessionFile = session.sessionManager.getSessionFile();

    expect(sessionDir).toBe(expectedSessionDir);
    expect(sessionFile?.startsWith(`${expectedSessionDir}/`)).toBe(true);

    session.dispose();
  });

  it("keeps the legacy persisted session path when explicitly requested", async () => {
    const model = resolveModel();

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model,
      useLegacySessionPaths: true,
    });

    const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
    expect(session.sessionManager.getSessionDir()).toBe(join(agentDir, "sessions", safePath));

    session.dispose();
  });

  it("keeps an explicit sessionManager override", async () => {
    const model = resolveModel();

    const sessionManager = SessionManager.inMemory(cwd);
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model,
      sessionManager,
    });

    expect(session.sessionManager).toBe(sessionManager);
    expect(session.sessionManager.isPersisted()).toBe(false);

    session.dispose();
  });

  it("derives cwd from an explicit sessionManager when cwd is omitted", async () => {
    const model = resolveModel();

    const sessionCwd = join(tempDir, "session-project");
    mkdirSync(sessionCwd, { recursive: true });
    const sessionManager = SessionManager.inMemory(sessionCwd);
    const { session } = await createAgentSession({
      agentDir,
      model,
      sessionManager,
    });

    expect(session.sessionManager).toBe(sessionManager);
    expect(session.systemPrompt).toContain(`Current working directory: ${sessionCwd}`);

    const bashTool = session.agent.state.tools.find((tool) => tool.name === "bash");
    expect(bashTool).toBeTruthy();
    if (!bashTool) {
      throw new Error("bash tool not registered in agent state");
    }
    const result = await bashTool.execute("test", { command: "pwd" });
    const output = result.content
      .filter((item): item is { type: "text"; text: string } => item.type === "text")
      .map((item) => item.text)
      .join("");

    expect(realpathSync(output.trim())).toBe(realpathSync(sessionCwd));

    session.dispose();
  });

  it("exposes current session state to the built-in bash tool", async () => {
    const model = resolveModel();

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model,
      thinkingLevel: "high",
    });
    expect(session.sessionFile).toBeTruthy();
    expect(session.systemPrompt).toContain(
      "Inspect SYPI_* environment variables for current model and session details.",
    );

    const bashTool = session.agent.state.tools.find((tool) => tool.name === "bash");
    expect(bashTool).toBeTruthy();
    if (!bashTool) {
      throw new Error("bash tool not registered in agent state");
    }
    const result = await bashTool.execute("test", {
      command: `printf '%s\\n' "$SYPI_SESSION_ID" "$SYPI_SESSION_FILE" "$SYPI_PROVIDER" "$SYPI_MODEL" "$SYPI_REASONING_LEVEL"`,
    });
    const output = result.content
      .filter((item): item is { type: "text"; text: string } => item.type === "text")
      .map((item) => item.text)
      .join("");

    expect(output.trim().split("\n")).toEqual([
      session.sessionId,
      session.sessionFile,
      model.provider,
      model.id,
      session.thinkingLevel,
    ]);

    session.dispose();
  });

  it("keeps fresh, restored-default, and configured defaults from escalating", async () => {
    const model = onlyHighThinkingModel();
    const fresh = await createAgentSession({
      cwd,
      agentDir,
      model,
      sessionManager: SessionManager.inMemory(cwd),
    });

    const restoredManager = SessionManager.inMemory(cwd);
    restoredManager.appendMessage({ role: "user", content: "existing", timestamp: 1 });
    const restored = await createAgentSession({
      cwd,
      agentDir,
      model,
      sessionManager: restoredManager,
    });

    const configuredDefault = await createAgentSession({
      cwd,
      agentDir,
      model,
      sessionManager: SessionManager.inMemory(cwd),
      settingsManager: SettingsManager.inMemory({ defaultThinkingLevel: "medium" }),
    });

    try {
      expect(fresh.session.thinkingLevel).toBe("off");
      expect(restored.session.thinkingLevel).toBe("off");
      expect(configuredDefault.session.thinkingLevel).toBe("off");
    } finally {
      fresh.session.dispose();
      restored.session.dispose();
      configuredDefault.session.dispose();
    }
  });

  it("allows an explicit thinking request to clamp upward", async () => {
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model: onlyHighThinkingModel(),
      thinkingLevel: "medium",
      sessionManager: SessionManager.inMemory(cwd),
    });

    try {
      expect(session.thinkingLevel).toBe("high");
    } finally {
      session.dispose();
    }
  });
});
