import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildKimiOAuth,
  buildStreamSimpleKimi,
  computeDeviceModel,
  K3_THINKING_LEVEL_MAP,
  KIMI_BASE_URL,
  KIMI_CLIENT_ID,
  KIMI_DEVICE_AUTH_URL,
  KIMI_MODELS,
  KIMI_THINKING_LEVEL_MAP,
  KIMI_TOKEN_URL,
  KIMI_USER_AGENT,
  kimiAuthSpec,
  kimiConfig,
  kimiIdentityHeaders,
  kimiThinking,
  readKimiCliSession,
  registerKimiProvider,
  resolveKimiHome,
  type KimiIdentity,
} from "./index.ts";

const TEST_IDENTITY: KimiIdentity = {
  deviceName: "test-host",
  deviceModel: "macOS 15.2 arm64",
  osVersion: "24.0.0",
  deviceId: "aabbccdd",
};

function emptyKimiHome(): string {
  return mkdtempSync(join(tmpdir(), "sypi-kimi-test-"));
}

function writeCliSession(home: string, session: Readonly<Record<string, unknown>>): string {
  const directory = join(home, "credentials");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "kimi-code.json");
  writeFileSync(path, JSON.stringify(session), "utf8");
  return path;
}

afterEach(() => {
  delete process.env["KIMI_CODE_HOME"];
});

describe("sypi-kimi-oauth package", () => {
  it("pins the first-party wire identity without presenting SyPi", () => {
    expect(KIMI_DEVICE_AUTH_URL).toMatch(/^https:\/\/auth\.kimi\.com\//u);
    expect(KIMI_TOKEN_URL).toMatch(/^https:\/\/auth\.kimi\.com\//u);
    expect(KIMI_BASE_URL).toBe("https://api.kimi.com/coding/v1");
    expect(KIMI_CLIENT_ID).toBe("17e5f671-d194-4dfb-9706-5516cb48c098");
    const headers = kimiIdentityHeaders(TEST_IDENTITY);
    expect(headers["User-Agent"]).toBe(KIMI_USER_AGENT);
    expect(headers["X-Msh-Platform"]).toBe("kimi_code_cli");
    expect(headers["X-Msh-Device-Id"]).toBe("aabbccdd");
    expect(JSON.stringify(headers).toLowerCase()).not.toContain("sypi");
    expect(kimiAuthSpec(TEST_IDENTITY)).toMatchObject({
      provider: "kimi-coding",
      clientId: KIMI_CLIENT_ID,
      deviceAuthUrl: KIMI_DEVICE_AUTH_URL,
      tokenUrl: KIMI_TOKEN_URL,
    });
  });

  it("formats device models and thinking parameters", () => {
    expect(
      computeDeviceModel({
        platform: "darwin",
        release: "24.0.0",
        arch: "arm64",
        macVersion: "15.2",
      }),
    ).toBe("macOS 15.2 arm64");
    expect(computeDeviceModel({ platform: "win32", release: "10.0.22631", arch: "x64" })).toBe(
      "Windows 11 x64",
    );
    expect(kimiThinking(undefined, KIMI_THINKING_LEVEL_MAP)).toEqual({ type: "disabled" });
    expect(kimiThinking("medium", KIMI_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "high",
    });
    expect(kimiThinking("high", K3_THINKING_LEVEL_MAP)).toEqual({ type: "enabled" });
    expect(kimiThinking("max", K3_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "max",
    });
  });

  it("decodes only the non-secret scoped home setting", () => {
    const warnings: string[] = [];
    expect(kimiConfig({ kimi: { home: " /tmp/kimi " } })).toEqual({ home: "/tmp/kimi" });
    expect(kimiConfig({ kimi: { home: 9 } }, (message) => warnings.push(message))).toEqual({
      home: join(homedir(), ".kimi-code"),
    });
    expect(warnings).toEqual(["provider:kimi invalid providers.kimi.home; using default"]);
    process.env["KIMI_CODE_HOME"] = "/tmp/kimi-env";
    expect(resolveKimiHome({ home: "/tmp/kimi" })).toBe("/tmp/kimi-env");
  });

  it("delegates device login and refresh to the token-scoped host", async () => {
    const requests: unknown[] = [];
    const codes: string[] = [];
    const urls: string[] = [];
    const host: Parameters<typeof buildKimiOAuth>[0] = {
      credentials: {
        get: async () => undefined,
        set: async () => {},
        delete: async () => false,
      },
      authorizeDevice: async (request) => {
        requests.push(request);
        request.onDeviceCode({
          userCode: "ABCD-1234",
          verificationUri: "https://auth.kimi.com/activate",
          verificationUriComplete: "https://auth.kimi.com/activate?code=ABCD-1234",
          intervalSeconds: 1,
          expiresInSeconds: 600,
        });
        return { access: "access-1", refresh: "refresh-1", expires: 200 };
      },
      authorizeCode: async () => ({ access: "unused" }),
      refreshCode: async (request) => {
        requests.push(request);
        return { access: "access-2", expires: 300 };
      },
    };
    const oauth = buildKimiOAuth(host, {
      home: emptyKimiHome(),
      identity: TEST_IDENTITY,
      now: () => 100,
    });
    const credentials = await oauth.login({
      onAuth: ({ url }) => urls.push(url),
      onDeviceCode: (info) => codes.push(info.userCode),
      onPrompt: async () => "",
      onSelect: async () => undefined,
    });
    const refreshed = await oauth.refreshToken(credentials);

    expect(credentials).toEqual({ access: "access-1", refresh: "refresh-1", expires: 200 });
    expect(refreshed).toEqual({ access: "access-2", refresh: "refresh-1", expires: 300 });
    expect(codes).toEqual(["ABCD-1234"]);
    expect(urls).toEqual(["https://auth.kimi.com/activate?code=ABCD-1234"]);
    expect(requests[0]).toMatchObject({
      deviceAuthUrl: KIMI_DEVICE_AUTH_URL,
      tokenUrl: KIMI_TOKEN_URL,
      clientId: KIMI_CLIENT_ID,
    });
    expect(JSON.stringify(requests)).not.toContain("credentialStore");
  });

  it("reuses the official CLI session read-only", async () => {
    const home = emptyKimiHome();
    const path = writeCliSession(home, {
      access_token: "cli-access",
      refresh_token: "cli-refresh",
      expires_at: 2_000,
    });
    const before = readFileSync(path, "utf8");
    const host: Parameters<typeof buildKimiOAuth>[0] = {
      credentials: { get: async () => undefined, set: async () => {}, delete: async () => false },
      authorizeDevice: async () => {
        throw new Error("unexpected device login");
      },
      authorizeCode: async () => {
        throw new Error("unexpected code login");
      },
      refreshCode: async () => {
        throw new Error("unexpected refresh");
      },
    };
    const oauth = buildKimiOAuth(host, { home, now: () => 1_000_000 });
    const credentials = await oauth.login({
      onAuth: () => {},
      onDeviceCode: () => {},
      onPrompt: async () => "",
      onSelect: async () => undefined,
    });
    expect(credentials).toEqual({
      access: "cli-access",
      refresh: "cli-refresh",
      expires: 2_000_000,
    });
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(readKimiCliSession(home)).toEqual(credentials);
  });

  it("rewrites reasoning onto Kimi's OpenAI payload", async () => {
    const captured: Array<{
      readonly model: { readonly api: string };
      readonly options?: unknown;
    }> = [];
    const delegate = ((model: unknown, _context: unknown, options: unknown) => {
      captured.push({ model, options } as { model: { api: string }; options?: unknown });
      return {} as never;
    }) as Parameters<typeof buildStreamSimpleKimi>[0]["delegate"];
    const stream = buildStreamSimpleKimi({ delegate, identity: TEST_IDENTITY });
    const model = {
      id: "kimi-for-coding",
      api: "kimi-openai-completions",
      reasoning: true,
      thinkingLevelMap: KIMI_THINKING_LEVEL_MAP,
    } as Parameters<typeof stream>[0];
    stream(model, { messages: [] }, { reasoning: "medium" });
    const call = captured[0];
    if (call === undefined || typeof call.options !== "object" || call.options === null) {
      throw new Error("Kimi stream did not delegate");
    }
    const options = call.options as {
      readonly headers?: Readonly<Record<string, string>>;
      readonly onPayload?: (payload: unknown, model: unknown) => Promise<unknown>;
    };
    const payload: Record<string, unknown> = { reasoning_effort: "high" };
    const result = await options.onPayload?.(payload, model);
    expect(call.model.api).toBe("openai-completions");
    expect(options.headers?.["User-Agent"]).toBe(KIMI_USER_AGENT);
    expect(result).toEqual({ thinking: { type: "enabled", effort: "high" } });
  });

  it("registers the three-model provider", () => {
    type Pi = Parameters<typeof registerKimiProvider>[0];
    type Config = Parameters<Pi["registerProvider"]>[1];
    const registered = new Map<string, Config>();
    const host: Parameters<typeof registerKimiProvider>[1] = {
      credentials: { get: async () => undefined, set: async () => {}, delete: async () => false },
      authorizeDevice: async () => ({ access: "a", refresh: "r", expires: 1 }),
      authorizeCode: async () => ({ access: "unused" }),
      refreshCode: async () => ({ access: "a", refresh: "r", expires: 2 }),
    };
    registerKimiProvider(
      {
        registerProvider: (name: string, config: Config) => {
          registered.set(name, config);
        },
      } as unknown as Pi,
      host,
      { config: { home: emptyKimiHome() }, identity: TEST_IDENTITY },
    );
    expect(registered.get("kimi-coding")?.models?.map((model) => model.id)).toEqual(
      KIMI_MODELS.map((model) => model.id),
    );
  });
});
