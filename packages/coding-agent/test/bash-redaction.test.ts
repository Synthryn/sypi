import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, type AgentMessage } from "@synthryn/sypi-agent-core";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  EventStream,
  getModel,
} from "@synthryn/sypi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import redactExtension from "../../../extensions/sypi-redact/index.ts";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { AgentSession } from "../src/core/agent-session.ts";
import { auditLogPath, readAuditLog } from "../src/core/audit-log.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { registerAuthorityDecider, resetToolAuthority } from "../src/core/tool-authority.ts";
import { maskValue, prepareBashSecrets, redactBashOutput } from "../src/core/bash-secrets.ts";
import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";

const SECRET = "ordinary-local-value";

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

function assistantMessage(
  content: AssistantMessage["content"],
  stopReason: "stop" | "toolUse",
): AssistantMessage {
  return {
    role: "assistant",
    content,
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
    stopReason,
    timestamp: 0,
  };
}

function textContent(message: AgentMessage): string {
  if (typeof message !== "object" || message === null || !("content" in message)) return "";
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        typeof block === "object" &&
        block !== null &&
        "type" in block &&
        block.type === "text" &&
        "text" in block &&
        typeof block.text === "string",
    )
    .map((block) => block.text)
    .join("\n");
}

describe.skipIf(process.platform === "win32")("built-in bash secret preparation", () => {
  let tempDir: string | undefined;
  let session: AgentSession | undefined;
  let priorAgentDir: string | undefined;

  afterEach(() => {
    session?.dispose();
    session = undefined;
    resetToolAuthority();
    if (priorAgentDir === undefined) delete process.env[ENV_AGENT_DIR];
    else process.env[ENV_AGENT_DIR] = priorAgentDir;
    priorAgentDir = undefined;
    if (tempDir !== undefined && existsSync(tempDir))
      rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  it("restores only inert markers inside simple double-quoted arguments", () => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-bash-marker-syntax-"));
    const hostile = "printf bypassed";
    writeFileSync(join(tempDir, ".env"), `T456_SECRET=${hostile}\n`);
    const marker = `[redacted:${maskValue(hostile)}]`;

    const simple = prepareBashSecrets(tempDir, `${marker} '${marker}' "${marker}"`, true);
    const substitution = prepareBashSecrets(tempDir, `"$(printf '${marker}')" "${marker}"`, true);

    expect(simple.command).toBe(`${marker} '${marker}' "\${T456_SECRET}"`);
    expect(substitution.command).toBe(`"$(printf '${marker}')" "${marker}"`);
    expect(simple.command).not.toContain(hostile);
  });

  it("loads dotenv-local overrides only for a trusted project", () => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-bash-dotenv-trust-"));
    writeFileSync(join(tempDir, ".env"), "T456_SECRET=base-value\n");
    writeFileSync(join(tempDir, ".env.local"), "T456_SECRET=local-value\n");

    expect(prepareBashSecrets(tempDir, "printf ok", true).environment).toEqual({
      T456_SECRET: "local-value",
    });
    expect(prepareBashSecrets(tempDir, "printf ok", false).environment).toEqual({});
  });

  it("masks trusted dotenv values when bash prints them bare", () => {
    const environment = { T456_SECRET: SECRET };
    const output = redactBashOutput(`value=${SECRET}\nagain ${SECRET}`, environment);

    expect(output).toBe(
      `value=[redacted:${maskValue(SECRET)}]\nagain [redacted:${maskValue(SECRET)}]`,
    );
    expect(output).not.toContain(SECRET);
    expect(redactBashOutput(`value=${SECRET}`, {})).toBe(`value=${SECRET}`);
  });

  it.each([
    { projectTrusted: true, redactInstalled: true },
    { projectTrusted: true, redactInstalled: false },
    { projectTrusted: false, redactInstalled: true },
    { projectTrusted: false, redactInstalled: false },
  ])(
    "keeps dotenv and marker values out of immutable authority and audit inputs ($projectTrusted, extension: $redactInstalled)",
    async ({ projectTrusted, redactInstalled }) => {
      tempDir = mkdtempSync(join(tmpdir(), `sypi-bash-redaction-${String(projectTrusted)}-`));
      const agentDir = join(tempDir, "agent");
      mkdirSync(agentDir, { recursive: true });
      writeFileSync(join(tempDir, ".env"), `T456_SECRET=${SECRET}\n`);
      priorAgentDir = process.env[ENV_AGENT_DIR];
      process.env[ENV_AGENT_DIR] = agentDir;

      const authorizationCommands: string[] = [];
      const immutableInputs: boolean[] = [];
      const authorityExtension: ExtensionFactory = () => {
        registerAuthorityDecider({
          name: "bash-redaction-regression",
          decide: async (request) => {
            immutableInputs.push(Object.isFrozen(request.args));
            const command = request.args["command"];
            if (typeof command === "string") authorizationCommands.push(command);
            return { outcome: "allow" };
          },
        });
      };
      const settingsManager = SettingsManager.create(tempDir, agentDir, { projectTrusted });
      const resourceLoader = new DefaultResourceLoader({
        cwd: tempDir,
        agentDir,
        settingsManager,
        extensionFactories: [...(redactInstalled ? [redactExtension] : []), authorityExtension],
      });
      await resourceLoader.reload();

      let bashOutput = "";
      const model = getModel("anthropic", "claude-sonnet-4-5");
      if (model === undefined) throw new Error("Test model is unavailable");
      const agent = new Agent({
        getApiKey: () => "test-key",
        initialState: { model, systemPrompt: "Test", tools: [] },
        streamFn: (_model, context) => {
          const stream = new MockAssistantStream();
          queueMicrotask(() => {
            const toolResults = context.messages.filter((message) => message.role === "toolResult");
            let message: AssistantMessage;
            let reason: "stop" | "toolUse";
            if (toolResults.length === 0) {
              reason = "toolUse";
              message = assistantMessage(
                [{ type: "toolCall", id: "read-env", name: "read", arguments: { path: ".env" } }],
                reason,
              );
            } else if (toolResults.length === 1) {
              reason = "toolUse";
              const redacted = textContent(toolResults[0]);
              const marker = /T456_SECRET=(\[redacted:[^\]]+\])/.exec(redacted)?.[1];
              if (marker === undefined) throw new Error("Redaction marker was not produced");
              const command = `if test -z "\${T456_SECRET+x}"; then printf unavailable; elif test "$T456_SECRET" = "${marker}"; then printf "$T456_SECRET"; else printf mismatch; fi`;
              message = assistantMessage(
                [{ type: "toolCall", id: "use-env", name: "bash", arguments: { command } }],
                reason,
              );
            } else {
              reason = "stop";
              bashOutput = textContent(toolResults[1]);
              message = assistantMessage([{ type: "text", text: "done" }], reason);
            }
            stream.push({ type: "start", partial: { ...message, content: [] } });
            stream.push({ type: "done", reason, message });
          });
          return stream;
        },
      });

      const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
      const modelRegistry = await createModelRegistry(authStorage, agentDir);
      await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
      session = new AgentSession({
        agent,
        sessionManager: SessionManager.inMemory(tempDir),
        settingsManager,
        cwd: tempDir,
        agentDir,
        modelRuntime: getModelRuntime(modelRegistry),
        resourceLoader,
      });

      await session.prompt("test bash redaction");

      expect(bashOutput).toBe(projectTrusted ? `[redacted:${maskValue(SECRET)}]` : "unavailable");
      expect(bashOutput).not.toContain(SECRET);
      expect(session.hasExtensionHandlers("tool_call")).toBe(false);
      expect(session.hasExtensionHandlers("tool_result")).toBe(redactInstalled);
      expect(immutableInputs).toEqual([true, true]);
      expect(authorizationCommands).toHaveLength(1);
      expect(authorizationCommands[0]).toContain("[redacted:");
      expect(authorizationCommands[0]).not.toContain(SECRET);
      const gateRecords = readAuditLog().filter((record) => record.kind === "gate");
      expect(gateRecords).toHaveLength(2);
      expect(gateRecords.find((record) => record.tool === "bash")?.detail).toContain("[redacted:");
      const auditBytes = readFileSync(auditLogPath(), "utf8");
      expect(auditBytes).not.toContain(SECRET);
    },
  );
});
