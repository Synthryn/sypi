import { createModelRegistry } from "./model-runtime-test-utils.ts";
/**
 * Tests for ExtensionRunner - conflict detection, error handling, tool wrapping.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ContextRuntimeSnapshot } from "../src/core/agent-session.ts";
import type { ContextAppendAdmission } from "../src/core/context-append.ts";
import {
  clearExtensionCache,
  createExtensionRuntime,
  discoverAndLoadExtensions,
  loadExtensionFromFactory,
  loadExtensions,
} from "../src/core/extensions/loader.ts";
import {
  type ChangeDirectoryHandler,
  ExtensionRunner,
  type ForkHandler,
  emitProjectTrustEvent,
} from "../src/core/extensions/runner.ts";
import type { Extension, ExtensionFactory } from "../src/core/extensions/runtime-types.ts";
import { createSyntheticSourceInfo } from "../src/core/source-info.ts";
import type {
  CheapQueryRequest,
  CheapQueryResult,
  ExtensionActions,
  ExtensionContextActions,
  ExtensionUIContext,
  ProviderAuthRequest,
  ProviderAuthResult,
  ProviderConfig,
} from "../src/core/extensions/types.ts";
import { KeybindingsManager, type KeyId } from "../src/core/keybindings.ts";
import type { ModelRegistry } from "../src/core/model-registry.ts";
import { createEventBus } from "../src/core/event-bus.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import type { TelemetryRecorder } from "../src/core/telemetry-projection.ts";
import { setSessionPosture } from "../src/core/tool-authority.ts";

async function noOpWithSession(): Promise<void> {}

function writeRunnerProfile(agentDir: string, body: unknown): void {
  const profilesDir = path.join(agentDir, "profiles");
  fs.mkdirSync(profilesDir, { recursive: true });
  fs.writeFileSync(path.join(profilesDir, "trusted.json"), JSON.stringify(body));
}

function shortcutMessages(runner: ExtensionRunner): string[] {
  return runner.getShortcutDiagnostics().map((diagnostic) => diagnostic.message);
}

function toolCode(name: string): string {
  return `
		import { Type } from "typebox";
		export default function(api) {
			api.registerTool({
				name: "${name}",
				label: "${name}",
				description: "Test tool",
				parameters: Type.Object({}),
				execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
			});
		}
	`;
}

function commandCode(name: string): string {
  return `
		export default function(api) {
			api.registerCommand("${name}", {
				description: "Test command",
				handler: async () => {},
			});
		}
	`;
}

function sharedCommandCode(description: string): string {
  return `
		export default function(api) {
			api.registerCommand("shared-cmd", {
				description: "${description}",
				handler: async () => {},
			});
		}
	`;
}

function directoryExtension(dir: string, source: string): Extension {
  return {
    path: dir,
    resolvedPath: dir,
    sourceInfo: createSyntheticSourceInfo(dir, { source }),
    handlers: new Map(),
    tools: new Map(),
    messageRenderers: new Map(),
    entryRenderers: new Map(),
    commands: new Map(),
    settingsRoutes: new Map(),
    flags: new Map(),
    shortcuts: new Map(),
  };
}

describe("ExtensionRunner", () => {
  let tempDir: string;
  let extensionsDir: string;
  let sessionManager: SessionManager;
  let modelRegistry: ModelRegistry;
  const defaultKeybindings = new KeybindingsManager().getEffectiveConfig();

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sypi-runner-test-"));
    extensionsDir = path.join(tempDir, "extensions");
    fs.mkdirSync(extensionsDir);
    fs.writeFileSync(
      path.join(tempDir, "package.json"),
      JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["**/*.ts"] } }),
    );
    sessionManager = SessionManager.inMemory();
    const authStorage = AuthStorage.create(path.join(tempDir, "auth.json"));
    modelRegistry = await createModelRegistry(authStorage);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("deduplicates concurrent activation and releases the activation lock", async () => {
    const runtime = createExtensionRuntime();
    let releaseFactory: (() => void) | undefined;
    let factoryStarted: (() => void) | undefined;
    const factoryReleased = new Promise<void>((resolve) => {
      releaseFactory = resolve;
    });
    const started = new Promise<void>((resolve) => {
      factoryStarted = resolve;
    });
    let factoryCalls = 0;
    const factory: ExtensionFactory = async (api) => {
      factoryCalls++;
      if (factoryStarted === undefined) throw new Error("factory start signal unavailable");
      factoryStarted();
      await factoryReleased;
      api.registerCommand("deduplicated", { handler: async () => {} });
    };

    const first = loadExtensionFromFactory(
      factory,
      tempDir,
      createEventBus(),
      runtime,
      "<inline:deduplicated>",
    );
    await started;
    const second = loadExtensionFromFactory(
      factory,
      tempDir,
      createEventBus(),
      runtime,
      "<inline:deduplicated>",
    );
    if (releaseFactory === undefined) throw new Error("factory release signal unavailable");
    releaseFactory();

    const [firstExtension, secondExtension] = await Promise.all([first, second]);
    expect(factoryCalls).toBe(1);
    expect(secondExtension).toBe(firstExtension);
    expect(firstExtension.commands.has("deduplicated")).toBe(true);
  });

  it("cleans failed activation registrations and rejects stale completion", async () => {
    const failedRuntime = createExtensionRuntime();
    const failedEvents = createEventBus();
    let failedEventCalls = 0;
    await expect(
      loadExtensionFromFactory(
        (api) => {
          api.events.on("failed", () => {
            failedEventCalls++;
          });
          api.registerFlag("failed", { type: "boolean", default: true });
          throw new Error("factory failed");
        },
        tempDir,
        failedEvents,
        failedRuntime,
        "<inline:failed>",
      ),
    ).rejects.toThrow("factory failed");
    expect(failedRuntime.flagValues.has("failed")).toBe(false);
    failedEvents.emit("failed", undefined);
    expect(failedEventCalls).toBe(0);

    const staleRuntime = createExtensionRuntime();
    let releaseFactory: (() => void) | undefined;
    let factoryStarted: (() => void) | undefined;
    const factoryReleased = new Promise<void>((resolve) => {
      releaseFactory = resolve;
    });
    const started = new Promise<void>((resolve) => {
      factoryStarted = resolve;
    });
    const activation = loadExtensionFromFactory(
      async (api) => {
        if (factoryStarted === undefined) throw new Error("factory start signal unavailable");
        factoryStarted();
        await factoryReleased;
        api.registerFlag("stale", { type: "boolean", default: true });
      },
      tempDir,
      createEventBus(),
      staleRuntime,
      "<inline:stale>",
    );
    await started;
    clearExtensionCache();
    if (releaseFactory === undefined) throw new Error("factory release signal unavailable");
    releaseFactory();

    await expect(activation).rejects.toThrow("stale");
    expect(staleRuntime.flagValues.has("stale")).toBe(false);
  });

  it("drops asynchronous handler results after runner invalidation", async () => {
    const runtime = createExtensionRuntime();
    let releaseHandler: (() => void) | undefined;
    let handlerStarted: (() => void) | undefined;
    const handlerReleased = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    const started = new Promise<void>((resolve) => {
      handlerStarted = resolve;
    });
    const extension = await loadExtensionFromFactory(
      async (api) => {
        api.on("context", async () => {
          if (handlerStarted === undefined) throw new Error("handler start signal unavailable");
          handlerStarted();
          await handlerReleased;
          return { messages: [{ role: "user", content: "stale", timestamp: 1 }] };
        });
      },
      tempDir,
      createEventBus(),
      runtime,
      "<inline:stale-handler>",
    );
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    const original: AgentMessage = { role: "user", content: "current", timestamp: 0 };
    const result = runner.emitContext([original]);
    await started;
    runner.invalidate();
    if (releaseHandler === undefined) throw new Error("handler release signal unavailable");
    releaseHandler();

    await expect(result).resolves.toEqual([original]);
  });

  it("removes incomplete tool pairs after context handlers", async () => {
    const result = await discoverAndLoadExtensions([], tempDir, tempDir);
    const runner = new ExtensionRunner(
      result.extensions,
      result.runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    const messages: AgentMessage[] = [
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "call-1", name: "read", arguments: {} }],
        api: "openai-responses",
        provider: "openai",
        model: "test-model",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
        timestamp: 0,
      },
    ];

    expect(await runner.emitContext(messages)).toEqual([]);
  });

  it("aggregates extension-owned Settings tabs and declarative rows", async () => {
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(
      (api) => {
        api.registerSettingsTab({
          id: "extension-lab",
          label: "Lab",
          description: "Experimental controls",
          icon: "gauge",
        });
        api.registerSettingsRow({
          id: "extension-lab-mode",
          tab: "extension-lab",
          group: "Experiments",
          label: "Lab mode",
          description: "Toggle the experiment",
          currentValue: () => "off",
          values: ["off", "on"],
          change: () => {},
        });
      },
      tempDir,
      createEventBus(),
      runtime,
    );
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );

    expect(runner.getSettingsTabs()).toEqual([
      expect.objectContaining({ id: "extension-lab", icon: "gauge" }),
    ]);
    expect(runner.getSettingsContributions()).toEqual([
      expect.objectContaining({
        id: "extension-lab-mode",
        tab: "extension-lab",
        category: "extension-lab",
        values: ["off", "on"],
        currentValue: "off",
      }),
    ]);
  });

  it("contains extension-owned Settings content failures", async () => {
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(
      (api) => {
        const route = {
          id: "extension-broken-content",
          category: "diagnostics",
          label: "broken content",
          description: "exercise the host boundary",
          currentValue: () => "open",
          content: () => {
            throw new Error("content factory failed");
          },
          open: async () => {},
        } as const;
        api.registerSettingsRoute(route);
      },
      tempDir,
      createEventBus(),
      runtime,
    );
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    const errors: string[] = [];
    runner.onError((error) => errors.push(`${error.event}: ${error.error}`));
    const contribution = runner.getSettingsContributions()[0];
    if (contribution?.content === undefined) throw new Error("missing Settings content");

    const content = contribution.content({
      foreground: (_color, text) => text,
      requestRender: () => {},
      close: () => {},
    });

    expect(content.render(80)).toEqual(["settings: extension content unavailable"]);
    expect(errors).toEqual(["settings content create: content factory failed"]);
  });

  it("runs configured hooks through lifecycle event dispatch", async () => {
    const agentDir = path.join(tempDir, "agent");
    const receipt = path.join(tempDir, "hook-receipt.json");
    writeRunnerProfile(agentDir, {
      hooks: {
        session_start: [
          {
            command: process.execPath,
            args: [
              "-e",
              "require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ cwd: process.cwd(), event: process.env.SYPI_HOOK_EVENT }))",
              receipt,
            ],
            gate: "blocking",
          },
        ],
      },
    });
    const runtime = createExtensionRuntime();
    const runner = new ExtensionRunner(
      [],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
      agentDir,
    );

    await runner.emit({ type: "session_start", reason: "startup" });

    expect(JSON.parse(fs.readFileSync(receipt, "utf-8"))).toEqual({
      cwd: fs.realpathSync(tempDir),
      event: "session_start",
    });
  });

  it("runs the package HUD lifecycle with no loaded extensions", async () => {
    const runtime = createExtensionRuntime();
    const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
    const sessionStart = vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    const hook = vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    runner.setCoreStatuslineLiveHooks({
      sessionStart,
      sessionShutdown: hook,
      agentStart: hook,
      turnStart: hook,
      messageStart: hook,
      messageEnd: hook,
      messageUpdate: hook,
      toolExecutionStart: hook,
      toolExecutionEnd: hook,
      turnEnd: hook,
      modelSelect: hook,
      thinkingLevelSelect: hook,
    });

    await runner.emit({ type: "session_start", reason: "startup" });
    expect(sessionStart).toHaveBeenCalledOnce();
    expect(runner.hasHandlers("session_shutdown")).toBe(true);
    await runner.emit({ type: "session_shutdown", reason: "quit" });
    expect(hook).toHaveBeenCalledOnce();
  });

  it("runs core local telemetry hooks without a loaded extension", async () => {
    const runtime = createExtensionRuntime();
    const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
    const sessionStart = vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    const sessionShutdown = vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    const beforeProviderRequest = vi.fn<() => void>();
    const afterProviderResponse =
      vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    const hook = vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    runner.setCoreLocalTelemetryHooks({
      sessionStart,
      sessionShutdown,
      agentStart: hook,
      agentSettled: hook,
      turnStart: hook,
      turnEnd: hook,
      toolExecutionStart: hook,
      toolExecutionEnd: hook,
      beforeProviderRequest,
      afterProviderResponse,
    });

    await runner.emit({ type: "session_start", reason: "startup" });
    await runner.emit({ type: "agent_start" });
    await runner.emitBeforeProviderRequest({});
    await runner.emit({ type: "after_provider_response", status: 200, headers: {} });
    await runner.emit({ type: "session_shutdown", reason: "quit" });

    expect(sessionStart).toHaveBeenCalledOnce();
    expect(beforeProviderRequest).toHaveBeenCalledOnce();
    expect(afterProviderResponse).toHaveBeenCalledOnce();
    expect(sessionShutdown).toHaveBeenCalledOnce();
    expect(runner.hasHandlers("session_shutdown")).toBe(true);
    expect(runner.hasHandlers("before_provider_request")).toBe(true);
    expect(runner.hasHandlers("after_provider_response")).toBe(true);
  });

  it("reports a rejecting fire-and-forget core statusline hook instead of dropping it", async () => {
    const runtime = createExtensionRuntime();
    const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
    const noop = vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    runner.setCoreStatuslineLiveHooks({
      sessionStart: noop,
      sessionShutdown: noop,
      agentStart: () => Promise.reject(new Error("hud agent_start blew up")),
      turnStart: noop,
      messageStart: noop,
      messageEnd: noop,
      messageUpdate: noop,
      toolExecutionStart: noop,
      toolExecutionEnd: noop,
      turnEnd: noop,
      modelSelect: noop,
      thinkingLevelSelect: noop,
    });
    const errors: Array<{ extensionPath: string; event: string; error: string }> = [];
    runner.onError((err) => errors.push(err));

    // No unhandled rejection: emit() resolves even though the hook it fired rejects.
    await expect(runner.emit({ type: "agent_start" })).resolves.toBeUndefined();
    await Promise.resolve();
    await Promise.resolve();

    expect(errors).toEqual([
      expect.objectContaining({ extensionPath: "core-statusline", event: "agent_start" }),
    ]);
    expect(errors[0]?.error).toContain("hud agent_start blew up");
  });

  it("reports a rejecting core statusline messageEnd hook instead of dropping it", async () => {
    const runtime = createExtensionRuntime();
    const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
    const noop = vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    runner.setCoreStatuslineLiveHooks({
      sessionStart: noop,
      sessionShutdown: noop,
      agentStart: noop,
      turnStart: noop,
      messageStart: noop,
      messageEnd: () => Promise.reject(new Error("hud message_end blew up")),
      messageUpdate: noop,
      toolExecutionStart: noop,
      toolExecutionEnd: noop,
      turnEnd: noop,
      modelSelect: noop,
      thinkingLevelSelect: noop,
    });
    const errors: Array<{ extensionPath: string; event: string; error: string }> = [];
    runner.onError((err) => errors.push(err));
    const message: AgentMessage = { role: "user", content: "hi", timestamp: 0 };

    await runner.emitMessageEnd({ type: "message_end", message });
    await Promise.resolve();
    await Promise.resolve();

    expect(errors).toEqual([
      expect.objectContaining({ extensionPath: "core-statusline", event: "message_end" }),
    ]);
    expect(errors[0]?.error).toContain("hud message_end blew up");
  });

  it("reports a rejecting awaited core statusline hook instead of letting it escape emit()", async () => {
    const runtime = createExtensionRuntime();
    const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
    const noop = vi.fn<(event: unknown, context: unknown) => Promise<void> | void>();
    runner.setCoreStatuslineLiveHooks({
      sessionStart: () => Promise.reject(new Error("hud session_start blew up")),
      sessionShutdown: noop,
      agentStart: noop,
      turnStart: noop,
      messageStart: noop,
      messageEnd: noop,
      messageUpdate: noop,
      toolExecutionStart: noop,
      toolExecutionEnd: noop,
      turnEnd: () => Promise.reject(new Error("hud turn_end blew up")),
      modelSelect: noop,
      thinkingLevelSelect: noop,
    });
    const errors: Array<{ extensionPath: string; event: string; error: string }> = [];
    runner.onError((err) => errors.push(err));
    const message: AgentMessage = { role: "user", content: "hi", timestamp: 0 };

    await expect(
      runner.emit({ type: "session_start", reason: "startup" }),
    ).resolves.toBeUndefined();
    await expect(
      runner.emit({ type: "turn_end", turnIndex: 0, message, toolResults: [] }),
    ).resolves.toBeUndefined();

    expect(errors.map((err) => err.event)).toEqual(["session_start", "turn_end"]);
    expect(errors.every((err) => err.extensionPath === "core-statusline")).toBe(true);
  });

  it("admits only metadata-bearing context additions and commits accepted content", async () => {
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(
      (api) => {
        api.on("context", (event) => ({
          messages: [{ role: "user", content: "legacy", timestamp: 2 }, ...event.messages],
          contextAppends: [
            {
              id: "memory:recall",
              source: "memory",
              kind: "memory",
              content: { role: "user", content: "accepted", timestamp: 1 },
              required: false,
              value: 4,
              worstCaseTokens: 8,
            },
          ],
        }));
      },
      tempDir,
      createEventBus(),
      runtime,
      "<inline:context-append>",
    );
    const reserve = vi.fn<ContextAppendAdmission["reserve"]>(() => ({ reserved: true }));
    const commit = vi.fn<ContextAppendAdmission["commit"]>();
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    runner.bindContextAppendAdmission({ reserve, commit });

    const original: AgentMessage = { role: "user", content: "original", timestamp: 3 };
    expect(await runner.emitContext([original])).toMatchObject([
      { role: "user", content: "accepted" },
      { role: "user", content: "legacy" },
      { role: "user", content: "original" },
    ]);
    expect(reserve).toHaveBeenCalledOnce();
    expect(Object.isFrozen(reserve.mock.calls[0]?.[0])).toBe(true);
    expect(commit).toHaveBeenCalledOnce();
    expect(commit.mock.calls[0]?.[0]).toMatchObject({ id: "memory:recall" });
  });

  it("omits optional refused additions and fails closed for required refusal", async () => {
    const required = { current: false };
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(
      (api) => {
        api.on("context", () => ({
          contextAppends: [
            {
              id: "memory:accepted",
              source: "memory",
              kind: "memory",
              content: { role: "user", content: "accepted", timestamp: 0 },
              required: false,
              value: 2,
              worstCaseTokens: 2,
            },
            {
              id: "memory:blocked",
              source: "memory",
              kind: "memory",
              content: { role: "user", content: "blocked", timestamp: 1 },
              required: required.current,
              value: 1,
              worstCaseTokens: 2,
            },
          ],
        }));
      },
      tempDir,
      createEventBus(),
      runtime,
      "<inline:context-refusal>",
    );
    const commit = vi.fn<ContextAppendAdmission["commit"]>();
    const release = vi.fn<NonNullable<ContextAppendAdmission["release"]>>();
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    runner.bindContextAppendAdmission({
      reserve: (candidate) =>
        candidate.id === "memory:accepted"
          ? { reserved: true }
          : { reserved: false, reason: "conversation budget exhausted" },
      commit,
      release,
    });
    const original: AgentMessage = { role: "user", content: "original", timestamp: 2 };

    expect(await runner.emitContext([original])).toMatchObject([
      { role: "user", content: "accepted" },
      original,
    ]);
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "memory:accepted" }));
    required.current = true;
    await expect(runner.emitContext([original])).rejects.toThrow(
      "context append refused: conversation budget exhausted",
    );
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ id: "memory:accepted" }));
  });

  it("offers competing context additions together before assembling admitted content", async () => {
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(
      (api) => {
        api.on("context", () => ({
          contextAppends: [
            {
              id: "memory:lower-value",
              source: "memory",
              kind: "memory",
              content: { role: "user", content: "lower", timestamp: 1 },
              required: false,
              value: 1,
              worstCaseTokens: 2,
            },
            {
              id: "memory:higher-value",
              source: "memory",
              kind: "memory",
              content: { role: "user", content: "higher", timestamp: 2 },
              required: false,
              value: 2,
              worstCaseTokens: 2,
            },
          ],
        }));
      },
      tempDir,
      createEventBus(),
      runtime,
      "<inline:context-batch>",
    );
    const reserveAll = vi.fn<NonNullable<ContextAppendAdmission["reserveAll"]>>((appends) =>
      appends.map((append) =>
        append.value >= 2 ? { reserved: true } : { reserved: false, reason: "lower value" },
      ),
    );
    const reserve = vi.fn<ContextAppendAdmission["reserve"]>();
    const commit = vi.fn<ContextAppendAdmission["commit"]>();
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    runner.bindContextAppendAdmission({ reserve, reserveAll, commit });

    const original: AgentMessage = { role: "user", content: "original", timestamp: 3 };
    expect(await runner.emitContext([original])).toMatchObject([
      { role: "user", content: "higher" },
      { role: "user", content: "original" },
    ]);
    expect(reserve).not.toHaveBeenCalled();
    expect(reserveAll.mock.calls[0]?.[0].map((append) => append.id)).toEqual([
      "memory:lower-value",
      "memory:higher-value",
    ]);
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "memory:higher-value" }));
  });

  it("reconciles stale admitted additions before the next context turn", async () => {
    const runtime = createExtensionRuntime();
    const current = { id: "memory:first" };
    const extension = await loadExtensionFromFactory(
      (api) => {
        api.on("context", () => ({
          contextAppends: [
            {
              id: current.id,
              source: "memory",
              kind: "memory",
              content: { role: "user", content: current.id, timestamp: 1 },
              required: false,
              value: 1,
              worstCaseTokens: 1,
            },
          ],
        }));
      },
      tempDir,
      createEventBus(),
      runtime,
      "<inline:context-reconcile>",
    );
    const reconcile = vi.fn<NonNullable<ContextAppendAdmission["reconcile"]>>();
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    runner.bindContextAppendAdmission({
      reserve: () => ({ reserved: true }),
      commit: () => {},
      reconcile,
    });

    await runner.emitContext([]);
    current.id = "memory:second";
    await runner.emitContext([]);

    expect(reconcile.mock.calls).toEqual([[["memory:first"]], [["memory:second"]]]);
  });

  it("reports only command, tool, and error telemetry signals", async () => {
    const runtime = createExtensionRuntime();
    const extension = await loadExtensionFromFactory(
      (api) => {
        api.registerCommand("profile", { handler: async () => {} });
        api.registerTool({
          name: "memory",
          label: "memory",
          description: "test tool",
          parameters: Type.Object({}),
          execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
        });
      },
      tempDir,
      createEventBus(),
      runtime,
      "<inline:telemetry>",
    );
    const record = vi.fn<TelemetryRecorder["record"]>(() => "recorded");
    const runner = new ExtensionRunner(
      [extension],
      runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    runner.bindTelemetryRecorder({ record });

    const command = runner.getCommand("profile");
    if (command === undefined) throw new Error("profile command was not registered");
    await command.handler("private argument", runner.createCommandContext());
    const tool = runner.getAllRegisteredTools()[0];
    if (tool === undefined) throw new Error("memory tool was not registered");
    await tool.definition.execute(
      "call-1",
      { private: "argument" },
      new AbortController().signal,
      () => {},
      runner.createContext(),
    );
    runner.emitError({
      extensionPath: "/private/project/extension.ts",
      event: "context",
      error: "prompt and secret",
      stack: "Error: prompt and secret",
    });

    expect(record.mock.calls).toEqual([
      [{ kind: "command", name: "profile", count: 1 }],
      [{ kind: "tool", name: "memory", count: 1 }],
      [{ kind: "error", code: "extension.context", stack: "Error: prompt and secret" }],
    ]);
    expect(JSON.stringify(record.mock.calls)).not.toContain("private argument");
    expect(JSON.stringify(record.mock.calls)).not.toContain("/private/project");
  });

  const providerModelConfig: ProviderConfig = {
    baseUrl: "https://provider.test/v1",
    apiKey: "provider-test-key",
    api: "openai-completions",
    models: [
      {
        id: "instant-model",
        name: "Instant Model",
        reasoning: false,
        input: ["text"],
        cost: {
          input: 1,
          output: 2,
          cacheRead: 0.1,
          cacheWrite: 1.25,
          tiers: [
            {
              inputTokensAbove: 272000,
              input: 2,
              output: 3,
              cacheRead: 0.2,
              cacheWrite: 2.5,
            },
          ],
        },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
  };

  const extensionActions: ExtensionActions = {
    sendMessage: () => {},
    sendUserMessage: () => {},
    appendEntry: () => {},
    setSessionName: () => {},
    getSessionName: () => undefined,
    setLabel: () => {},
    getActiveTools: () => [],
    getAllTools: () => [],
    setActiveTools: () => {},
    refreshTools: () => {},
    getCommands: () => [],
    setModel: async () => false,
    getThinkingLevel: () => "off",
    setThinkingLevel: () => {},
  };

  const extensionContextActions: ExtensionContextActions = {
    getModel: () => undefined,
    isIdle: () => true,
    isProjectTrusted: () => true,
    getSignal: () => undefined,
    abort: () => {},
    hasPendingMessages: () => false,
    shutdown: () => {},
    getContextUsage: () => undefined,
    compact: () => {},
    getSystemPrompt: () => "",
  };

  it("projects the session-owned context runtime snapshot", async () => {
    const result = await discoverAndLoadExtensions([], tempDir, tempDir);
    const runner = new ExtensionRunner(
      result.extensions,
      result.runtime,
      tempDir,
      sessionManager,
      modelRegistry,
    );
    const snapshot: ContextRuntimeSnapshot = Object.freeze({
      systemPrompt: "final prompt",
      systemPromptOptions: { cwd: tempDir },
      messages: Object.freeze([
        { role: "user", content: "hello", timestamp: 1 } satisfies AgentMessage,
      ]),
    });
    runner.bindCore(extensionActions, {
      ...extensionContextActions,
      getContextRuntimeSnapshot: () => snapshot,
    });

    expect(runner.createContext().getContextRuntimeSnapshot()).toBe(snapshot);
  });

  describe("public hashline sdk", () => {
    it("loads the public session usage subpath from an external extension", async () => {
      const packageDir = path.join(tempDir, "external-session-usage");
      fs.mkdirSync(packageDir);
      fs.writeFileSync(
        path.join(packageDir, "package.json"),
        JSON.stringify({
          name: "external-session-usage",
          private: true,
          type: "module",
          sypi: { extensionApi: ">=0.5 <0.6", extensions: ["index.ts"] },
        }),
      );
      fs.writeFileSync(
        path.join(packageDir, "index.ts"),
        [
          'import { cacheHitPercent } from "@synthryn/sypi-coding-agent/session-usage";',
          "export default function register(api) {",
          '  api.registerCommand("usage-sdk", { handler: () => {',
          '    if (cacheHitPercent({ input: 1, output: 0, cacheRead: 1, cacheWrite: 0 }) !== 50) throw new Error("usage sdk unavailable");',
          "  } });",
          "}",
        ].join("\n"),
      );

      const loaded = await discoverAndLoadExtensions([packageDir], tempDir, tempDir);
      expect(loaded.errors).toEqual([]);
      expect(loaded.extensions[0]?.commands.has("usage-sdk")).toBe(true);
    });

    it("registers from an external package and keeps writes behind host project trust", async () => {
      const packageDir = path.join(tempDir, "external-hashline");
      fs.mkdirSync(packageDir);
      fs.writeFileSync(
        path.join(packageDir, "package.json"),
        JSON.stringify({
          name: "external-hashline",
          private: true,
          type: "module",
          sypi: { extensionApi: ">=0.5 <0.6", extensions: ["index.ts"] },
        }),
      );
      fs.writeFileSync(
        path.join(packageDir, "index.ts"),
        [
          'import { createHashlineToolDefinition } from "@synthryn/sypi-coding-agent/extension-api";',
          "export default function register(api) {",
          "  api.registerTool(createHashlineToolDefinition());",
          "}",
        ].join("\n"),
      );
      const fixture = path.join(tempDir, "hashline-fixture.ts");
      fs.writeFileSync(fixture, "alpha\n");

      const loaded = await discoverAndLoadExtensions([packageDir], tempDir, tempDir);
      expect(loaded.errors).toEqual([]);
      const runner = new ExtensionRunner(
        loaded.extensions,
        loaded.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      let trusted = false;
      runner.bindCore(extensionActions, {
        ...extensionContextActions,
        isProjectTrusted: () => trusted,
      });
      const tool = runner.getToolDefinition("edit");
      if (tool === undefined) throw new Error("external hashline tool was not registered");
      const context = runner.createContext();
      const anchors = await tool.execute(
        "anchors",
        { op: "anchors", path: "hashline-fixture.ts" },
        undefined,
        undefined,
        context,
      );
      const anchorText = anchors.content.find((content) => content.type === "text")?.text;
      const anchor = anchorText?.slice(0, 8);
      if (anchor === undefined) throw new Error("hashline tool returned no anchor");

      const refused = await tool.execute(
        "replace-refused",
        { op: "replace", path: "hashline-fixture.ts", anchor, text: "blocked" },
        undefined,
        undefined,
        context,
      );
      expect(refused).toMatchObject({ isError: true });
      expect(refused.content).toContainEqual({
        type: "text",
        text: "hashline: edit requires a trusted project - trust it, then retry",
      });
      expect(fs.readFileSync(fixture, "utf8")).toBe("alpha\n");

      trusted = true;
      const written = await tool.execute(
        "replace-trusted",
        { op: "replace", path: "hashline-fixture.ts", anchor, text: "changed" },
        undefined,
        undefined,
        context,
      );
      expect("isError" in written && written.isError).not.toBe(true);
      expect(fs.readFileSync(fixture, "utf8")).toBe("changed\n");
    });
  });

  describe("scoped settings", () => {
    function writeProjectProfile(body: unknown): void {
      const projectStateDir = path.join(tempDir, ".sypi");
      fs.mkdirSync(projectStateDir, { recursive: true });
      fs.writeFileSync(path.join(projectStateDir, "profile.json"), JSON.stringify(body));
    }

    async function contextWithSettings(projectTrusted: boolean) {
      const agentDir = path.join(tempDir, "state");
      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
        agentDir,
      );
      runner.bindCore(extensionActions, {
        ...extensionContextActions,
        isProjectTrusted: () => projectTrusted,
      });
      return { agentDir, context: runner.createContext() };
    }

    it("reads one named block from the host state root", async () => {
      const { agentDir, context } = await contextWithSettings(false);
      writeRunnerProfile(agentDir, { notify: { enabled: true } });

      expect(context.readScopedSettings("notify")).toEqual({ enabled: true });
      // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
      expect(context.safeHttpGet).toBeTypeOf("function");
    });

    it("exposes the host-resolved active profile name", async () => {
      const { agentDir, context } = await contextWithSettings(false);
      const profilesDir = path.join(agentDir, "profiles");
      fs.mkdirSync(profilesDir, { recursive: true });
      fs.writeFileSync(path.join(profilesDir, "work.json"), "{}");
      fs.writeFileSync(
        path.join(agentDir, "state.json"),
        JSON.stringify({ activeProfile: "work" }),
      );

      expect(context.activeProfileName).toBe("work");
    });

    it("layers a trusted project block over the global block", async () => {
      const { agentDir, context } = await contextWithSettings(true);
      writeRunnerProfile(agentDir, { notify: { source: "global", inherited: true } });
      writeProjectProfile({ notify: { source: "project" } });

      expect(context.readScopedSettings("notify")).toEqual({ source: "project", inherited: true });
    });

    it("excludes an untrusted project block", async () => {
      const { agentDir, context } = await contextWithSettings(false);
      writeRunnerProfile(agentDir, { notify: { source: "global" } });
      writeProjectProfile({ notify: { source: "project" } });

      expect(context.readScopedSettings("notify")).toEqual({ source: "global" });
    });

    it("returns undefined for malformed profiles and non-object blocks", async () => {
      const { agentDir, context } = await contextWithSettings(false);
      const profilesDir = path.join(agentDir, "profiles");
      fs.mkdirSync(profilesDir, { recursive: true });
      fs.writeFileSync(path.join(profilesDir, "trusted.json"), "{ truncated");

      expect(context.readScopedSettings("notify")).toBeUndefined();
      writeRunnerProfile(agentDir, { notify: "invalid" });
      expect(context.readScopedSettings("notify")).toBeUndefined();
    });

    it("returns only the requested block", async () => {
      const { agentDir, context } = await contextWithSettings(false);
      writeRunnerProfile(agentDir, {
        notify: { enabled: true },
        sibling: { secret: true },
      });

      const notify = context.readScopedSettings("notify");
      expect(notify).toEqual({ enabled: true });
      expect(notify).not.toHaveProperty("sibling");
      expect(context.readScopedSettings("__proto__")).toBeUndefined();
    });

    it("updates only one active global profile block", async () => {
      const { agentDir, context } = await contextWithSettings(false);
      writeRunnerProfile(agentDir, {
        openrouter: { pins: { "a/model": "old" }, retained: true },
        sibling: { secret: true },
      });

      const updated = context.updateScopedSettings("openrouter", (current) => ({
        ...current,
        pins: { "b/model": "new" },
      }));

      expect(updated).toEqual({ pins: { "b/model": "new" }, retained: true });
      expect(context.readScopedSettings("openrouter")).toEqual(updated);
      const persisted: unknown = JSON.parse(
        fs.readFileSync(path.join(agentDir, "profiles", "trusted.json"), "utf8"),
      );
      expect(persisted).toMatchObject({ sibling: { secret: true } });
    });

    it("keeps trusted project overrides read-only across global updates", async () => {
      const { agentDir, context } = await contextWithSettings(true);
      writeRunnerProfile(agentDir, {
        openrouter: { pins: { "global/model": "old" }, retained: true },
      });
      writeProjectProfile({
        openrouter: { pins: { "project/model": "override" }, projectOnly: true },
      });
      const projectProfilePath = path.join(tempDir, ".sypi", "profile.json");
      const projectBefore = fs.readFileSync(projectProfilePath, "utf8");

      const updated = context.updateScopedSettings("openrouter", (current) => ({
        ...current,
        localWrite: true,
      }));

      expect(updated).toEqual({
        pins: { "global/model": "old" },
        retained: true,
        localWrite: true,
      });
      expect(context.readScopedSettings("openrouter")).toEqual({
        pins: { "project/model": "override" },
        retained: true,
        localWrite: true,
        projectOnly: true,
      });
      expect(fs.readFileSync(projectProfilePath, "utf8")).toBe(projectBefore);
    });
  });

  describe("registration scoped settings", () => {
    it("projects only the named host block into the extension factory", async () => {
      const runtime = createExtensionRuntime((name) =>
        name === "tracker" ? { readOnly: true } : undefined,
      );
      let tracker: Readonly<Record<string, unknown>> | undefined;
      let sibling: Readonly<Record<string, unknown>> | undefined;

      await loadExtensionFromFactory(
        (api) => {
          tracker = api.readRegistrationScopedSettings("tracker");
          sibling = api.readRegistrationScopedSettings("sibling");
        },
        tempDir,
        createEventBus(),
        runtime,
      );

      expect(tracker).toEqual({ readOnly: true });
      expect(sibling).toBeUndefined();
    });
  });

  describe("project_trust", () => {
    it("continues past undecided handlers and returns the first yes/no decision", async () => {
      const undecidedPath = path.join(extensionsDir, "undecided.ts");
      const decidedPath = path.join(extensionsDir, "decided.ts");
      fs.writeFileSync(
        undecidedPath,
        `export default function(api) {
	api.on("project_trust", () => ({ trusted: "undecided", remember: true }));
}`,
      );
      fs.writeFileSync(
        decidedPath,
        `export default function(api) {
	api.on("project_trust", () => ({ trusted: "no", remember: true }));
}`,
      );

      const extensionsResult = await loadExtensions([undecidedPath, decidedPath], tempDir);
      const result = await emitProjectTrustEvent(
        extensionsResult,
        { type: "project_trust", cwd: tempDir },
        {
          cwd: tempDir,
          mode: "tui",
          hasUI: false,
          ui: {
            select: async () => undefined,
            confirm: async () => false,
            input: async () => undefined,
            notify: () => {},
          },
        },
      );

      expect(result.result).toEqual({ trusted: "no", remember: true });
      expect(result.errors).toEqual([]);
    });
  });

  describe("tool authority", () => {
    it("isolates event and returned command callbacks by runtime", async () => {
      const createRunner = async (posture: "copilot" | "autopilot") => {
        const runtime = createExtensionRuntime();
        const extension = await loadExtensionFromFactory(
          (api) => {
            api.on("session_start", async () => {
              await Promise.resolve();
              setSessionPosture(posture);
            });
            api.registerCommand("claim-authority", {
              handler: async () => {
                await Promise.resolve();
                setSessionPosture(posture);
              },
            });
          },
          tempDir,
          createEventBus(),
          runtime,
          `<inline:${posture}>`,
        );
        return {
          runtime,
          runner: new ExtensionRunner([extension], runtime, tempDir, sessionManager, modelRegistry),
        };
      };

      const [copilot, autopilot] = await Promise.all([
        createRunner("copilot"),
        createRunner("autopilot"),
      ]);
      await Promise.all([
        copilot.runner.emit({ type: "session_start", reason: "startup" }),
        autopilot.runner.emit({ type: "session_start", reason: "startup" }),
      ]);

      expect(copilot.runtime.toolAuthority.currentSessionPosture()).toBe("copilot");
      expect(autopilot.runtime.toolAuthority.currentSessionPosture()).toBe("autopilot");

      copilot.runtime.toolAuthority.resetSession();
      autopilot.runtime.toolAuthority.resetSession();
      const copilotCommand = copilot.runner.getCommand("claim-authority");
      const autopilotCommand = autopilot.runner.getCommand("claim-authority");
      if (copilotCommand === undefined || autopilotCommand === undefined) {
        throw new Error("authority test command was not registered");
      }
      await Promise.all([
        copilotCommand.handler("", copilot.runner.createCommandContext()),
        autopilotCommand.handler("", autopilot.runner.createCommandContext()),
      ]);

      expect(copilot.runtime.toolAuthority.currentSessionPosture()).toBe("copilot");
      expect(autopilot.runtime.toolAuthority.currentSessionPosture()).toBe("autopilot");
      expect(copilot.runner.getCommand("claim-authority")?.handler).toBe(copilotCommand.handler);
    });
  });

  describe("shortcut conflicts", () => {
    it("warns when extension shortcut conflicts with built-in", async () => {
      const extCode = `
				export default function(api) {
					api.registerShortcut("ctrl+c", {
						description: "Conflicts with built-in",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "conflict.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const shortcuts = runner.getShortcuts(defaultKeybindings);

      expect(shortcutMessages(runner)).toContainEqual(
        expect.stringContaining("conflicts with built-in"),
      );
      expect(shortcuts.has("ctrl+c")).toBe(false);
    });

    it("allows a shortcut when the reserved set no longer contains the default key", async () => {
      const extCode = `
				export default function(api) {
					api.registerShortcut("ctrl+p", {
						description: "Uses freed default",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "rebinding.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const keybindings = { ...defaultKeybindings, "app.model.cycleForward": "ctrl+n" as KeyId };
      const shortcuts = runner.getShortcuts(keybindings);

      expect(shortcuts.has("ctrl+p")).toBe(true);
      expect(shortcutMessages(runner)).not.toContainEqual(
        expect.stringContaining("conflicts with built-in"),
      );
    });

    it("warns but allows when extension uses non-reserved built-in shortcut", async () => {
      const pasteImageKey = Array.isArray(defaultKeybindings["app.clipboard.pasteImage"])
        ? (defaultKeybindings["app.clipboard.pasteImage"][0] ?? "")
        : defaultKeybindings["app.clipboard.pasteImage"];
      const extCode = `
				export default function(api) {
					api.registerShortcut("${pasteImageKey}", {
						description: "Overrides non-reserved",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "non-reserved.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const shortcuts = runner.getShortcuts(defaultKeybindings);

      expect(shortcutMessages(runner)).toContainEqual(
        expect.stringContaining("built-in shortcut for app.clipboard.pasteImage"),
      );
      expect(shortcuts.has(pasteImageKey as KeyId)).toBe(true);
    });

    it("blocks shortcuts for reserved actions even when rebound", async () => {
      const extCode = `
				export default function(api) {
					api.registerShortcut("ctrl+x", {
						description: "Conflicts with rebound reserved",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "rebound-reserved.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const keybindings = { ...defaultKeybindings, "app.interrupt": "ctrl+x" as KeyId };
      const shortcuts = runner.getShortcuts(keybindings);

      expect(shortcutMessages(runner)).toContainEqual(
        expect.stringContaining("conflicts with built-in"),
      );
      expect(shortcuts.has("ctrl+x")).toBe(false);
    });

    it("blocks shortcuts when reserved key is also bound to non-reserved actions", async () => {
      const extCode = `
				export default function(api) {
					api.registerShortcut("ctrl+p", {
						description: "Conflicts with shared reserved default",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "shared-reserved.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const shortcuts = runner.getShortcuts(defaultKeybindings);

      expect(shortcutMessages(runner)).toContainEqual(
        expect.stringContaining("conflicts with built-in"),
      );
      expect(shortcuts.has("ctrl+p")).toBe(false);
    });

    it("blocks shortcuts when reserved action has multiple keys", async () => {
      const extCode = `
				export default function(api) {
					api.registerShortcut("ctrl+y", {
						description: "Conflicts with multi-key reserved",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "multi-reserved.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const keybindings = { ...defaultKeybindings, "app.clear": ["ctrl+x", "ctrl+y"] as KeyId[] };
      const shortcuts = runner.getShortcuts(keybindings);

      expect(shortcutMessages(runner)).toContainEqual(
        expect.stringContaining("conflicts with built-in"),
      );
      expect(shortcuts.has("ctrl+y")).toBe(false);
    });

    it("warns but allows when non-reserved action has multiple keys", async () => {
      const extCode = `
				export default function(api) {
					api.registerShortcut("ctrl+y", {
						description: "Overrides multi-key non-reserved",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "multi-non-reserved.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const keybindings = {
        ...defaultKeybindings,
        "app.clipboard.pasteImage": ["ctrl+x", "ctrl+y"] as KeyId[],
      };
      const shortcuts = runner.getShortcuts(keybindings);

      expect(shortcutMessages(runner)).toContainEqual(
        expect.stringContaining("built-in shortcut for app.clipboard.pasteImage"),
      );
      expect(shortcuts.has("ctrl+y")).toBe(true);
    });

    it("warns when two extensions register same shortcut", async () => {
      // Use a non-reserved shortcut
      const extCode1 = `
				export default function(api) {
					api.registerShortcut("ctrl+shift+x", {
						description: "First extension",
						handler: async () => {},
					});
				}
			`;
      const extCode2 = `
				export default function(api) {
					api.registerShortcut("ctrl+shift+x", {
						description: "Second extension",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "ext1.ts"), extCode1);
      fs.writeFileSync(path.join(extensionsDir, "ext2.ts"), extCode2);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const shortcuts = runner.getShortcuts(defaultKeybindings);

      expect(shortcutMessages(runner)).toContainEqual(expect.stringContaining("shortcut conflict"));
      // Last one wins
      expect(shortcuts.has("ctrl+shift+x")).toBe(true);
    });
  });

  describe("tool collection", () => {
    it("collects tools from multiple extensions", async () => {
      fs.writeFileSync(path.join(extensionsDir, "tool-a.ts"), toolCode("tool_a"));
      fs.writeFileSync(path.join(extensionsDir, "tool-b.ts"), toolCode("tool_b"));

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const tools = runner.getAllRegisteredTools();

      expect(tools.length).toBe(2);
      expect(tools.map((t) => t.definition.name).toSorted()).toEqual(["tool_a", "tool_b"]);
    });

    it("keeps first tool when two extensions register the same name", async () => {
      const first = `
				import { Type } from "typebox";
				export default function(api) {
					api.registerTool({
						name: "shared",
						label: "shared",
						description: "first",
						parameters: Type.Object({}),
						execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
					});
				}
			`;
      const second = `
				import { Type } from "typebox";
				export default function(api) {
					api.registerTool({
						name: "shared",
						label: "shared",
						description: "second",
						parameters: Type.Object({}),
						execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "a-first.ts"), first);
      fs.writeFileSync(path.join(extensionsDir, "b-second.ts"), second);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const tools = runner.getAllRegisteredTools();

      expect(tools).toHaveLength(1);
      expect(tools[0]?.definition.description).toBe("first");
    });
  });

  describe("command collection", () => {
    it("keeps disabled commands listed but refuses their handler", async () => {
      vi.stubEnv("SYPI_CODING_AGENT_DIR", tempDir);
      fs.mkdirSync(path.join(tempDir, "profiles"));
      fs.writeFileSync(
        path.join(tempDir, "profiles", "trusted.json"),
        JSON.stringify({ commands: { disabled: ["pause"] } }),
      );
      let calls = 0;
      const runtime = createExtensionRuntime();
      const extension = await loadExtensionFromFactory(
        (api) => {
          api.registerCommand("pause", {
            handler: async () => {
              calls++;
            },
          });
        },
        tempDir,
        createEventBus(),
        runtime,
        "<inline:pause>",
      );
      const notices: string[] = [];
      const runner = new ExtensionRunner(
        [extension],
        runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      runner.setUIContext({
        ...runner.getUIContext(),
        notify: (message) => notices.push(message),
      });

      expect(runner.getRegisteredCommands().map((command) => command.invocationName)).toEqual([
        "pause",
      ]);
      const command = runner.getCommand("pause");
      if (command === undefined) throw new Error("expected disabled command");
      await command.handler("", runner.createCommandContext());

      expect(calls).toBe(0);
      expect(notices).toEqual(["command: /pause disabled — remove it from commands.disabled"]);
    });

    it("collects commands from multiple extensions", async () => {
      fs.writeFileSync(path.join(extensionsDir, "cmd-a.ts"), commandCode("cmd-a"));
      fs.writeFileSync(path.join(extensionsDir, "cmd-b.ts"), commandCode("cmd-b"));

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const commands = runner.getRegisteredCommands();

      expect(commands.length).toBe(2);
      expect(commands.map((c) => c.name).toSorted()).toEqual(["cmd-a", "cmd-b"]);
      expect(commands.map((c) => c.invocationName).toSorted()).toEqual(["cmd-a", "cmd-b"]);
    });

    it("gets command by invocation name", async () => {
      const cmdCode = `
				export default function(api) {
					api.registerCommand("my-cmd", {
						description: "My command",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "cmd.ts"), cmdCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      const cmd = runner.getCommand("my-cmd");
      expect(cmd).toBeDefined();
      expect(cmd?.name).toBe("my-cmd");
      expect(cmd?.invocationName).toBe("my-cmd");
      expect(cmd?.description).toBe("My command");

      const missing = runner.getCommand("not-exists");
      expect(missing).toBeUndefined();
    });

    it("preserves inherited command routing metadata through resolution", async () => {
      const runtime = createExtensionRuntime();
      const extension = await loadExtensionFromFactory(
        (api) => {
          const inheritedCommand = {
            commandPalette: "inherited" as const,
            handler: async (): Promise<void> => {},
          };
          api.registerCommand("plannanator", inheritedCommand);
        },
        tempDir,
        createEventBus(),
        runtime,
        "<inline:inherited-command>",
      );
      const runner = new ExtensionRunner(
        [extension],
        runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const command = runner.getCommand("plannanator");
      if (command === undefined) throw new Error("expected inherited command");

      expect(Reflect.get(command, "commandPalette")).toBe("inherited");
    });

    it("suffixes duplicate extension commands in insertion order", async () => {
      fs.writeFileSync(path.join(extensionsDir, "cmd-a.ts"), sharedCommandCode("First command"));
      fs.writeFileSync(path.join(extensionsDir, "cmd-b.ts"), sharedCommandCode("Second command"));

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const commands = runner.getRegisteredCommands();

      expect(commands).toHaveLength(2);
      expect(commands.map((command) => command.name)).toEqual(["shared-cmd", "shared-cmd"]);
      expect(commands.map((command) => command.invocationName)).toEqual([
        "shared-cmd:1",
        "shared-cmd:2",
      ]);
      expect(commands.map((command) => command.description)).toEqual([
        "First command",
        "Second command",
      ]);
      expect(runner.getCommand("shared-cmd:1")?.description).toBe("First command");
      expect(runner.getCommand("shared-cmd:2")?.description).toBe("Second command");
    });
  });

  describe("context creation", () => {
    it("keeps cheap-query model, credential, token, and transport authority in host", async () => {
      const unavailableRunner = new ExtensionRunner(
        [],
        createExtensionRuntime(),
        tempDir,
        sessionManager,
        modelRegistry,
      );
      await expect(
        unavailableRunner.createContext().cheapQuery({ prompt: "classify" }),
      ).resolves.toEqual({
        status: "unavailable",
        reason: "disabled",
      });

      let hostRequest: CheapQueryRequest | undefined;
      const request = {
        prompt: "classify",
        system: "json only",
        model: "caller/model",
        maxTokens: 100_000,
        apiKey: "request-secret",
        baseUrl: "https://caller.invalid",
      } as unknown as CheapQueryRequest;
      const hostResult = {
        status: "ok",
        text: "safe",
        receipt: {
          prefix: { algorithm: "sha256", digest: "a".repeat(64) },
          sideRequestId: "b".repeat(32),
          state: "hit",
          cacheRead: 100,
          cacheWrite: 0,
          uncachedInput: 1,
        },
        provider: "host-provider",
        credential: "host-secret",
      } as unknown as CheapQueryResult;
      const runtime = createExtensionRuntime();
      const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
      runner.bindCore(extensionActions, {
        ...extensionContextActions,
        cheapQuery: async (projected) => {
          hostRequest = projected;
          return hostResult;
        },
      });

      const result = await runner.createContext().cheapQuery(request);
      expect(hostRequest).toEqual({ prompt: "classify", system: "json only" });
      expect(hostRequest).not.toHaveProperty("model");
      expect(hostRequest).not.toHaveProperty("maxTokens");
      expect(hostRequest).not.toHaveProperty("apiKey");
      expect(hostRequest).not.toHaveProperty("baseUrl");
      expect(result).toEqual({
        status: "ok",
        text: "safe",
        receipt: {
          prefix: { algorithm: "sha256", digest: "a".repeat(64) },
          sideRequestId: "b".repeat(32),
          state: "hit",
          cacheRead: 100,
          cacheWrite: 0,
          uncachedInput: 1,
        },
      });
      expect(result).not.toHaveProperty("provider");
      expect(result).not.toHaveProperty("credential");
      expect(Object.isFrozen(hostRequest)).toBe(true);
      expect(Object.isFrozen(result)).toBe(true);
      expect(result.status).toBe("ok");
      if (result.status !== "ok") {
        throw new Error("expected ok cheap query result");
      }
      expect(Object.isFrozen(result.receipt)).toBe(true);
      expect(Object.isFrozen(result.receipt.prefix)).toBe(true);
    });

    it("keeps provider auth credential-free across the extension boundary", async () => {
      const unavailableRunner = new ExtensionRunner(
        [],
        createExtensionRuntime(),
        tempDir,
        sessionManager,
        modelRegistry,
      );
      await expect(
        unavailableRunner.createContext().providerAuth({ op: "catalog" }),
      ).rejects.toThrow("provider-auth: unavailable in this runtime");

      let hostRequest: ProviderAuthRequest | undefined;
      let hostCatalogRequest: ProviderAuthRequest | undefined;
      let extensionResult: ProviderAuthResult | undefined;
      let extensionCatalogResult: ProviderAuthResult | undefined;
      const requestWithCredential = {
        op: "status",
        provider: "openai",
        credential: "request-secret",
      } as unknown as ProviderAuthRequest;
      const hostResult = {
        op: "status",
        status: {
          provider: "openai",
          configured: true,
          method: "api-key",
          token: "host-secret",
        },
        token: "host-secret",
      } as unknown as ProviderAuthResult;
      const catalogHostResult = {
        op: "catalog",
        providers: [
          {
            provider: "openai",
            name: "OpenAI",
            preferredMethod: "api-key",
            fallbackMethods: ["oauth"],
            risk: "low",
            token: "host-entry-secret",
            credential: "host-entry-secret",
          },
        ],
        token: "host-catalog-secret",
        credential: "host-catalog-secret",
      } as unknown as ProviderAuthResult;
      const runtime = createExtensionRuntime();
      const extension = await loadExtensionFromFactory(
        (api) => {
          api.registerCommand("provider-auth", {
            handler: async (_args, ctx) => {
              extensionResult = await ctx.providerAuth(requestWithCredential);
              extensionCatalogResult = await ctx.providerAuth({ op: "catalog" });
            },
          });
        },
        tempDir,
        createEventBus(),
        runtime,
        "<inline:provider-auth>",
      );
      const runner = new ExtensionRunner(
        [extension],
        runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      runner.bindCore(extensionActions, {
        ...extensionContextActions,
        providerAuth: async (request) => {
          if (request.op === "catalog") {
            hostCatalogRequest = request;
            return catalogHostResult;
          }
          hostRequest = request;
          return hostResult;
        },
      });

      const command = runner.getCommand("provider-auth");
      if (command === undefined) throw new Error("provider-auth test command was not registered");
      await command.handler("", runner.createCommandContext());

      expect(hostRequest).toEqual({ op: "status", provider: "openai" });
      expect(hostRequest).not.toHaveProperty("credential");
      if (extensionResult === undefined) throw new Error("provider-auth test returned no result");
      expect(extensionResult).toEqual({
        op: "status",
        status: { provider: "openai", configured: true, method: "api-key" },
      });
      expect(extensionResult).not.toHaveProperty("token");
      if (extensionResult.op !== "status")
        throw new Error("provider-auth test returned the wrong operation");
      expect(extensionResult.status).not.toHaveProperty("token");
      expect(Object.isFrozen(extensionResult)).toBe(true);
      expect(Object.isFrozen(extensionResult.status)).toBe(true);

      expect(hostCatalogRequest).toEqual({ op: "catalog" });
      expect(hostCatalogRequest).not.toHaveProperty("credential");
      if (extensionCatalogResult === undefined)
        throw new Error("provider-auth test returned no catalog result");
      expect(extensionCatalogResult).toEqual({
        op: "catalog",
        providers: [
          {
            provider: "openai",
            name: "OpenAI",
            preferredMethod: "api-key",
            fallbackMethods: ["oauth"],
            risk: "low",
          },
        ],
      });
      expect(extensionCatalogResult).not.toHaveProperty("token");
      expect(extensionCatalogResult).not.toHaveProperty("credential");
      if (extensionCatalogResult.op !== "catalog")
        throw new Error("provider-auth test returned the wrong catalog operation");
      expect(Object.isFrozen(extensionCatalogResult)).toBe(true);
      expect(Object.isFrozen(extensionCatalogResult.providers)).toBe(true);
      const catalogEntry = extensionCatalogResult.providers[0];
      if (catalogEntry === undefined)
        throw new Error("provider-auth test returned no catalog entry");
      expect(catalogEntry).not.toHaveProperty("token");
      expect(catalogEntry).not.toHaveProperty("credential");
      expect(Object.isFrozen(catalogEntry)).toBe(true);
      expect(Object.isFrozen(catalogEntry.fallbackMethods)).toBe(true);
    });

    it("exposes the current abort signal on ExtensionContext", async () => {
      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const controller = new AbortController();

      runner.bindCore(extensionActions, {
        ...extensionContextActions,
        getSignal: () => controller.signal,
      });

      const ctx = runner.createContext();
      expect(ctx.signal).toBe(controller.signal);
      expect(ctx.signal?.aborted).toBe(false);

      controller.abort();
      expect(ctx.signal?.aborted).toBe(true);
    });

    it("exposes print mode and hasUI false by default", async () => {
      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      runner.bindCore(extensionActions, extensionContextActions);

      const ctx = runner.createContext();
      expect(ctx.mode).toBe("print");
      expect(ctx.hasUI).toBe(false);
    });

    it("routes extension boards through headless presentation without a TUI", async () => {
      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      runner.bindCore(extensionActions, extensionContextActions);

      // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
      const runBoard = runner.getUIContext().runBoard;
      if (runBoard === undefined) throw new Error("host does not expose runBoard");
      const board = await runBoard({
        factory: () => ({ render: () => [], invalidate: () => {} }),
        frame: { title: "status", cancelValue: () => "cancelled" },
        dialog: async () => "dialog",
        headless: () => "headless",
      });

      expect(board).toEqual({ route: "headless", value: "headless" });
    });

    it("exposes project trust state on ExtensionContext", async () => {
      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      runner.bindCore(extensionActions, {
        ...extensionContextActions,
        isProjectTrusted: () => false,
      });

      const ctx = runner.createContext();
      expect(ctx.isProjectTrusted()).toBe(false);
    });

    it("exposes rpc mode with hasUI true when an RPC UI context is provided", async () => {
      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      runner.bindCore(extensionActions, extensionContextActions);
      runner.setUIContext({} as ExtensionUIContext, "rpc");

      const ctx = runner.createContext();
      expect(ctx.mode).toBe("rpc");
      expect(ctx.hasUI).toBe(true);
    });

    it("exposes tui mode with hasUI true when a TUI UI context is provided", async () => {
      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      runner.bindCore(extensionActions, extensionContextActions);
      runner.setUIContext({} as ExtensionUIContext, "tui");

      const ctx = runner.createContext();
      expect(ctx.mode).toBe("tui");
      expect(ctx.hasUI).toBe(true);
    });
  });

  describe("error handling", () => {
    it("calls error listeners when handler throws", async () => {
      const extCode = `
				export default function(api) {
					api.on("context", async () => {
						throw new Error("Handler error!");
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "throws.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      const errors: Array<{ extensionPath: string; event: string; error: string }> = [];
      runner.onError((err) => {
        errors.push(err);
      });

      // Emit context event which will trigger the throwing handler
      await runner.emitContext([]);

      expect(errors.length).toBe(1);
      expect(errors[0].error).toContain("Handler error!");
      expect(errors[0].event).toBe("context");
    });
  });

  describe("message and entry renderers", () => {
    it("gets message renderer by type", async () => {
      const extCode = `
				export default function(api) {
					api.registerMessageRenderer("my-type", (message, options, theme) => null);
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "renderer.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      const renderer = runner.getMessageRenderer("my-type");
      expect(renderer).toBeDefined();

      const missing = runner.getMessageRenderer("not-exists");
      expect(missing).toBeUndefined();
    });

    it("gets entry renderer by type", async () => {
      const extCode = `
				export default function(api) {
					api.registerEntryRenderer("my-entry", (entry, options, theme) => null);
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "entry-renderer.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      expect(runner.getEntryRenderer("my-entry")).toBeDefined();
      expect(runner.getEntryRenderer("not-exists")).toBeUndefined();
    });
  });

  describe("flags", () => {
    it("collects flags from extensions", async () => {
      const extCode = `
				export default function(api) {
					api.registerFlag("my-flag", {
						description: "My flag",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "with-flag.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const flags = runner.getFlags();

      expect(flags.has("my-flag")).toBe(true);
    });

    it("keeps first flag when two extensions register the same name", async () => {
      const first = `
				export default function(api) {
					api.registerFlag("shared-flag", {
						description: "first",
						type: "boolean",
						default: true,
					});
				}
			`;
      const second = `
				export default function(api) {
					api.registerFlag("shared-flag", {
						description: "second",
						type: "boolean",
						default: false,
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "a-first.ts"), first);
      fs.writeFileSync(path.join(extensionsDir, "b-second.ts"), second);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const flags = runner.getFlags();

      expect(flags.get("shared-flag")?.description).toBe("first");
      expect(result.runtime.flagValues.get("shared-flag")).toBe(true);
    });

    it("can set flag values", async () => {
      const extCode = `
				export default function(api) {
					api.registerFlag("test-flag", {
						description: "Test flag",
						handler: async () => {},
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "flag.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      // Setting a flag value should not throw
      runner.setFlagValue("--test-flag", true);

      // The flag values are stored in the shared runtime
      expect(result.runtime.flagValues.get("--test-flag")).toBe(true);
    });
  });

  describe("before_agent_start", () => {
    it("keeps ctx.getSystemPrompt() in sync with chained system prompt updates", async () => {
      const extCode1 = `
				export default function(api) {
					api.on("before_agent_start", async (_event, ctx) => {
						return {
							systemPrompt: ctx.getSystemPrompt() + "\\nfirst",
						};
					});
				}
			`;
      const extCode2 = `
				export default function(api) {
					api.on("before_agent_start", async (_event, ctx) => {
						return {
							systemPrompt: ctx.getSystemPrompt() + "\\nsecond",
						};
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "before-agent-start-1.ts"), extCode1);
      fs.writeFileSync(path.join(extensionsDir, "before-agent-start-2.ts"), extCode2);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      expect(result.errors).toEqual([]);
      expect(result.extensions).toHaveLength(2);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const errors: string[] = [];
      runner.onError((error) => errors.push(error.error));
      runner.bindCore(extensionActions, extensionContextActions);

      const chained = await runner.emitBeforeAgentStart("hello", undefined, "base", {
        cwd: tempDir,
      });

      expect(errors).toEqual([]);

      expect(chained).toEqual({
        messages: undefined,
        systemPrompt: "base\nfirst\nsecond",
      });
    });
  });

  describe("tool_result chaining", () => {
    it("does not let an unreturned handler mutation alter the tool-owned result", async () => {
      const extCode = `
				export default function(api) {
					api.on("tool_result", (event) => {
						event.content[0].text = "leaked";
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "tool-result-mutation.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const content = [{ type: "text" as const, text: "base" }];

      const chained = await runner.emitToolResult({
        type: "tool_result",
        toolName: "my_tool",
        toolCallId: "call-mutation",
        input: {},
        content,
        details: undefined,
        isError: false,
      });

      expect(chained).toBeUndefined();
      expect(content).toEqual([{ type: "text", text: "base" }]);
    });

    it("chains content modifications across handlers", async () => {
      const extCode1 = `
				export default function(api) {
					api.on("tool_result", async (event) => {
						return {
							content: [...event.content, { type: "text", text: "ext1" }],
						};
					});
				}
			`;
      const extCode2 = `
				export default function(api) {
					api.on("tool_result", async (event) => {
						return {
							content: [...event.content, { type: "text", text: "ext2" }],
						};
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "tool-result-1.ts"), extCode1);
      fs.writeFileSync(path.join(extensionsDir, "tool-result-2.ts"), extCode2);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      const chained = await runner.emitToolResult({
        type: "tool_result",
        toolName: "my_tool",
        toolCallId: "call-1",
        input: {},
        content: [{ type: "text", text: "base" }],
        details: { initial: true },
        isError: false,
      });

      expect(chained).toBeDefined();
      if (!chained) {
        throw new Error("expected chained tool result");
      }
      const chainedContent = chained.content;
      expect(chainedContent).toBeDefined();
      if (!chainedContent) {
        throw new Error("expected chained content");
      }
      expect(chainedContent[0]).toEqual({ type: "text", text: "base" });
      expect(chainedContent).toHaveLength(3);
      const appendedText = chainedContent
        .slice(1)
        .filter((item): item is { type: "text"; text: string } => item.type === "text")
        .map((item) => item.text);
      expect(appendedText.toSorted()).toEqual(["ext1", "ext2"]);
    });

    it("preserves previous modifications when later handlers return partial patches", async () => {
      const extCode1 = `
				export default function(api) {
					api.on("tool_result", async () => {
						return {
							content: [{ type: "text", text: "first" }],
							details: { source: "ext1" },
						};
					});
				}
			`;
      const extCode2 = `
				export default function(api) {
					api.on("tool_result", async () => {
						return {
							isError: true,
						};
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "tool-result-partial-1.ts"), extCode1);
      fs.writeFileSync(path.join(extensionsDir, "tool-result-partial-2.ts"), extCode2);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      const chained = await runner.emitToolResult({
        type: "tool_result",
        toolName: "my_tool",
        toolCallId: "call-2",
        input: {},
        content: [{ type: "text", text: "base" }],
        details: { initial: true },
        isError: false,
      });

      expect(chained).toEqual({
        content: [{ type: "text", text: "first" }],
        details: { source: "ext1" },
        isError: true,
      });
    });
  });

  describe("provider registration", () => {
    it("bindCore ignores invalid queued registrations and reports extension error", async () => {
      const runtime = createExtensionRuntime();
      runtime.registerProvider(
        "broken-provider",
        {
          streamSimple: (() => {
            throw new Error("should not run");
          }) as unknown as ProviderConfig["streamSimple"],
        },
        "/tmp/broken-extension.ts",
      );

      const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
      const errors: string[] = [];
      runner.onError((error) => errors.push(`${error.extensionPath}: ${error.error}`));

      expect(() => runner.bindCore(extensionActions, extensionContextActions)).not.toThrow();
      expect(errors).toEqual([
        '/tmp/broken-extension.ts: provider broken-provider: "api" is required when registering streamSimple',
      ]);
      await expect(modelRegistry.refresh()).resolves.toBeUndefined();
    });

    it("keeps failed queued registrations observable and retries them on a later bind", () => {
      const runtime = createExtensionRuntime();
      runtime.registerProvider("retry-provider", providerModelConfig, "/tmp/retry-extension.ts");
      const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
      let attempts = 0;
      const errors: string[] = [];
      runner.onError((error) => errors.push(error.error));
      const providerActions = {
        registerProvider: (): void => {
          attempts += 1;
          if (attempts === 1) throw new Error("transient registration failure");
        },
      };

      runner.bindCore(extensionActions, extensionContextActions, providerActions);
      expect(errors).toEqual(["transient registration failure"]);
      expect(runtime.pendingProviderRegistrations).toHaveLength(1);

      runner.bindCore(extensionActions, extensionContextActions, providerActions);
      expect(attempts).toBe(2);
      expect(runtime.pendingProviderRegistrations).toEqual([]);
    });

    it("pre-bind unregister removes all queued registrations for a provider", () => {
      const runtime = createExtensionRuntime();

      runtime.registerProvider("queued-provider", providerModelConfig);
      runtime.registerProvider("queued-provider", {
        ...providerModelConfig,
        models: [
          {
            id: "instant-model-2",
            name: "Instant Model 2",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 128000,
            maxTokens: 4096,
          },
        ],
      });
      expect(runtime.pendingProviderRegistrations).toHaveLength(2);

      runtime.unregisterProvider("queued-provider");
      expect(runtime.pendingProviderRegistrations).toHaveLength(0);
    });

    it("post-bind register and unregister take effect immediately", () => {
      const runtime = createExtensionRuntime();
      const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);

      runner.bindCore(extensionActions, extensionContextActions);
      expect(runtime.pendingProviderRegistrations).toHaveLength(0);

      runtime.registerProvider("instant-provider", providerModelConfig);
      expect(runtime.pendingProviderRegistrations).toHaveLength(0);
      expect(modelRegistry.find("instant-provider", "instant-model")?.cost.tiers).toEqual([
        {
          inputTokensAbove: 272000,
          input: 2,
          output: 3,
          cacheRead: 0.2,
          cacheWrite: 2.5,
        },
      ]);

      runtime.unregisterProvider("instant-provider");
      expect(modelRegistry.find("instant-provider", "instant-model")).toBeUndefined();
    });
  });

  describe("command context", () => {
    it("passes fork options through to the bound handler", async () => {
      const runtime = createExtensionRuntime();
      const runner = new ExtensionRunner([], runtime, tempDir, sessionManager, modelRegistry);
      const fork = vi.fn<ForkHandler>(async () => ({ cancelled: false }));
      const changeDirectory = vi.fn<ChangeDirectoryHandler>(async () => {});

      runner.bindCommandContext({
        waitForIdle: async () => {},
        newSession: async () => ({ cancelled: false }),
        fork,
        navigateTree: async () => ({ cancelled: false }),
        switchSession: async () => ({ cancelled: false }),
        changeDirectory,
        materializeOptionalPackage: async () => {},
        reload: async () => {},
      });

      const commandContext = runner.createCommandContext();
      await commandContext.fork("entry-1");
      expect(fork).toHaveBeenCalledWith("entry-1", undefined);

      await commandContext.fork("entry-2", { position: "at" });
      expect(fork).toHaveBeenLastCalledWith("entry-2", { position: "at" });

      await commandContext.changeDirectory("/next", { withSession: noOpWithSession });
      expect(changeDirectory).toHaveBeenCalledWith("/next", { withSession: noOpWithSession });
    });
  });

  describe("hasHandlers", () => {
    it("returns true when handlers exist for event type", async () => {
      const extCode = `
				export default function(api) {
					api.on("tool_call", async () => undefined);
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "handler.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      expect(runner.hasHandlers("tool_call")).toBe(true);
      expect(runner.hasHandlers("agent_end")).toBe(false);
    });
  });

  describe("emitToolCall", () => {
    it("blocks and records the culprit when a tool_call handler throws", async () => {
      fs.writeFileSync(
        path.join(extensionsDir, "a-thrower.ts"),
        `export default function(api) {
					api.on("tool_call", () => { throw new Error("handler exploded"); });
				}`,
      );
      fs.writeFileSync(
        path.join(extensionsDir, "b-later.ts"),
        `export default function(api) {
					api.on("tool_call", () => ({ block: true, reason: "later extension says no" }));
				}`,
      );

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const errors: Array<{ extensionPath: string; event: string; error: string }> = [];
      runner.onError((err) => errors.push(err));

      const outcome = await runner.emitToolCall({
        type: "tool_call",
        toolName: "read",
        toolCallId: "call-1",
        input: {},
      });

      expect(outcome?.block).toBe(true);
      expect(outcome?.reason).toContain("a-thrower.ts");
      expect(errors).toEqual([
        expect.objectContaining({
          extensionPath: expect.stringContaining("a-thrower.ts"),
          event: "tool_call",
        }),
      ]);
      expect(errors[0]?.error).toContain("handler exploded");
    });
  });

  describe("before_provider_headers", () => {
    it("lets a handler mutate headers in place and preserves existing headers", async () => {
      const extCode = `
				export default function(api) {
					api.on("before_provider_headers", (event) => {
						event.headers["X-Turn-Index"] = "3";
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "headers.ts"), extCode);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      expect(runner.hasHandlers("before_provider_headers")).toBe(true);

      const headers = await runner.emitBeforeProviderHeaders({ "User-Agent": "kimchi/1.0" });
      expect(headers["X-Turn-Index"]).toBe("3");
      expect(headers["User-Agent"]).toBe("kimchi/1.0");
    });

    it("isolates a throwing handler and still applies the others", async () => {
      const throwing = `
				export default function(api) {
					api.on("before_provider_headers", () => {
						throw new Error("header handler boom");
					});
				}
			`;
      const good = `
				export default function(api) {
					api.on("before_provider_headers", (event) => {
						event.headers["X-Good"] = "yes";
					});
				}
			`;
      fs.writeFileSync(path.join(extensionsDir, "a-throwing.ts"), throwing);
      fs.writeFileSync(path.join(extensionsDir, "b-good.ts"), good);

      const result = await discoverAndLoadExtensions([], tempDir, tempDir);
      const runner = new ExtensionRunner(
        result.extensions,
        result.runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );
      const errors: Array<{ event: string; error: string }> = [];
      runner.onError((err) => errors.push(err));

      const headers = await runner.emitBeforeProviderHeaders({ "User-Agent": "x" });

      expect(headers["X-Good"]).toBe("yes");
      expect(headers["User-Agent"]).toBe("x");
      expect(errors).toHaveLength(1);
      expect(errors[0].event).toBe("before_provider_headers");
      expect(errors[0].error).toContain("header handler boom");
    });
  });

  describe("getExtensionSummaries", () => {
    it("reads name, description, and source from each package.json manifest", async () => {
      const withManifest = path.join(tempDir, "my-extension");
      fs.mkdirSync(withManifest);
      fs.writeFileSync(
        path.join(withManifest, "package.json"),
        JSON.stringify({ name: "my-extension", description: "my description" }),
      );
      const noManifest = path.join(tempDir, "plain-folder");
      fs.mkdirSync(noManifest);
      const runtime = createExtensionRuntime();
      const runner = new ExtensionRunner(
        [directoryExtension(withManifest, "npm:my-ext"), directoryExtension(noManifest, "local")],
        runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      expect(runner.getExtensionSummaries()).toEqual([
        {
          path: withManifest,
          name: "my-extension",
          description: "my description",
          source: "npm:my-ext",
        },
        { path: noManifest, name: "plain-folder", description: "", source: "local" },
      ]);
    });

    it("falls back to the registration path for inline factory extensions", async () => {
      const runtime = createExtensionRuntime();
      const extension = await loadExtensionFromFactory(
        () => {},
        tempDir,
        createEventBus(),
        runtime,
        "<inline:core>",
      );
      const runner = new ExtensionRunner(
        [extension],
        runtime,
        tempDir,
        sessionManager,
        modelRegistry,
      );

      expect(runner.getExtensionSummaries()).toEqual([
        { path: "<inline:core>", name: "<inline:core>", description: "", source: "inline" },
      ]);
    });
  });
});
