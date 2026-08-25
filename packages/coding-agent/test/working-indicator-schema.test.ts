import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getModel } from "@synthryn/sypi-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentTool } from "@synthryn/sypi-agent-core";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { applyWorkingIntent } from "../src/core/tools/index.ts";

function getAnthropicModel() {
  const model = getModel("anthropic", "claude-sonnet-4-5");
  if (!model) {
    throw new Error("expected anthropic model");
  }
  return model;
}

function toolParameters(tool: AgentTool): Record<string, unknown> {
  const parameters = tool.parameters;
  if (typeof parameters !== "object" || parameters === null) {
    throw new Error(`expected object parameters for ${tool.name}`);
  }
  return parameters as Record<string, unknown>;
}

function intentProperty(tool: AgentTool): unknown {
  const record = toolParameters(tool);
  const properties = record["properties"];
  if (typeof properties !== "object" || properties === null) return undefined;
  return (properties as Record<string, unknown>)["i"];
}

describe("working indicator schema injection", () => {
  let tempDir: string;
  let agentDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-working-indicator-"));
    agentDir = join(tempDir, "agent");
    mkdirSync(agentDir, { recursive: true });
  });

  afterEach(() => {
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps tool schemas unchanged in the default derived mode", async () => {
    const settingsManager = SettingsManager.create(tempDir, agentDir);
    expect(settingsManager.getWorkingIndicator()).toBe("derived");
    const sessionManager = SessionManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd: tempDir,
      agentDir,
      settingsManager,
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd: tempDir,
      agentDir,
      model: getAnthropicModel(),
      settingsManager,
      sessionManager,
      resourceLoader,
    });

    const bash = session.agent.state.tools.find((tool) => tool.name === "bash");
    if (!bash) throw new Error("expected bash tool");
    expect(intentProperty(bash)).toBeUndefined();

    session.dispose();
  });

  it("adds an optional intent property in model-intent mode", async () => {
    const settingsManager = SettingsManager.create(tempDir, agentDir);
    settingsManager.setWorkingIndicator("model-intent");
    const sessionManager = SessionManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd: tempDir,
      agentDir,
      settingsManager,
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd: tempDir,
      agentDir,
      model: getAnthropicModel(),
      settingsManager,
      sessionManager,
      resourceLoader,
    });

    const bash = session.agent.state.tools.find((tool) => tool.name === "bash");
    if (!bash) throw new Error("expected bash tool");
    const record = toolParameters(bash);
    const properties = record["properties"];
    if (typeof properties !== "object" || properties === null) {
      throw new Error("expected properties map on bash schema");
    }
    expect(intentProperty(bash)).toMatchObject({ type: "string" });
    // optional: never added to `required`
    expect(record["required"]).not.toContain("i");

    // the registry (SDK/audit surface) reflects the same model-facing schema
    const allTools = session.getAllTools();
    const listed = allTools.find((tool) => tool.name === "bash");
    if (!listed) throw new Error("expected bash in getAllTools");
    expect(intentProperty(listed as unknown as AgentTool)).toMatchObject({ type: "string" });

    session.dispose();
  });

  it("does not mutate the registered tool definition when injecting", () => {
    const original = Type.Object({ input: Type.String() });
    const injected = applyWorkingIntent(
      {
        name: "probe",
        label: "probe",
        description: "probe",
        parameters: original,
        execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
      },
      "model-intent",
    );
    expect(intentProperty(injected as unknown as AgentTool)).toMatchObject({ type: "string" });
    // the pristine definition keeps its exact schema
    const properties = (original as unknown as Record<string, unknown>)["properties"];
    expect(
      typeof properties === "object" &&
        properties !== null &&
        (properties as Record<string, unknown>)["i"],
    ).toBeUndefined();
    expect(injected.parameters).not.toBe(original);
  });

  it("skips injection for constrained-sampling tools in model-intent mode", async () => {
    const settingsManager = SettingsManager.create(tempDir, agentDir);
    settingsManager.setWorkingIndicator("model-intent");
    const sessionManager = SessionManager.inMemory();

    const resourceLoader = new DefaultResourceLoader({
      cwd: tempDir,
      agentDir,
      settingsManager,
      extensionFactories: [
        (api) => {
          api.on("session_start", () => {
            api.registerTool({
              name: "strict_tool",
              label: "Strict Tool",
              description: "Tool with constrained sampling",
              parameters: Type.Object({ input: Type.String() }),
              constrainedSampling: { type: "json_schema", strict: "require" },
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
      model: getAnthropicModel(),
      settingsManager,
      sessionManager,
      resourceLoader,
    });
    await session.bindExtensions({});

    const strictTool = session.agent.state.tools.find((tool) => tool.name === "strict_tool");
    if (!strictTool) throw new Error("expected strict_tool");
    expect(intentProperty(strictTool)).toBeUndefined();

    // sibling tools still carry the intent property
    const read = session.agent.state.tools.find((tool) => tool.name === "read");
    if (!read) throw new Error("expected read tool");
    expect(intentProperty(read)).toMatchObject({ type: "string" });

    session.dispose();
  });
});
