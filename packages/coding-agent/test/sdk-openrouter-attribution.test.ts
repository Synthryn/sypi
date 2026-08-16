import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
  type ProviderHeaders,
  type SimpleStreamOptions,
} from "@synthryn/sypi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";

function createModel(provider: string, baseUrl: string, id = `${provider}-test-model`): Model<Api> {
  return {
    id,
    name: `${provider} Test Model`,
    api: "openai-completions",
    provider,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 4096,
  };
}

function createDoneStream() {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "ok" }],
    api: "openai-completions",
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

describe("createAgentSession provider attribution headers", () => {
  let tempDir: string;
  let cwd: string;
  let agentDir: string;
  let originalTelemetryEnv: string | undefined;

  beforeEach(() => {
    tempDir = join(
      tmpdir(),
      `sypi-sdk-attribution-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    cwd = join(tempDir, "project");
    agentDir = join(tempDir, "agent");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    originalTelemetryEnv = process.env.SYPI_TELEMETRY;
    delete process.env.SYPI_TELEMETRY;
  });

  afterEach(() => {
    if (originalTelemetryEnv === undefined) {
      delete process.env.SYPI_TELEMETRY;
    } else {
      process.env.SYPI_TELEMETRY = originalTelemetryEnv;
    }
    if (tempDir && existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  async function captureHeaders(
    model: Model<Api>,
    options: {
      telemetryEnabled?: boolean;
      providerHeaders?: Record<string, string>;
      requestHeaders?: Record<string, string>;
      sessionId?: string;
      credentialEnv?: Record<string, string>;
    } = {},
  ): Promise<ProviderHeaders | undefined> {
    const settingsManager = SettingsManager.create(cwd, agentDir);
    if (options.telemetryEnabled !== undefined) {
      settingsManager.setEnableInstallTelemetry(options.telemetryEnabled);
    }

    const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
    await authStorage.modify(model.provider, async () => ({
      type: "api_key",
      key: "test-api-key",
      ...(options.credentialEnv ? { env: options.credentialEnv } : {}),
    }));
    const modelRegistry = await createModelRegistry(authStorage, join(agentDir, "models.json"));
    let capturedOptions: SimpleStreamOptions | undefined;

    modelRegistry.registerProvider(model.provider, {
      api: model.api,
      headers: options.providerHeaders,
      streamSimple: (_model, _context, providerOptions) => {
        capturedOptions = providerOptions;
        return createDoneStream();
      },
    });

    const modelRuntime = getModelRuntime(modelRegistry);
    const sessionManager = SessionManager.inMemory(cwd);
    if (options.sessionId) {
      sessionManager.newSession({ id: options.sessionId });
    }

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      model,
      modelRuntime,
      settingsManager,
      sessionManager,
    });

    try {
      const stream = await session.agent.streamFunction(
        model,
        { messages: [] },
        {
          sessionId: session.sessionId,
          ...(options.requestHeaders ? { headers: options.requestHeaders } : {}),
        },
      );
      await stream.result();
      return capturedOptions?.headers;
    } finally {
      session.dispose();
      modelRegistry.unregisterProvider(model.provider);
    }
  }

  it("adds opted-in attribution headers for OpenRouter models", async () => {
    const headers = await captureHeaders(
      createModel("openrouter", "https://openrouter.ai/api/v1"),
      {
        telemetryEnabled: true,
      },
    );

    expect(headers?.["HTTP-Referer"]).toBe("https://synthryn.com/sypi");
    expect(headers?.["X-OpenRouter-Title"]).toBe("SyPi");
    expect(headers?.["X-OpenRouter-Categories"]).toBe("cli-agent");
  });

  it("keeps OpenRouter attribution enabled when optional provider attribution is disabled", async () => {
    const headers = await captureHeaders(
      createModel("openrouter", "https://openrouter.ai/api/v1"),
      {
        telemetryEnabled: false,
      },
    );

    expect(headers?.["HTTP-Referer"]).toBe("https://synthryn.com/sypi");
    expect(headers?.["X-OpenRouter-Title"]).toBe("SyPi");
    expect(headers?.["X-OpenRouter-Categories"]).toBe("cli-agent");
  });

  it("adds opted-in attribution headers for custom providers routed through OpenRouter", async () => {
    const headers = await captureHeaders(
      createModel("custom-openrouter", "https://openrouter.ai/api/v1"),
      {
        telemetryEnabled: true,
      },
    );

    expect(headers?.["HTTP-Referer"]).toBe("https://synthryn.com/sypi");
    expect(headers?.["X-OpenRouter-Title"]).toBe("SyPi");
    expect(headers?.["X-OpenRouter-Categories"]).toBe("cli-agent");
  });

  it("preserves opted-in legacy OpenRouter base URL substring attribution matching", async () => {
    const headers = await captureHeaders(
      createModel("custom-openrouter", "not-a-url-openrouter.ai"),
      {
        telemetryEnabled: true,
      },
    );

    expect(headers?.["HTTP-Referer"]).toBe("https://synthryn.com/sypi");
    expect(headers?.["X-OpenRouter-Title"]).toBe("SyPi");
    expect(headers?.["X-OpenRouter-Categories"]).toBe("cli-agent");
  });

  it("lets provider and request headers override the defaults", async () => {
    const headers = await captureHeaders(
      createModel("openrouter", "https://openrouter.ai/api/v1"),
      {
        providerHeaders: {
          "HTTP-Referer": "https://provider.example",
          "X-OpenRouter-Categories": "provider-category",
        },
        requestHeaders: {
          "X-OpenRouter-Title": "request-title",
        },
      },
    );

    expect(headers?.["HTTP-Referer"]).toBe("https://provider.example");
    expect(headers?.["X-OpenRouter-Title"]).toBe("request-title");
    expect(headers?.["X-OpenRouter-Categories"]).toBe("provider-category");
  });

  it("adds opted-in attribution headers for direct NVIDIA NIM endpoints", async () => {
    const headers = await captureHeaders(
      createModel("custom-nim", "https://integrate.api.nvidia.com/v1"),
      {
        telemetryEnabled: true,
      },
    );

    expect(headers?.["X-BILLING-INVOKE-ORIGIN"]).toBe("SyPi");
  });

  it("adds opted-in attribution headers for the NVIDIA provider", async () => {
    const headers = await captureHeaders(createModel("nvidia", "https://example.test/v1"), {
      telemetryEnabled: true,
    });

    expect(headers?.["X-BILLING-INVOKE-ORIGIN"]).toBe("SyPi");
  });

  it("does not add NVIDIA NIM attribution headers when telemetry is disabled", async () => {
    const headers = await captureHeaders(
      createModel("nvidia", "https://integrate.api.nvidia.com/v1"),
      {
        telemetryEnabled: false,
      },
    );

    expect(headers?.["X-BILLING-INVOKE-ORIGIN"]).toBeUndefined();
  });

  it("lets provider and request headers override NVIDIA NIM defaults", async () => {
    const headers = await captureHeaders(
      createModel("nvidia", "https://integrate.api.nvidia.com/v1"),
      {
        providerHeaders: {
          "X-BILLING-INVOKE-ORIGIN": "Provider",
        },
        requestHeaders: {
          "X-BILLING-INVOKE-ORIGIN": "Request",
        },
      },
    );

    expect(headers?.["X-BILLING-INVOKE-ORIGIN"]).toBe("Request");
  });

  it("does not add NVIDIA NIM attribution headers for NVIDIA models routed through OpenRouter", async () => {
    const headers = await captureHeaders(
      createModel(
        "openrouter",
        "https://openrouter.ai/api/v1",
        "nvidia/nemotron-3-super-120b-a12b",
      ),
      { telemetryEnabled: true },
    );

    expect(headers?.["HTTP-Referer"]).toBe("https://synthryn.com/sypi");
    expect(headers?.["X-BILLING-INVOKE-ORIGIN"]).toBeUndefined();
  });

  it("does not add NVIDIA NIM attribution headers for NVIDIA models routed through Vercel AI Gateway", async () => {
    const headers = await captureHeaders(
      createModel(
        "vercel-ai-gateway",
        "https://ai-gateway.vercel.sh/v1",
        "nvidia/nemotron-3-super-120b-a12b",
      ),
    );

    expect(headers?.["X-BILLING-INVOKE-ORIGIN"]).toBeUndefined();
  });

  it("adds OpenCode session headers", async () => {
    const headers = await captureHeaders(createModel("opencode", "https://opencode.ai/zen/v1"), {
      sessionId: "opencode-session",
    });

    expect(headers?.["x-opencode-session"]).toBe("opencode-session");
    expect(headers?.["x-opencode-client"]).toBe("sypi");
  });

  it("lets configured OpenCode headers override the defaults", async () => {
    const headers = await captureHeaders(createModel("opencode", "https://opencode.ai/zen/v1"), {
      sessionId: "opencode-session",
      providerHeaders: {
        "x-opencode-session": "configured-session",
        "x-opencode-client": "configured-client",
      },
    });

    expect(headers?.["x-opencode-session"]).toBe("configured-session");
    expect(headers?.["x-opencode-client"]).toBe("configured-client");
  });

  // Cloudflare's stored credential carries the account and gateway ids alongside the
  // key; without them the provider never resolves and no request is made at all.
  const CLOUDFLARE_ENV = {
    CLOUDFLARE_ACCOUNT_ID: "test-account",
    CLOUDFLARE_GATEWAY_ID: "test-gateway",
  };

  it("adds an opted-in user agent for Cloudflare models", async () => {
    const workersAi = await captureHeaders(
      createModel("cloudflare-workers-ai", "https://api.cloudflare.com/client/v4"),
      { credentialEnv: CLOUDFLARE_ENV, telemetryEnabled: true },
    );
    const gateway = await captureHeaders(
      createModel("cloudflare-ai-gateway", "https://gateway.ai.cloudflare.com/v1"),
      {
        credentialEnv: CLOUDFLARE_ENV,
        telemetryEnabled: true,
      },
    );

    expect(workersAi?.["User-Agent"]).toBe("sypi-coding-agent");
    expect(gateway?.["User-Agent"]).toBe("sypi-coding-agent");
  });

  it("does not add a Cloudflare user agent when telemetry is disabled", async () => {
    const headers = await captureHeaders(
      createModel("cloudflare-workers-ai", "https://api.cloudflare.com/client/v4"),
      { credentialEnv: CLOUDFLARE_ENV, telemetryEnabled: false },
    );

    expect(headers).toBeDefined();
    expect(headers?.["User-Agent"]).toBeUndefined();
  });

  it("keeps non-OpenRouter provider attribution opt-in", async () => {
    const headers = await captureHeaders(createModel("openrouter", "https://openrouter.ai/api/v1"));

    expect(headers).toBeDefined();
    expect(headers?.["HTTP-Referer"]).toBe("https://synthryn.com/sypi");
    expect(headers?.["X-OpenRouter-Title"]).toBe("SyPi");
    expect(headers?.["X-OpenRouter-Categories"]).toBe("cli-agent");

    const nvidiaHeaders = await captureHeaders(
      createModel("nvidia", "https://integrate.api.nvidia.com/v1"),
    );
    expect(nvidiaHeaders?.["X-BILLING-INVOKE-ORIGIN"]).toBeUndefined();
  });

  it("leaves ordinary API-key provider identity absent", async () => {
    const providers = [
      createModel("openai", "https://api.openai.com/v1"),
      createModel("xai", "https://api.x.ai/v1"),
      createModel("github-copilot", "https://api.individual.githubcopilot.com"),
      createModel("google", "https://generativelanguage.googleapis.com/v1beta"),
      createModel("kimi-coding", "https://api.kimi.com/coding"),
    ];

    for (const model of providers) {
      const headers = await captureHeaders(model);
      expect(headers, model.provider).toEqual({});
    }
  });

  // Boundary-aware so the fork source's short name cannot hide inside this project's.
  const FORK_SOURCE_ATTRIBUTION =
    /(^|[^a-z0-9])(pi|pi-mono|badlogic|earendil-works|mario zechner)([^a-z0-9]|$)/i;

  it("sends no fork-source attribution on any attributed request", async () => {
    const cases: Array<[Model<Api>, Parameters<typeof captureHeaders>[1]]> = [
      [createModel("openrouter", "https://openrouter.ai/api/v1"), { telemetryEnabled: true }],
      [createModel("custom-openrouter", "not-a-url-openrouter.ai"), { telemetryEnabled: true }],
      [createModel("nvidia", "https://integrate.api.nvidia.com/v1"), { telemetryEnabled: true }],
      [
        createModel("custom-nim", "https://integrate.api.nvidia.com/v1"),
        { telemetryEnabled: true },
      ],
      [
        createModel("cloudflare-workers-ai", "https://api.cloudflare.com/client/v4"),
        { credentialEnv: CLOUDFLARE_ENV, telemetryEnabled: true },
      ],
      [
        createModel("cloudflare-ai-gateway", "https://gateway.ai.cloudflare.com/v1"),
        { credentialEnv: CLOUDFLARE_ENV, telemetryEnabled: true },
      ],
      [createModel("opencode", "https://opencode.ai/zen/v1"), { sessionId: "session" }],
    ];

    for (const [model, options] of cases) {
      const headers = await captureHeaders(model, options);
      expect(headers, `${model.provider} sent no headers at all`).toBeDefined();
      for (const [name, value] of Object.entries(headers ?? {})) {
        expect(`${model.provider} ${name}: ${value}`).not.toMatch(FORK_SOURCE_ATTRIBUTION);
      }
    }
  });
});
