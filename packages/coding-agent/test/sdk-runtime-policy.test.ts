import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ContextAppendAdmission } from "../src/core/context-append.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import type { PermissionApprovalHost } from "../src/core/permission-approval-host.ts";
import {
  createTelemetryProjector,
  type TelemetryProjection,
} from "../src/core/telemetry-projection.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

describe("SDK runtime policy", () => {
  let root: string;
  let cwd: string;
  let agentDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sypi-sdk-runtime-policy-"));
    cwd = join(root, "project");
    agentDir = join(root, "state");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("binds append admission and live telemetry consent", async () => {
    const extensionsResult = await createTestExtensionsResult(
      [
        (api) => {
          api.on("context", () => ({
            contextAppends: [
              {
                id: "memory:runtime",
                source: "memory",
                kind: "memory",
                content: { role: "user", content: "admitted", timestamp: 1 },
                required: false,
                value: 3,
                worstCaseTokens: 5,
              },
            ],
          }));
        },
      ],
      cwd,
    );
    const reserve = vi.fn<ContextAppendAdmission["reserve"]>(() => ({ reserved: true }));
    const commit = vi.fn<ContextAppendAdmission["commit"]>();
    const capture = vi.fn<(projection: TelemetryProjection) => void>();
    const settingsManager = SettingsManager.inMemory({ enableAnalytics: false });
    const modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager,
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult }),
      contextAppendAdmission: { reserve, commit },
      telemetry: {
        projector: createTelemetryProjector({
          errors: ["extension.context"],
          features: [],
          tools: [],
          commands: [],
        }),
        capture,
      },
    });

    try {
      const transformContext = session.agent.transformContext;
      if (transformContext === undefined) throw new Error("context transform was not configured");
      await expect(
        transformContext([{ role: "user", content: "original", timestamp: 2 }]),
      ).resolves.toMatchObject([
        { role: "user", content: "admitted" },
        { role: "user", content: "original" },
      ]);
      expect(reserve).toHaveBeenCalledOnce();
      expect(commit).toHaveBeenCalledOnce();

      const error = {
        extensionPath: "/private/project/extension.ts",
        event: "context",
        error: "private prompt",
        stack: "Error: private prompt",
      };
      session.extensionRunner.emitError(error);
      expect(capture).not.toHaveBeenCalled();

      settingsManager.setEnableAnalytics(true);
      session.extensionRunner.emitError(error);
      expect(capture).toHaveBeenCalledWith({
        event: "sypi.error",
        properties: { code: "extension.context", stack: [] },
      });
      expect(JSON.stringify(capture.mock.calls)).not.toContain("private prompt");
      expect(JSON.stringify(capture.mock.calls)).not.toContain("/private/project");
    } finally {
      session.dispose();
    }
  });

  it("resolves the append budget from the trusted effective profile", async () => {
    mkdirSync(join(agentDir, "profiles"), { recursive: true });
    writeFileSync(
      join(agentDir, "profiles", "personal.json"),
      JSON.stringify({ budget: { appendTokens: 5 } }),
    );
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ budget: { appendTokens: 4 } }),
    );
    const extensionsResult = await createTestExtensionsResult(
      [
        (api) => {
          api.on("context", () => ({
            contextAppends: [
              {
                id: "memory:profile-budget",
                source: "memory",
                kind: "memory",
                content: { role: "user", content: "profile", timestamp: 1 },
                required: false,
                value: 1,
                worstCaseTokens: 5,
              },
            ],
          }));
        },
      ],
      cwd,
    );
    const modelRuntime = getModelRuntime(await createInMemoryModelRegistry(AuthStorage.inMemory()));

    const trusted = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      settingsManager: SettingsManager.inMemory({}, { projectTrusted: true }),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult }),
    });
    const untrusted = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      settingsManager: SettingsManager.inMemory({}, { projectTrusted: false }),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult }),
    });

    try {
      const trustedTransform = trusted.session.agent.transformContext;
      const untrustedTransform = untrusted.session.agent.transformContext;
      if (trustedTransform === undefined || untrustedTransform === undefined) {
        throw new Error("context transform was not configured");
      }
      await expect(
        trustedTransform([{ role: "user", content: "original", timestamp: 2 }]),
      ).resolves.toEqual([{ role: "user", content: "original", timestamp: 2 }]);
      await expect(
        untrustedTransform([{ role: "user", content: "original", timestamp: 2 }]),
      ).resolves.toMatchObject([
        { role: "user", content: "profile" },
        { role: "user", content: "original" },
      ]);
    } finally {
      trusted.session.dispose();
      untrusted.session.dispose();
    }
  });

  it("keeps mandatory permission policy active with no installed extensions", async () => {
    const extensionsResult = await createTestExtensionsResult([], cwd);
    const modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager: SettingsManager.inMemory(),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult }),
    });

    try {
      const authority = extensionsResult.runtime.toolAuthority;
      expect(authority.permissionAuthorityService()).toBeDefined();
      await expect(
        authority.authorize({
          tool: "bash",
          toolCallId: "destructive-call",
          args: { command: "rm -rf /" },
          cwd,
          notify: () => {},
        }),
      ).resolves.toMatchObject({
        authorized: false,
        reason: expect.stringContaining("sypi approvals"),
      });

      await session.reload();
      expect(authority.permissionAuthorityService()).toBeDefined();
      await expect(
        authority.authorize({
          tool: "bash",
          toolCallId: "destructive-call-after-reload",
          args: { command: "rm -rf /" },
          cwd,
          notify: () => {},
        }),
      ).resolves.toMatchObject({ authorized: false });
    } finally {
      session.dispose();
    }
  });

  it("scopes SDK permission storage to the trust-aware effective profile", async () => {
    mkdirSync(join(agentDir, "profiles"), { recursive: true });
    writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: "global" }));
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(join(cwd, ".sypi", "profile"), "work\n");
    const modelRuntime = getModelRuntime(await createInMemoryModelRegistry(AuthStorage.inMemory()));
    const trustedExtensions = await createTestExtensionsResult([], cwd);
    const untrustedExtensions = await createTestExtensionsResult([], cwd);
    const trusted = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      settingsManager: SettingsManager.inMemory({}, { projectTrusted: true }),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult: trustedExtensions }),
    });
    const untrusted = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      settingsManager: SettingsManager.inMemory({}, { projectTrusted: false }),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult: untrustedExtensions }),
    });

    try {
      const trustedService = trustedExtensions.runtime.toolAuthority.permissionAuthorityService();
      const untrustedService =
        untrustedExtensions.runtime.toolAuthority.permissionAuthorityService();
      if (trustedService === undefined || untrustedService === undefined)
        throw new Error("permission authority service was not installed");

      expect(trustedService.dependencies().rulesets.path("trusted")).toBe(
        join(agentDir, "profiles", "work", "permissions", "trusted.jsonl"),
      );
      expect(trustedService.dependencies().guards.path("trusted")).toBe(
        join(agentDir, "profiles", "work", "permissions", "trusted.guard.json"),
      );
      expect(untrustedService.dependencies().rulesets.path("trusted")).toBe(
        join(agentDir, "profiles", "global", "permissions", "trusted.jsonl"),
      );

      const denyOnce: PermissionApprovalHost = {
        operate: async (operation) => {
          if (operation.op === "resolve")
            return { op: "resolve", posture: "suggest", ruleset: "trusted" };
          if (operation.op === "autoApprove") return { op: "autoApprove", allowed: false };
          if (operation.op === "prompt") return { op: "prompt", choice: "deny once" };
          if (operation.op === "remember") return { op: "remember", written: true };
          return { op: "clearLedger" };
        },
      };
      const request = {
        tool: "bash",
        toolCallId: "profile-learned-denial",
        args: { command: "git push origin main" },
        cwd,
        notify: () => {},
      };
      await trustedService.decide(request, denyOnce);
      await trustedService.decide(request, denyOnce);
      expect(
        readFileSync(
          join(agentDir, "profiles", "work", "permissions", "trusted.learned.json"),
          "utf8",
        ),
      ).toContain("git push origin main");
      expect(existsSync(join(agentDir, "permissions", "trusted.learned.json"))).toBe(false);
    } finally {
      trusted.session.dispose();
      untrusted.session.dispose();
    }
  });

  it("keeps the package agent owner with and without a transitional extension", async () => {
    const modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
    const adapter = {
      async execute(params: { readonly op: string }) {
        return {
          content: [{ type: "text" as const, text: `package:${params.op}` }],
          details: { op: params.op },
        };
      },
    };

    const zeroExtensionResult = await createTestExtensionsResult([], cwd);
    const { session: zeroExtension } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager: SettingsManager.inMemory(),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult: zeroExtensionResult }),
      subagentToolAdapter: adapter,
    });

    try {
      expect(zeroExtension.getActiveToolNames()).toContain("agent");
      await expect(
        zeroExtension
          .getToolDefinition("agent")
          ?.execute("call", { op: "list" }, undefined, () => {}, {} as never),
      ).resolves.toMatchObject({ content: [{ text: "package:list" }] });
    } finally {
      zeroExtension.dispose();
    }

    const transitionResult = await createTestExtensionsResult(
      [
        (api) => {
          api.registerTool({
            name: "agent",
            label: "Extension agent",
            description: "legacy agent owner",
            parameters: Type.Object({ op: Type.String() }),
            execute: async () => ({
              content: [{ type: "text" as const, text: "extension" }],
              details: undefined,
            }),
          });
        },
      ],
      cwd,
    );
    const { session: transition } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager: SettingsManager.inMemory(),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult: transitionResult }),
      subagentToolAdapter: adapter,
    });

    try {
      expect(transition.getToolDefinition("agent")?.label).toBe("Subagent");
      await expect(
        transition
          .getToolDefinition("agent")
          ?.execute("call", { op: "list" }, undefined, () => {}, {} as never),
      ).resolves.toMatchObject({ content: [{ text: "package:list" }] });
    } finally {
      transition.dispose();
    }
  });

  it("bounds stale tool output through package turn assembly with no installed extensions", async () => {
    const extensionsResult = await createTestExtensionsResult([], cwd);
    const modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager: SettingsManager.inMemory(),
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader: createTestResourceLoader({ extensionsResult }),
    });

    try {
      const transformContext = session.agent.transformContext;
      if (transformContext === undefined) throw new Error("context transform was not configured");
      const messages = [
        { role: "user" as const, content: "old request", timestamp: 1 },
        {
          role: "assistant" as const,
          content: [{ type: "toolCall" as const, id: "old-tool", name: "bash", arguments: {} }],
          api: "openai-completions" as const,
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
          stopReason: "toolUse" as const,
          timestamp: 2,
        },
        {
          role: "toolResult" as const,
          toolCallId: "old-tool",
          toolName: "bash",
          content: [{ type: "text" as const, text: "x".repeat(30_000) }],
          isError: false,
          timestamp: 3,
        },
        { role: "user" as const, content: "recent request", timestamp: 4 },
        {
          role: "assistant" as const,
          content: [{ type: "toolCall" as const, id: "recent-tool", name: "read", arguments: {} }],
          api: "openai-completions" as const,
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
          stopReason: "toolUse" as const,
          timestamp: 5,
        },
        {
          role: "toolResult" as const,
          toolCallId: "recent-tool",
          toolName: "read",
          content: [{ type: "text" as const, text: "y".repeat(15_000) }],
          isError: false,
          timestamp: 6,
        },
        { role: "user" as const, content: "current request", timestamp: 7 },
      ];
      await expect(transformContext(messages)).resolves.toContainEqual(
        expect.objectContaining({
          role: "toolResult",
          toolCallId: "old-tool",
          content: [{ type: "text", text: expect.stringContaining("pruned to save context") }],
        }),
      );
    } finally {
      session.dispose();
    }
  });

  it("records untrusted tool content in core session state with no installed extensions", async () => {
    const extensionsResult = await createTestExtensionsResult([], cwd);
    const sessionManager = SessionManager.inMemory(cwd);
    const modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager: SettingsManager.inMemory(),
      sessionManager,
      resourceLoader: createTestResourceLoader({ extensionsResult }),
    });

    try {
      const afterToolCall = session.agent.afterToolCall;
      if (afterToolCall === undefined) throw new Error("expected core tool-result lifecycle hook");
      await afterToolCall({
        assistantMessage: {
          role: "assistant",
          content: [{ type: "toolCall", id: "web-call", name: "web", arguments: {} }],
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
          stopReason: "toolUse",
          timestamp: 1,
        },
        toolCall: { type: "toolCall", id: "web-call", name: "web", arguments: {} },
        args: {},
        result: { content: [{ type: "text", text: "untrusted result" }], details: undefined },
        isError: false,
        context: { systemPrompt: "", messages: [], tools: [] },
      });

      expect(sessionManager.getEntries()).toContainEqual(
        expect.objectContaining({
          type: "custom",
          customType: "sypi.taint",
          data: { tainted: true, source: "web" },
        }),
      );
      await expect(
        extensionsResult.runtime.toolAuthority.authorize({
          tool: "bash",
          toolCallId: "tainted-egress",
          args: { command: "curl https://example.test" },
          cwd,
          notify: () => {},
        }),
      ).resolves.toMatchObject({
        authorized: false,
        reason: expect.stringContaining("untrusted-content quarantine"),
      });
      await session.reload();
      const service = extensionsResult.runtime.toolAuthority.permissionAuthorityService();
      if (service === undefined)
        throw new Error("expected core permission authority service after reload");
      expect(service.quarantineState()).toEqual({ tainted: false });
    } finally {
      session.dispose();
    }
  });

  it("starts core policy after an incompatible optional extension diagnostic", async () => {
    const extensionDir = join(agentDir, "extensions", "incompatible");
    mkdirSync(extensionDir, { recursive: true });
    writeFileSync(
      join(extensionDir, "package.json"),
      JSON.stringify({ sypi: { extensionApi: "999.0", extensions: ["index.ts"] } }),
    );
    writeFileSync(join(extensionDir, "index.ts"), "throw new Error('must not import')");
    const settingsManager = SettingsManager.inMemory({ packages: [extensionDir] });
    const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
    await resourceLoader.reload();
    expect(resourceLoader.getExtensions().errors).toHaveLength(1);

    const modelRegistry = await createInMemoryModelRegistry(AuthStorage.inMemory());
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      modelRuntime: getModelRuntime(modelRegistry),
      settingsManager,
      sessionManager: SessionManager.inMemory(cwd),
      resourceLoader,
    });

    try {
      expect(
        resourceLoader.getExtensions().runtime.toolAuthority.permissionAuthorityService(),
      ).toBeDefined();
    } finally {
      session.dispose();
    }
  });
});
