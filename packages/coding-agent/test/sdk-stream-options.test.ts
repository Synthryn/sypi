import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
} from "@synthryn/sypi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ContextAppendAdmission } from "../src/core/context-append.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import type { ProviderAuthHost } from "../src/extension-api.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { type Settings, SettingsManager } from "../src/core/settings-manager.ts";

import {
  createInMemoryModelRegistry,
  createModelRegistry,
  getModelRuntime,
} from "./model-runtime-test-utils.ts";

function createModel(api: Api): Model<Api> {
  return {
    id: "capture-model",
    name: "Capture Model",
    api,
    provider: "capture-provider",
    baseUrl: "https://capture.invalid/v1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
    headers: { "x-model": "model" },
  };
}

function createDoneStream(api: Api) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api,
    provider: "capture-provider",
    model: "capture-model",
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
  stream.end(message);
  return stream;
}

describe("createAgentSession stream options", () => {
  let tempDir: string;
  let cwd: string;
  let agentDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-sdk-stream-options-"));
    cwd = join(tempDir, "project");
    agentDir = join(tempDir, "agent");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, "package.json"),
      JSON.stringify({ sypi: { extensionApi: ">=0.1", extensions: ["**/*.ts"] } }),
    );
  });

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  async function captureStreamOptions(
    api: Api,
    settings: Partial<Settings>,
    requestOptions: SimpleStreamOptions = {},
    extensionSource?: string,
  ): Promise<SimpleStreamOptions | undefined> {
    const model = createModel(api);
    const extensionPackages: string[] = [];
    if (extensionSource) {
      const extensionsDir = join(agentDir, "extensions");
      mkdirSync(extensionsDir, { recursive: true });
      writeFileSync(join(extensionsDir, "headers.ts"), extensionSource);
      extensionPackages.push(agentDir);
    }
    const settingsManager = SettingsManager.inMemory({
      ...settings,
      packages: [...(settings.packages ?? []), ...extensionPackages],
    });

    const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
    await authStorage.modify(model.provider, async () => ({
      type: "api_key",
      key: "test-api-key",
    }));
    const modelRegistry = await createModelRegistry(authStorage, join(agentDir, "models.json"));
    let capturedOptions: SimpleStreamOptions | undefined;

    modelRegistry.registerProvider(model.provider, {
      api,
      headers: { "x-provider": "provider" },
      streamSimple: (_model, _context, providerOptions) => {
        capturedOptions = providerOptions;
        return createDoneStream(api);
      },
    });

    const modelRuntime = getModelRuntime(modelRegistry);
    const sessionManager = SessionManager.inMemory(cwd);
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model,
      modelRuntime,
      settingsManager,
      sessionManager,
    });

    try {
      const stream = await session.agent.streamFunction(model, { messages: [] }, requestOptions);
      await stream.result();
      return capturedOptions;
    } finally {
      session.dispose();
      modelRegistry.unregisterProvider(model.provider);
    }
  }

  it("forwards httpIdleTimeoutMs as timeoutMs for OpenAI Codex", async () => {
    const options = await captureStreamOptions("openai-codex-responses", {
      httpIdleTimeoutMs: 1234,
    });

    expect(options?.timeoutMs).toBe(1234);
  });

  it("defaults timeoutMs from httpIdleTimeoutMs for all providers", async () => {
    const options = await captureStreamOptions("openai-completions", { httpIdleTimeoutMs: 1234 });

    expect(options?.timeoutMs).toBe(1234);
  });

  it("lets request timeoutMs override httpIdleTimeoutMs for OpenAI Codex", async () => {
    const options = await captureStreamOptions(
      "openai-codex-responses",
      { httpIdleTimeoutMs: 1234 },
      { timeoutMs: 0 },
    );

    expect(options?.timeoutMs).toBe(0);
  });

  it("forwards websocketConnectTimeoutMs from settings", async () => {
    const options = await captureStreamOptions("openai-codex-responses", {
      websocketConnectTimeoutMs: 1234,
    });

    expect(options?.websocketConnectTimeoutMs).toBe(1234);
  });

  it("lets request websocketConnectTimeoutMs override settings", async () => {
    const options = await captureStreamOptions(
      "openai-codex-responses",
      { websocketConnectTimeoutMs: 1234 },
      { websocketConnectTimeoutMs: 0 },
    );

    expect(options?.websocketConnectTimeoutMs).toBe(0);
  });

  it("forwards provider retry settings", async () => {
    const options = await captureStreamOptions("openai-completions", {
      retry: { provider: { maxRetries: 2, maxRetryDelayMs: 3000 } },
    });

    expect(options?.maxRetries).toBe(2);
    expect(options?.maxRetryDelayMs).toBe(3000);
  });

  it("runs before_provider_headers on assembled headers without forwarding the transform", async () => {
    const options = await captureStreamOptions(
      "openai-completions",
      {},
      { headers: { "x-explicit": "explicit" } },
      `export default function (api) {
				api.on("before_provider_headers", (event) => {
					event.headers["x-hook"] = [
						event.headers["x-provider"],
						event.headers["x-model"],
						event.headers["x-explicit"],
					].join(":");
				});
			}`,
    );

    expect(options?.headers).toMatchObject({
      "x-provider": "provider",
      "x-model": "model",
      "x-explicit": "explicit",
      "x-hook": "provider:model:explicit",
    });
    expect(options).not.toHaveProperty("transformHeaders");
  });

  it("keeps provider auth and context admission bound across extension reload", async () => {
    const extensionsDir = join(agentDir, "extensions");
    mkdirSync(extensionsDir, { recursive: true });
    writeFileSync(
      join(extensionsDir, "lifecycle.ts"),
      `export default function (api) {
	api.registerCommand("host-auth", {
		handler: async (_args, ctx) => { await ctx.providerAuth({ op: "catalog" }); },
	});
	api.on("context", () => ({ contextAppends: [{
		id: "extension-context", source: "extension", kind: "memory", required: false,
		value: 1, worstCaseTokens: 1,
		content: { role: "custom", customType: "extension-context", content: "added", display: false, timestamp: 2 },
	}] }));
}`,
    );

    const providerAuth = vi.fn<ProviderAuthHost>(async () => ({ op: "catalog", providers: [] }));
    const reserve = vi.fn<ContextAppendAdmission["reserve"]>(() => ({ reserved: true }));
    const commit = vi.fn<ContextAppendAdmission["commit"]>();
    const { session } = await createAgentSession({
      cwd,
      agentDir,
      settingsManager: SettingsManager.inMemory({ packages: [agentDir] }),
      modelRuntime: getModelRuntime(await createInMemoryModelRegistry(AuthStorage.inMemory())),
      providerAuth,
      contextAppendAdmission: { reserve, commit },
    });

    try {
      await session.prompt("/host-auth");
      const transformed = await session.agent.transformContext?.([
        { role: "user", content: "original", timestamp: 1 },
      ]);
      expect(transformed?.map((message) => message.role)).toEqual(["custom", "user"]);
      expect(reserve).toHaveBeenCalledTimes(1);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(commit.mock.calls[0]?.[0].content.role).toBe("custom");

      await session.reload();
      await session.prompt("/host-auth");
      await session.agent.transformContext?.([{ role: "user", content: "again", timestamp: 3 }]);
      expect(providerAuth).toHaveBeenCalledTimes(2);
      expect(reserve).toHaveBeenCalledTimes(2);
      expect(commit).toHaveBeenCalledTimes(2);
    } finally {
      session.dispose();
    }
  });
});
