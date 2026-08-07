import { type AuthType, type CredentialStore, InMemoryCredentialStore } from "@synthryn/sypi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import {
  createModelProviderAuthHost,
  createProviderAuthInteraction,
  ModelRuntime,
  providerAuthCatalogFromRuntime,
} from "../src/core/model-runtime.ts";

function authOptions(runtime: ModelRuntime, type?: AuthType) {
  return runtime
    .getProviders()
    .flatMap((provider) => [
      ...(!type || type === "oauth"
        ? provider.auth.oauth
          ? [{ type: "oauth" as const, provider, method: provider.auth.oauth }]
          : []
        : []),
      ...(!type || type === "api_key"
        ? provider.auth.apiKey
          ? [{ type: "api_key" as const, provider, method: provider.auth.apiKey }]
          : []
        : []),
    ]);
}

function testModel(id: string) {
  return {
    id,
    name: id,
    reasoning: false,
    input: ["text"] as ("text" | "image")[],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 10000,
    maxTokens: 1000,
  };
}

describe("ModelRuntime auth options", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps bundled catalogs local when a network refresh is requested", async () => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const runtime = await ModelRuntime.create({
      credentials,
      modelsPath: null,
      allowModelNetwork: true,
    });

    await runtime.refresh({ allowNetwork: true, force: true });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runtime.getError()).toBeUndefined();
  });

  it("accepts a pi-ai CredentialStore", async () => {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify("anthropic", async () => ({ type: "api_key", key: "stored-key" }));
    const runtime = await ModelRuntime.create({ credentials, modelsPath: null });

    expect((await runtime.getAuth("anthropic"))?.auth.apiKey).toBe("stored-key");
  });

  it("keeps provider credentials behind the opaque host operation", async () => {
    const credentials = new InMemoryCredentialStore();
    const runtime = await ModelRuntime.create({ credentials, modelsPath: null });
    runtime.registerProvider("hosted", {
      name: "Hosted",
      baseUrl: "https://example.test/v1",
      apiKey: "$HOSTED_API_KEY",
      api: "openai-completions",
      models: [testModel("hosted-model")],
    });
    const secret = "provider-secret";
    const host = createModelProviderAuthHost(runtime, {
      catalog: [
        {
          provider: "hosted",
          name: "Hosted",
          preferredMethod: "api-key",
          fallbackMethods: ["enterprise"],
          risk: "provider credential grants model access",
        },
      ],
      interaction: () => ({
        prompt: async () => secret,
        notify: () => {},
      }),
    });

    const catalog = await host({ op: "catalog" });
    if (catalog.op !== "catalog") throw new Error("provider auth catalog unavailable");
    expect(Reflect.set(catalog.providers[0] ?? {}, "preferredMethod", "oauth")).toBe(false);
    await expect(host({ op: "authenticate", provider: "hosted", method: "oauth" })).rejects.toThrow(
      "provider auth: hosted does not declare oauth",
    );
    const authenticated = await host({ op: "authenticate", provider: "hosted" });
    const status = await host({ op: "status", provider: "hosted" });

    expect(catalog).toMatchObject({ op: "catalog", providers: [{ provider: "hosted" }] });
    expect(authenticated).toEqual({
      op: "authenticate",
      status: { provider: "hosted", configured: true, method: "api-key" },
    });
    expect(status).toEqual({
      op: "status",
      status: { provider: "hosted", configured: true, method: "api-key" },
    });
    expect(await credentials.read("hosted")).toEqual({ type: "api_key", key: secret });
    expect(JSON.stringify([catalog, authenticated, status])).not.toContain(secret);

    expect(await host({ op: "remove", provider: "hosted" })).toEqual({
      op: "remove",
      status: { provider: "hosted", configured: false },
    });
    expect(await credentials.read("hosted")).toBeUndefined();
  });

  it("derives the declarative auth catalog from registered provider metadata", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsPath: null,
    });
    runtime.registerProvider("catalog-provider", {
      name: "Catalog Provider",
      baseUrl: "https://example.test/v1",
      apiKey: "$CATALOG_PROVIDER_API_KEY",
      api: "openai-completions",
      models: [testModel("catalog-model")],
    });

    const entry = providerAuthCatalogFromRuntime(runtime).find(
      (candidate) => candidate.provider === "catalog-provider",
    );
    expect(entry).toEqual({
      provider: "catalog-provider",
      name: "Catalog Provider",
      preferredMethod: "api-key",
      fallbackMethods: [],
      risk: "provider credential grants model access to Catalog Provider",
    });
    expect(Object.isFrozen(entry)).toBe(true);
  });

  it("sorts a new auth catalog without mutating runtime provider order", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsPath: null,
    });
    const before = runtime.getProviders().map((provider) => provider.id);
    const providers = providerAuthCatalogFromRuntime(runtime).map((entry) => entry.provider);

    expect(providers).toEqual(providers.toSorted((left, right) => left.localeCompare(right)));
    expect(runtime.getProviders().map((provider) => provider.id)).toEqual(before);
  });

  it("keeps existing credentials and names declared fallbacks when authentication fails", async () => {
    const login = vi.fn<() => Promise<void>>(async () =>
      Promise.reject(new Error("account disabled")),
    );
    const logout = vi.fn<() => Promise<void>>(async () => undefined);
    const runtime = {
      checkAuth: async () => undefined,
      login,
      logout,
    } as unknown as ModelRuntime;
    const host = createModelProviderAuthHost(runtime, {
      catalog: [
        {
          provider: "reviewed-provider",
          name: "Reviewed Provider",
          preferredMethod: "oauth",
          fallbackMethods: ["api-key", "enterprise"],
          risk: "provider credential grants model access",
        },
      ],
      interaction: () => ({ prompt: async () => "unused", notify: () => {} }),
    });

    await expect(host({ op: "authenticate", provider: "reviewed-provider" })).rejects.toThrow(
      "provider auth: reviewed-provider authentication failed; existing credentials remain unchanged; try api-key or enterprise: account disabled",
    );
    expect(login).toHaveBeenCalledOnce();
    expect(logout).not.toHaveBeenCalled();
  });

  it("routes provider prompts and events through host-owned interactive UI", async () => {
    const notices: Array<{ message: string; type: string | undefined }> = [];
    const ui = {
      select: async (): Promise<string | undefined> => "Workspace B",
      input: async (): Promise<string | undefined> => "manual-code",
      notify: (message: string, type?: "info" | "warning" | "error"): void => {
        notices.push({ message, type });
      },
    };
    const interaction = createProviderAuthInteraction(ui, "example", "oauth");

    expect(
      await interaction.prompt({
        type: "select",
        message: "Choose workspace",
        options: [
          { id: "a", label: "Workspace A" },
          { id: "b", label: "Workspace B" },
        ],
      }),
    ).toBe("b");
    expect(await interaction.prompt({ type: "manual_code", message: "Paste code" })).toBe(
      "manual-code",
    );
    interaction.notify({
      type: "auth_url",
      url: "https://auth.example.test",
      instructions: "Open browser",
    });
    interaction.notify({
      type: "device_code",
      verificationUri: "https://device.example.test",
      userCode: "ABCD",
    });
    expect(notices).toEqual([
      { message: "Open browser", type: "warning" },
      { message: "https://device.example.test ABCD", type: "warning" },
    ]);
  });

  it("scopes provider availability reads and records refresh failures", async () => {
    const base = new InMemoryCredentialStore();
    const reads: string[] = [];
    let failReads = false;
    const credentials: CredentialStore = {
      read: async (providerId) => {
        reads.push(providerId);
        if (failReads) throw new Error(`read failed for ${providerId}`);
        return base.read(providerId);
      },
      list: () => base.list(),
      modify: (providerId, fn) => base.modify(providerId, fn),
      delete: (providerId) => base.delete(providerId),
    };
    const runtime = await ModelRuntime.create({ credentials, modelsPath: null });

    reads.length = 0;
    await runtime.getAvailable("anthropic");
    expect(new Set(reads)).toEqual(new Set(["anthropic"]));

    failReads = true;
    await expect(runtime.getAvailable("anthropic")).rejects.toThrow(
      "Credential store read failed for anthropic",
    );
    expect(runtime.getError()).toContain(
      "models: availability - Credential store read failed for anthropic",
    );

    failReads = false;
    await runtime.getAvailable();
    expect(runtime.getError()).toBeUndefined();
  });

  it("projects provider-owned methods, names, and status", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsPath: null,
    });
    const options = authOptions(runtime);

    expect(options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "api_key",
          provider: expect.objectContaining({ id: "amazon-bedrock", name: "Amazon Bedrock" }),
          method: expect.objectContaining({ name: "AWS credentials or bearer token" }),
        }),
        expect.objectContaining({
          type: "api_key",
          provider: expect.objectContaining({ id: "google-vertex", name: "Google Vertex AI" }),
          method: expect.objectContaining({ name: "Google Cloud credentials" }),
        }),
        expect.objectContaining({
          type: "api_key",
          provider: expect.objectContaining({ id: "anthropic", name: "Anthropic" }),
        }),
        expect.objectContaining({
          type: "api_key",
          provider: expect.objectContaining({
            id: "cloudflare-ai-gateway",
            name: "Cloudflare AI Gateway",
          }),
        }),
        expect.objectContaining({
          type: "api_key",
          provider: expect.objectContaining({
            id: "cloudflare-workers-ai",
            name: "Cloudflare Workers AI",
          }),
        }),
      ]),
    );
    expect(authOptions(runtime, "api_key").every((option) => option.type === "api_key")).toBe(true);
    expect(authOptions(runtime, "oauth").every((option) => option.type === "oauth")).toBe(true);
    expect(
      options.some((option) => option.provider.id === "anthropic" && option.type === "oauth"),
    ).toBe(false);
    expect(
      options.some((option) => option.provider.id === "openai-codex" && option.type === "api_key"),
    ).toBe(false);
  });

  it("attaches the provider's active auth status to every method option", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory({
        "github-copilot": {
          type: "oauth",
          access: "access",
          refresh: "refresh",
          expires: Date.now() + 60_000,
        },
      }),
      modelsPath: null,
    });

    const options = authOptions(runtime).filter(
      (option) => option.provider.id === "github-copilot",
    );
    expect(options).toHaveLength(2);
    expect(await runtime.checkAuth("github-copilot")).toMatchObject({ type: "oauth" });
  });

  it("constructs an API key method for an extension API-key provider", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsPath: null,
    });
    runtime.registerProvider("extension-api-key", {
      name: "Extension API Key",
      baseUrl: "https://example.test/v1",
      apiKey: "$EXTENSION_TEST_API_KEY",
      api: "openai-completions",
      models: [testModel("extension-model")],
    });

    const options = authOptions(runtime).filter(
      (option) => option.provider.id === "extension-api-key",
    );
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      type: "api_key",
      provider: { id: "extension-api-key", name: "Extension API Key" },
      method: { name: "API key" },
    });
    expect(options[0]?.method.login).toBeTypeOf("function");
  });

  it("resolves configured auth from request-scoped environment overrides", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsPath: null,
    });
    runtime.registerProvider("request-env-provider", {
      baseUrl: "https://example.test/v1",
      apiKey: "$REQUEST_SCOPED_API_KEY",
      headers: { "x-request-value": "$REQUEST_SCOPED_HEADER" },
      api: "openai-completions",
      models: [testModel("request-env-model")],
    });

    const auth = await runtime.getAuth("request-env-provider", {
      env: { REQUEST_SCOPED_API_KEY: "request-key", REQUEST_SCOPED_HEADER: "request-header" },
    });

    expect(auth?.auth).toEqual({
      apiKey: "request-key",
      headers: { "x-request-value": "request-header" },
    });
  });

  it("lets an explicit Authorization header override authHeader case-insensitively", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsPath: null,
    });
    let capturedHeaders: Record<string, string | null> | undefined;
    runtime.registerProvider("auth-header-provider", {
      baseUrl: "https://example.test/v1",
      apiKey: "generated-key",
      authHeader: true,
      api: "openai-completions",
      streamSimple: (_model, _context, options) => {
        capturedHeaders = options?.headers;
        throw new Error("captured");
      },
      models: [testModel("auth-header-model")],
    });
    const model = runtime.getModel("auth-header-provider", "auth-header-model");
    if (model === undefined) throw new Error("expected auth-header test model");

    await runtime.completeSimple(
      model,
      { messages: [] },
      { headers: { authorization: "Explicit token" } },
    );

    expect(capturedHeaders).toEqual({ authorization: "Explicit token" });
  });

  it("transforms fully assembled headers once without forwarding the transform", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsPath: null,
    });
    let capturedHeaders: Record<string, string | null> | undefined;
    let transforms = 0;
    runtime.registerProvider("header-provider", {
      baseUrl: "https://example.test/v1",
      apiKey: "generated-key",
      authHeader: true,
      headers: { "x-provider": "provider" },
      api: "openai-completions",
      streamSimple: (_model, _context, options) => {
        expect(options).not.toHaveProperty("transformHeaders");
        capturedHeaders = options?.headers;
        throw new Error("captured");
      },
      models: [{ ...testModel("header-model"), headers: { "x-model": "model" } }],
    });
    const model = runtime.getModel("header-provider", "header-model");
    if (model === undefined) throw new Error("expected header test model");

    await runtime.completeSimple(
      model,
      { messages: [] },
      {
        headers: { "x-explicit": "explicit" },
        transformHeaders: async (headers) => {
          transforms++;
          expect(headers).toEqual({
            Authorization: "Bearer generated-key",
            "x-provider": "provider",
            "x-model": "model",
            "x-explicit": "explicit",
          });
          return { ...headers, "x-transformed": "yes" };
        },
      },
    );

    expect(transforms).toBe(1);
    expect(capturedHeaders).toEqual({
      Authorization: "Bearer generated-key",
      "x-provider": "provider",
      "x-model": "model",
      "x-explicit": "explicit",
      "x-transformed": "yes",
    });
  });

  it("does not fabricate an API key method for an extension OAuth-only provider", async () => {
    const runtime = await ModelRuntime.create({
      credentials: AuthStorage.inMemory(),
      modelsPath: null,
    });
    runtime.registerProvider("extension-oauth", {
      name: "Extension OAuth",
      baseUrl: "https://example.test/v1",
      api: "openai-completions",
      oauth: {
        name: "Extension subscription",
        login: async () => ({ access: "access", refresh: "refresh", expires: Date.now() + 60_000 }),
        refreshToken: async (credentials) => credentials,
        getApiKey: (credentials) => credentials.access,
      },
      models: [testModel("extension-model")],
    });

    const options = authOptions(runtime).filter(
      (option) => option.provider.id === "extension-oauth",
    );
    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      type: "oauth",
      provider: { id: "extension-oauth", name: "Extension OAuth" },
      method: { name: "Extension subscription" },
    });
  });
});
