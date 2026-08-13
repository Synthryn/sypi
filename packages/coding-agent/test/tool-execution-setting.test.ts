import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@synthryn/sypi-ai/compat";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createTestResourceLoader } from "./utilities.ts";

function testModel() {
  const model = getModel("anthropic", "claude-sonnet-4-5");
  if (!model) throw new Error("expected bundled test model");
  return model;
}

describe("tool execution setting", () => {
  let tempDir: string;
  let agentDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-tool-execution-setting-"));
    agentDir = join(tempDir, "agent");
    mkdirSync(agentDir, { recursive: true });
  });

  afterEach(() => {
    if (tempDir && existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    [undefined, "parallel"],
    ["sequential", "sequential"],
  ] as const)("initializes %s as %s", async (configured, expected) => {
    const settingsManager = SettingsManager.create(tempDir, agentDir);
    if (configured !== undefined) settingsManager.setToolExecutionMode(configured);
    const modelRegistry = await createInMemoryModelRegistry(
      AuthStorage.create(join(agentDir, "auth.json")),
    );
    const { session } = await createAgentSession({
      cwd: tempDir,
      agentDir,
      model: testModel(),
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager,
      sessionManager: SessionManager.inMemory(),
      resourceLoader: createTestResourceLoader(),
    });

    try {
      expect(session.agent.toolExecution).toBe(expected);
    } finally {
      session.dispose();
    }
  });
});
