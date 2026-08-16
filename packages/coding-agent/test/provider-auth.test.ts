import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import {
  buildProviderOAuth,
  installProviderAuth,
  installProviderAuthCatalog,
  installResolvedProviderAuth,
  providerAuthDiscovery,
  providerAuthSpec,
  providerAuthSpecs,
  registerProviderAuth,
  resetProviderAuthRegistry,
  validateProviderAuthSpec,
  type ProviderAuthSpec,
  type ProviderCredentials,
} from "../src/core/provider-auth.ts";
import { resolveIdentity, withIdentityHeaders } from "../src/core/provider-identity.ts";
import type { AuthCodePasteReader } from "../src/core/oauth-code.ts";

interface ScriptedResponse {
  status: number;
  body: Record<string, unknown>;
}

interface SeenRequest {
  url: string;
  headers: Headers;
  body: string;
}

function scriptedFetch(script: ScriptedResponse[], seen: SeenRequest[]): typeof fetch {
  return async (input, init) => {
    seen.push({
      // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
      url: String(input),
      headers: new Headers(init?.headers),
      // oxlint-disable-next-line typescript/no-base-to-string -- BodyInit union is narrower-safe here: tests pass string or URLSearchParams bodies whose toString matches String()
      body: String(init?.body ?? ""),
    });
    const next = script.shift();
    if (next === undefined) throw new Error("scripted fetch exhausted");
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
}

const IDENTITY = { "User-Agent": "sypi/0.3.0", "X-Example-Platform": "sypi" };

const DEVICE_SPEC: ProviderAuthSpec = {
  provider: "example",
  name: "Example (subscription)",
  clientId: "client-abc",
  tokenUrl: "https://auth.example.test/token",
  scopes: ["openid", "api"],
  identity: IDENTITY,
  grant: {
    kind: "device-code",
    deviceAuthUrl: "https://auth.example.test/device",
    codePrompt: (info) => `Example: enter ${info.userCode}`,
  },
};

const DEVICE_START: ScriptedResponse = {
  status: 200,
  body: {
    device_code: "dev-1",
    user_code: "WXYZ-1234",
    verification_uri: "https://auth.example.test/activate",
    verification_uri_complete: "https://auth.example.test/activate?code=WXYZ-1234",
    interval: 1,
    expires_in: 600,
  },
};

const transport = { sleep: async (): Promise<void> => {}, now: (): number => 1_000_000 };

const stalledFetch: typeof fetch = () => new Promise<Response>(() => {}); // never settles

describe("core/provider-auth", () => {
  afterEach(() => {
    resetProviderAuthRegistry();
  });

  it("runs a declared device-code login and sends the declared identity", async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch(
      [
        DEVICE_START,
        { status: 200, body: { access_token: "acc", refresh_token: "ref", expires_in: 3600 } },
      ],
      seen,
    );
    const oauth = buildProviderOAuth(DEVICE_SPEC, { ...transport, fetchImpl });
    const shown: string[] = [];
    const prompts: string[] = [];
    const credentials = await oauth.login({
      onAuth: (info) => shown.push(info.url),
      onPrompt: (info) => {
        prompts.push(info.message);
      },
    });

    expect(credentials).toEqual({ access: "acc", refresh: "ref", expires: 1_000_000 + 3_600_000 });
    expect(oauth.name).toBe("Example (subscription)");
    expect(oauth.getApiKey(credentials)).toBe("acc");
    expect(shown[0]).toBe("https://auth.example.test/activate?code=WXYZ-1234");
    expect(prompts[0]).toBe("Example: enter WXYZ-1234");
    expect(seen[0]?.url).toBe("https://auth.example.test/device");
    expect(seen[0]?.body).toContain("client_id=client-abc");
    expect(seen[0]?.body).toContain("scope=openid+api");
    for (const request of seen) {
      expect(request.headers.get("user-agent")).toBe("sypi/0.3.0");
      expect(request.headers.get("x-example-platform")).toBe("sypi");
    }
  });

  it("runs a declared authorization-code login without binding a port", async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch(
      [{ status: 200, body: { access_token: "acc", refresh_token: "ref", expires_in: 60 } }],
      seen,
    );
    const spec: ProviderAuthSpec = {
      provider: "browser-example",
      name: "Browser Example",
      clientId: "client-xyz",
      tokenUrl: "https://auth.example.test/token",
      identity: IDENTITY,
      grant: {
        kind: "auth-code",
        authorizeUrl: "https://auth.example.test/authorize",
        redirectUri: "http://localhost:8976/callback",
        extraAuthParams: { audience: "example-api" },
        extraTokenParams: { resource: "https://api.example.test" },
        instructions: "finish in the browser",
      },
    };
    let authorizeUrl = "";
    let instructions: string | undefined;
    const oauth = buildProviderOAuth(spec, {
      ...transport,
      fetchImpl,
      random: (size) => Buffer.alloc(size, 7),
      waitForAuthCode: async (_redirectUri, state) => ({ code: "the-code", state }),
    });
    const credentials = await oauth.login({
      onAuth: (info) => {
        authorizeUrl = info.url;
        instructions = info.instructions;
      },
    });

    expect(credentials.access).toBe("acc");
    expect(instructions).toBe("finish in the browser");
    expect(authorizeUrl).toContain("audience=example-api");
    expect(authorizeUrl).toContain("code_challenge_method=S256");
    expect(seen[0]?.body).toContain("resource=https%3A%2F%2Fapi.example.test");
    expect(seen[0]?.headers.get("user-agent")).toBe("sypi/0.3.0");
  });

  it("hands the host's prompt to the login so a pasted code can finish it", async () => {
    const spec: ProviderAuthSpec = {
      provider: "paste-example",
      name: "Paste Example",
      clientId: "client-xyz",
      tokenUrl: "https://auth.example.test/token",
      identity: IDENTITY,
      grant: {
        kind: "auth-code",
        authorizeUrl: "https://auth.example.test/authorize",
        redirectUri: "http://localhost:8976/callback",
      },
    };
    const asked: string[] = [];
    const onPrompt = async (info: { message: string }): Promise<string> => {
      asked.push(info.message);
      return "pasted-code";
    };
    let received: AuthCodePasteReader | undefined;
    const oauth = buildProviderOAuth(spec, {
      ...transport,
      random: (size) => Buffer.alloc(size, 7),
      authCodeLogin: async (config) => {
        received = config.promptForCode;
        return { access: "acc", refresh: "ref", expires: 1 };
      },
    });

    await oauth.login({ onAuth: () => {}, onPrompt });

    expect(received).toBe(onPrompt);
    await expect(received?.({ message: "paste it" })).resolves.toBe("pasted-code");
    expect(asked).toEqual(["paste it"]);
  });

  it("leaves the login without a prompt when the host offers none", async () => {
    const spec: ProviderAuthSpec = {
      provider: "silent-example",
      name: "Silent Example",
      clientId: "client-xyz",
      tokenUrl: "https://auth.example.test/token",
      identity: IDENTITY,
      grant: {
        kind: "auth-code",
        authorizeUrl: "https://auth.example.test/authorize",
        redirectUri: "http://localhost:8976/callback",
      },
    };
    let seenConfig: { promptForCode?: AuthCodePasteReader } | undefined;
    const oauth = buildProviderOAuth(spec, {
      ...transport,
      random: (size) => Buffer.alloc(size, 7),
      authCodeLogin: async (config) => {
        seenConfig = config;
        return { access: "acc", refresh: "ref", expires: 1 };
      },
    });

    await oauth.login({ onAuth: () => {} });

    expect(seenConfig).toBeDefined();
    expect(seenConfig && "promptForCode" in seenConfig).toBe(false);
  });

  it("lets an adopted session short-circuit the grant", async () => {
    const spec: ProviderAuthSpec = {
      ...DEVICE_SPEC,
      adopt: async () => ({ access: "adopted", refresh: "adopted-ref", expires: 5 }),
    };
    const oauth = buildProviderOAuth(spec, {
      ...transport,
      fetchImpl: () => {
        throw new Error("unexpected network call");
      },
    });
    await expect(oauth.login({ onAuth: () => {} })).resolves.toEqual({
      access: "adopted",
      refresh: "adopted-ref",
      expires: 5,
    });
  });

  it("falls through to the grant when adoption declines", async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch(
      [DEVICE_START, { status: 200, body: { access_token: "acc", expires_in: 60 } }],
      seen,
    );
    const spec: ProviderAuthSpec = { ...DEVICE_SPEC, adopt: async () => undefined };
    const oauth = buildProviderOAuth(spec, { ...transport, fetchImpl });
    await expect(oauth.login({ onAuth: () => {} })).resolves.toEqual({
      access: "acc",
      expires: 1_060_000,
    });
  });

  it("carries a bespoke grant and a bespoke token envelope", async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch([{ status: 200, body: { status: "success" } }], seen);
    const spec: ProviderAuthSpec = {
      provider: "bespoke",
      name: "Bespoke",
      clientId: "client-b",
      tokenUrl: "https://auth.example.test/token",
      identity: IDENTITY,
      grant: {
        kind: "custom",
        login: async (ctx) => {
          const response = await ctx.fetchImpl(ctx.spec.tokenUrl, { method: "POST" });
          const body = (await response.json()) as Record<string, unknown>;
          return { access: `token-${String(body["status"])}`, refresh: "r" };
        },
      },
      refresh: async ({ credentials, now }) => ({
        access: "rotated",
        refresh: credentials.refresh ?? "",
        expires: now(),
      }),
      apiKey: (credentials) => credentials.access.replace("token-", ""),
    };
    const oauth = buildProviderOAuth(spec, { ...transport, fetchImpl });

    const credentials = await oauth.login({ onAuth: () => {} });
    expect(credentials).toEqual({ access: "token-success", refresh: "r" });
    expect(oauth.getApiKey(credentials)).toBe("success");
    expect(seen[0]?.headers.get("user-agent")).toBe("sypi/0.3.0");
    await expect(oauth.refreshToken(credentials)).resolves.toEqual({
      access: "rotated",
      refresh: "r",
      expires: 1_000_000,
    });
  });

  it("refreshes with the standard grant and keeps a non-rotated refresh token", async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch(
      [{ status: 200, body: { access_token: "acc2", expires_in: 60 } }],
      seen,
    );
    const oauth = buildProviderOAuth(DEVICE_SPEC, { ...transport, fetchImpl });
    await expect(oauth.refreshToken({ access: "old", refresh: "keep-me" })).resolves.toEqual({
      access: "acc2",
      refresh: "keep-me",
      expires: 1_060_000,
    });
    expect(seen[0]?.body).toContain("refresh_token=keep-me");
    expect(seen[0]?.headers.get("user-agent")).toBe("sypi/0.3.0");

    const credentials: ProviderCredentials = { access: "only" };
    await expect(oauth.refreshToken(credentials)).resolves.toEqual(credentials);
  });

  it("fails a refresh against a stalled token endpoint within the bound instead of freezing", async () => {
    const bounded = { ...transport, fetchImpl: stalledFetch, refreshTimeoutMs: 25 };

    const device = buildProviderOAuth(DEVICE_SPEC, bounded);
    await expect(device.refreshToken({ access: "old", refresh: "ref" })).rejects.toMatchObject({
      name: "OAuthError",
      code: "timeout",
    });

    const authCodeSpec: ProviderAuthSpec = {
      provider: "browser-example",
      name: "Browser Example",
      clientId: "client-xyz",
      tokenUrl: "https://auth.example.test/token",
      grant: {
        kind: "auth-code",
        authorizeUrl: "https://auth.example.test/authorize",
        redirectUri: "http://localhost:8976/callback",
      },
    };
    const authCode = buildProviderOAuth(authCodeSpec, bounded);
    await expect(authCode.refreshToken({ access: "old", refresh: "ref" })).rejects.toMatchObject({
      name: "OAuthError",
      code: "timeout",
    });
  });

  it("never overwrites a header the flow already set", async () => {
    const seen: SeenRequest[] = [];
    const wrapped = withIdentityHeaders(
      scriptedFetch([{ status: 200, body: {} }], seen),
      "example",
      IDENTITY,
    );
    await wrapped("https://auth.example.test/token", {
      headers: { "User-Agent": "flow-supplied/9" },
    });
    expect(seen[0]?.headers.get("user-agent")).toBe("flow-supplied/9");
    expect(seen[0]?.headers.get("x-example-platform")).toBe("sypi");
  });

  it("preserves Request headers while adding declared identity", async () => {
    const seen: SeenRequest[] = [];
    const wrapped = withIdentityHeaders(
      scriptedFetch([{ status: 200, body: {} }], seen),
      "example",
      IDENTITY,
    );
    await wrapped(
      new Request("https://auth.example.test/token", {
        headers: { Authorization: "Bearer flow-token" },
      }),
    );
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer flow-token");
    expect(seen[0]?.headers.get("user-agent")).toBe("sypi/0.3.0");
    expect(seen[0]?.headers.get("x-example-platform")).toBe("sypi");
  });

  it("replaces Request headers when init supplies headers", async () => {
    const seen: SeenRequest[] = [];
    const wrapped = withIdentityHeaders(
      scriptedFetch([{ status: 200, body: {} }], seen),
      "example",
      IDENTITY,
    );
    await wrapped(
      new Request("https://auth.example.test/token", {
        headers: { Authorization: "Bearer flow-token" },
      }),
      { headers: { "Content-Type": "application/x-www-form-urlencoded" } },
    );
    expect(seen[0]?.headers.get("authorization")).toBeNull();
    expect(seen[0]?.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(seen[0]?.headers.get("user-agent")).toBe("sypi/0.3.0");
  });

  it("inventories every registered provider by id", () => {
    registerProviderAuth(DEVICE_SPEC);
    registerProviderAuth({ ...DEVICE_SPEC, provider: "another", name: "Another" });
    expect(providerAuthSpecs().map((spec) => spec.provider)).toEqual(["another", "example"]);
    expect(providerAuthSpec("example")?.name).toBe("Example (subscription)");
    // A re-registration replaces rather than duplicates.
    registerProviderAuth({ ...DEVICE_SPEC, name: "Example v2" });
    expect(providerAuthSpecs()).toHaveLength(2);
    expect(providerAuthSpec("example")?.name).toBe("Example v2");
  });

  it("rejects incomplete declarations before registering or compiling them", () => {
    const blankProvider = { ...DEVICE_SPEC, provider: " " };
    const blankDeviceUrl = {
      ...DEVICE_SPEC,
      grant: { ...DEVICE_SPEC.grant, deviceAuthUrl: " " },
    } as ProviderAuthSpec;

    expect(() => validateProviderAuthSpec(blankProvider)).toThrow(
      "provider auth: provider must be non-empty",
    );
    expect(() => registerProviderAuth(blankDeviceUrl)).toThrow(
      "provider auth: device authorization url must be non-empty",
    );
    expect(providerAuthSpecs()).toEqual([]);
    expect(() => buildProviderOAuth(blankDeviceUrl)).toThrow(
      "provider auth: device authorization url must be non-empty",
    );
  });

  it("allows first-party identity only for Anthropic", () => {
    expect(() =>
      validateProviderAuthSpec({ ...DEVICE_SPEC, identity: { "User-Agent": " " } }),
    ).toThrow("provider auth: identity headers must be non-empty");
    expect(() =>
      validateProviderAuthSpec({ ...DEVICE_SPEC, identity: { "User-Agent": "example-cli/1.2.3" } }),
    ).toThrow("provider auth: example declares a non-sypi User-Agent");
    expect(() => resolveIdentity("example", () => ({ "User-Agent": "example-cli/1.2.3" }))).toThrow(
      "provider auth: example declares a non-sypi User-Agent",
    );
    expect(() =>
      resolveIdentity("example", {
        "User-Agent": "sypi/0.3",
        "Editor-Version": "vscode/1.107.0",
      }),
    ).toThrow("provider auth: example declares first-party identity header Editor-Version");
    expect(resolveIdentity("anthropic", { "User-Agent": "claude-cli/1.0" })).toEqual({
      "User-Agent": "claude-cli/1.0",
    });
  });

  it("folds a provisioning step's result into the credential's extra fields", async () => {
    const seen: SeenRequest[] = [];
    const spec: ProviderAuthSpec = {
      ...DEVICE_SPEC,
      provision: async (ctx) => {
        // The hook must reach the wire through the identity-carrying fetch.
        await ctx.fetchImpl("https://api.example.test/provision", { method: "POST" });
        return { projectId: `p-${ctx.credentials.access}` };
      },
    };
    const oauth = buildProviderOAuth(spec, {
      ...transport,
      fetchImpl: scriptedFetch(
        [
          DEVICE_START,
          { status: 200, body: { access_token: "acc-1", refresh_token: "ref-1", expires_in: 60 } },
          { status: 200, body: {} },
        ],
        seen,
      ),
    });

    const credentials = await oauth.login({ onAuth: () => {} });
    expect(credentials.extra).toEqual({ projectId: "p-acc-1" });
    expect(seen[2]?.url).toBe("https://api.example.test/provision");
    expect(seen[2]?.headers.get("user-agent")).toBe(IDENTITY["User-Agent"]);
  });

  it("carries extra fields across a refresh that does not restate them", async () => {
    const seen: SeenRequest[] = [];
    const oauth = buildProviderOAuth(DEVICE_SPEC, {
      ...transport,
      fetchImpl: scriptedFetch(
        [{ status: 200, body: { access_token: "acc-2", expires_in: 60 } }],
        seen,
      ),
    });
    const refreshed = await oauth.refreshToken({
      access: "acc-1",
      refresh: "ref-1",
      extra: { projectId: "p-1" },
    });
    expect(refreshed.access).toBe("acc-2");
    expect(refreshed.extra).toEqual({ projectId: "p-1" });
  });

  it("resolves a redirect factory at login so the port is not frozen", async () => {
    const seen: SeenRequest[] = [];
    let calls = 0;
    const spec: ProviderAuthSpec = {
      provider: "example-code",
      name: "Example (code)",
      clientId: "client-abc",
      tokenUrl: "https://auth.example.test/token",
      identity: IDENTITY,
      grant: {
        kind: "auth-code",
        authorizeUrl: "https://auth.example.test/authorize",
        redirectUri: () => `http://127.0.0.1:${5000 + ++calls}/cb`,
      },
    };
    const seenRedirects: string[] = [];
    const oauth = buildProviderOAuth(spec, {
      ...transport,
      fetchImpl: scriptedFetch(
        [
          { status: 200, body: { access_token: "a1", expires_in: 60 } },
          { status: 200, body: { access_token: "a2", expires_in: 60 } },
        ],
        seen,
      ),
      waitForAuthCode: async (redirectUri, state) => {
        seenRedirects.push(redirectUri);
        return { code: "c", state };
      },
    });

    await oauth.login({ onAuth: () => {} });
    await oauth.login({ onAuth: () => {} });
    expect(seenRedirects).toEqual(["http://127.0.0.1:5001/cb", "http://127.0.0.1:5002/cb"]);
    expect(new URLSearchParams(seen[0]?.body ?? "").get("redirect_uri")).toBe(
      "http://127.0.0.1:5001/cb",
    );
  });

  it("installs the provider with its identity headers and login attached", () => {
    const registered: { id: string; config: Record<string, unknown> }[] = [];
    const api = {
      registerProvider: (id: string, config: unknown): void => {
        registered.push({ id, config: config as Record<string, unknown> });
      },
    } as unknown as Parameters<typeof installProviderAuth>[0];

    installProviderAuth(api, DEVICE_SPEC, {
      config: { name: "Example", baseUrl: "https://api.example.test" },
    });

    const entry = registered[0];
    expect(entry?.id).toBe("example");
    expect(entry?.config["baseUrl"]).toBe("https://api.example.test");
    expect(entry?.config["headers"]).toEqual(IDENTITY);
    expect(entry?.config["oauth"]).toMatchObject({ name: "Example (subscription)" });
    expect(providerAuthSpec("example")).toStrictEqual(DEVICE_SPEC);
  });

  it("resolves provider-local configuration from credential-free declared facts", () => {
    const registered: string[] = [];
    const api: Pick<ExtensionAPI, "registerProvider"> = {
      registerProvider: (...args: unknown[]): void => {
        const [id] = args;
        if (typeof id === "string") registered.push(id);
      },
    };
    let resolved: { provider: string; modes: readonly string[] } | undefined;

    installResolvedProviderAuth(api, DEVICE_SPEC, (context) => {
      resolved = context;
      return { alternatives: ["api-key"], config: { name: "Example" } };
    });

    expect(registered).toEqual(["example"]);
    expect(resolved).toEqual({ provider: "example", modes: ["oauth"] });
    expect(providerAuthDiscovery()).toEqual([
      expect.objectContaining({ provider: "example", modes: ["oauth", "api-key"] }),
    ]);
  });

  it("installs a validated declarative catalog without partial duplicate registration", () => {
    const registered: string[] = [];
    const api: Pick<ExtensionAPI, "registerProvider"> = {
      registerProvider: (...args: unknown[]): void => {
        const [id] = args;
        if (typeof id === "string") registered.push(id);
      },
    };
    const another = { ...DEVICE_SPEC, provider: "another", name: "Another" };

    installProviderAuthCatalog(api, [{ spec: DEVICE_SPEC }, { spec: another }]);

    expect(registered).toEqual(["example", "another"]);
    expect(providerAuthSpecs().map((spec) => spec.provider)).toEqual(["another", "example"]);

    resetProviderAuthRegistry();
    registered.length = 0;
    expect(() =>
      installProviderAuthCatalog(api, [{ spec: DEVICE_SPEC }, { spec: DEVICE_SPEC }]),
    ).toThrow("provider auth: duplicate catalog provider example");
    expect(registered).toEqual([]);
    expect(providerAuthSpecs()).toEqual([]);
  });

  it("publishes no catalog discovery entries when host configuration fails", () => {
    const registered: string[] = [];
    const api: Pick<ExtensionAPI, "registerProvider"> = {
      registerProvider: (...args: unknown[]): void => {
        const [id] = args;
        if (typeof id !== "string") return;
        registered.push(id);
        if (id === "another") throw new Error("host rejected provider");
      },
    };
    const another = { ...DEVICE_SPEC, provider: "another", name: "Another" };

    expect(() =>
      installProviderAuthCatalog(api, [{ spec: DEVICE_SPEC }, { spec: another }]),
    ).toThrow("host rejected provider");
    expect(registered).toEqual(["example", "another"]);
    expect(providerAuthSpecs()).toEqual([]);
  });
});
