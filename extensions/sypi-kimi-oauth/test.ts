import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { profilePath, resetExtConfigWarnings } from "../../core/profile.ts";
import { deviceLogin, refreshTokens } from "../../core/oauth-device.ts";
import { createHarness } from "../../test/harness.ts";
import extension, {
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
  kimiIdentityHeaders,
  kimiThinking,
  readKimiCliSession,
  resolveKimiHome,
  type KimiIdentity,
} from "./index.ts";

/** Write a `providers` block into the active ("personal") profile. */
function writeProvidersProfile(providers: Record<string, unknown>): void {
  writeFileSync(profilePath("personal"), JSON.stringify({ providers }), "utf8");
}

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
      url: String(input),
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ""),
    });
    const next = script.shift();
    if (next === undefined) throw new Error("scripted fetch exhausted");
    return new Response(JSON.stringify(next.body), { status: next.status });
  };
}

const TEST_IDENTITY: KimiIdentity = {
  deviceName: "test-host",
  deviceModel: "macOS 15.2 arm64",
  osVersion: "24.0.0",
  deviceId: "aabbccdd",
};

function deps(fetchImpl: typeof fetch, kimiCodeHome: string): Parameters<typeof buildKimiOAuth>[0] {
  return {
    deviceLogin,
    refreshTokens,
    fetchImpl,
    // Pinned so the assertions read the declared identity, never this machine's.
    identity: () => kimiIdentityHeaders(TEST_IDENTITY),
    sleep: async () => {},
    now: () => 1_000_000,
    kimiCodeHome,
  };
}

function emptyKimiHome(): string {
  return mkdtempSync(join(tmpdir(), "sypi-kimi-test-"));
}

const rejectNetwork: typeof fetch = async () => {
  throw new Error("unexpected network call");
};

function writeCliSession(home: string, session: Record<string, unknown>): string {
  const dir = join(home, "credentials");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "kimi-code.json");
  writeFileSync(path, JSON.stringify(session), "utf8");
  return path;
}

describe("sypi-kimi-oauth", () => {
  afterEach(() => {
    delete process.env["KIMI_CODE_HOME"];
  });

  it("pins endpoints to official Kimi hosts and never presents sypi", () => {
    expect(KIMI_DEVICE_AUTH_URL.startsWith("https://auth.kimi.com/")).toBe(true);
    expect(KIMI_TOKEN_URL.startsWith("https://auth.kimi.com/")).toBe(true);
    expect(KIMI_BASE_URL.startsWith("https://api.kimi.com/")).toBe(true);
    expect(KIMI_BASE_URL).toContain("/coding/v1");
    expect(KIMI_CLIENT_ID).toBe("17e5f671-d194-4dfb-9706-5516cb48c098");
    const headers = kimiIdentityHeaders(TEST_IDENTITY);
    expect(headers["User-Agent"]).toBe(KIMI_USER_AGENT);
    expect(headers["User-Agent"]).toContain("kimi-code-cli");
    expect(headers["X-Msh-Platform"]).toBe("kimi_code_cli");
    expect(headers["X-Msh-Device-Id"]).toBe("aabbccdd");
    expect(JSON.stringify(headers)).not.toContain("sypi");
  });

  it("describes the login as data rather than a flow of its own", () => {
    const spec = kimiAuthSpec("/tmp/nowhere");
    expect(spec.provider).toBe("kimi-coding");
    expect(spec.clientId).toBe(KIMI_CLIENT_ID);
    expect(spec.tokenUrl).toBe(KIMI_TOKEN_URL);
    expect(spec.grant).toMatchObject({ kind: "device-code", deviceAuthUrl: KIMI_DEVICE_AUTH_URL });
    expect(spec.identity).toBeDefined();
  });

  it("formats the device model like the official CLI", () => {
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
    expect(computeDeviceModel({ platform: "win32", release: "10.0.19045", arch: "x64" })).toBe(
      "Windows 10 x64",
    );
    expect(computeDeviceModel({ platform: "linux", release: "6.8.0", arch: "x86_64" })).toBe(
      "Linux 6.8.0 x86_64",
    );
  });

  it("maps Pi thinking levels to Kimi's thinking parameter", () => {
    expect(kimiThinking(undefined, KIMI_THINKING_LEVEL_MAP)).toEqual({ type: "disabled" });
    expect(kimiThinking("minimal", KIMI_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "low",
    });
    expect(kimiThinking("low", KIMI_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "low",
    });
    expect(kimiThinking("medium", KIMI_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "high",
    });
    expect(kimiThinking("high", KIMI_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "high",
    });
    expect(kimiThinking("xhigh", KIMI_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "max",
    });
    expect(kimiThinking("max", KIMI_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "max",
    });
    // K3 advertises only max: other levels enable thinking without an effort.
    expect(kimiThinking("high", K3_THINKING_LEVEL_MAP)).toEqual({ type: "enabled" });
    expect(kimiThinking("max", K3_THINKING_LEVEL_MAP)).toEqual({
      type: "enabled",
      effort: "max",
    });
  });

  it("runs the device-code login with first-party identity headers", async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch(
      [
        {
          status: 200,
          body: {
            device_code: "dev-1",
            user_code: "WXYZ-1234",
            verification_uri: "https://auth.kimi.com/activate",
            verification_uri_complete: "https://auth.kimi.com/activate?code=WXYZ-1234",
            interval: 1,
            expires_in: 600,
          },
        },
        { status: 200, body: { access_token: "acc", refresh_token: "ref", expires_in: 3600 } },
      ],
      seen,
    );
    const oauth = buildKimiOAuth(deps(fetchImpl, emptyKimiHome()));
    const shown: string[] = [];
    const prompts: string[] = [];
    const creds = await oauth.login({
      onAuth: (info) => shown.push(info.url),
      onPrompt: (info) => {
        prompts.push(info.message);
      },
    });
    expect(creds).toEqual({ access: "acc", refresh: "ref", expires: 1_000_000 + 3_600_000 });
    expect(shown[0]).toBe("https://auth.kimi.com/activate?code=WXYZ-1234");
    expect(prompts[0]).toContain("WXYZ-1234");
    expect(oauth.getApiKey(creds)).toBe("acc");
    expect(seen[0]?.url).toBe(KIMI_DEVICE_AUTH_URL);
    expect(seen[0]?.body).toContain(KIMI_CLIENT_ID);
    expect(seen[0]?.headers.get("user-agent")).toBe(KIMI_USER_AGENT);
    expect(seen[0]?.headers.get("x-msh-device-id")).toBe("aabbccdd");
    expect(seen[1]?.url).toBe(KIMI_TOKEN_URL);
  });

  it("reuses a fresh official-CLI session without any network call", async () => {
    const home = emptyKimiHome();
    const path = writeCliSession(home, {
      access_token: "cli-acc",
      refresh_token: "cli-ref",
      expires_at: 2_000, // seconds -> 2_000_000 ms, fresh vs now()=1_000_000
    });
    const before = readFileSync(path, "utf8");
    const oauth = buildKimiOAuth(deps(rejectNetwork, home));
    const progress: string[] = [];
    const creds = await oauth.login({
      onAuth: () => {},
      onProgress: (message) => {
        progress.push(message);
      },
    });
    expect(creds).toEqual({ access: "cli-acc", refresh: "cli-ref", expires: 2_000_000 });
    expect(progress[0]).toContain("reusing");
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("refreshes a stale official-CLI session read-only", async () => {
    const home = emptyKimiHome();
    const path = writeCliSession(home, {
      access_token: "stale-acc",
      refresh_token: "cli-ref",
      expires_at: 900, // 900_000 ms, stale vs now()=1_000_000
    });
    const before = readFileSync(path, "utf8");
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch(
      [
        {
          status: 200,
          body: { access_token: "new-acc", refresh_token: "new-ref", expires_in: 60 },
        },
      ],
      seen,
    );
    const oauth = buildKimiOAuth(deps(fetchImpl, home));
    const creds = await oauth.login({ onAuth: () => {} });
    expect(creds).toEqual({ access: "new-acc", refresh: "new-ref", expires: 1_000_000 + 60_000 });
    expect(seen[0]?.url).toBe(KIMI_TOKEN_URL);
    expect(seen[0]?.body).toContain("cli-ref");
    // Read-only: the CLI's credentials file is byte-identical afterwards.
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  it("refreshes tokens, keeping the old refresh token when none is returned", async () => {
    const fetchImpl = scriptedFetch(
      [{ status: 200, body: { access_token: "acc2", expires_in: 60 } }],
      [],
    );
    const oauth = buildKimiOAuth(deps(fetchImpl, emptyKimiHome()));
    const refreshed = await oauth.refreshToken({ access: "old", refresh: "keep-me" });
    expect(refreshed.access).toBe("acc2");
    expect(refreshed.refresh).toBe("keep-me");
    const unchanged = await oauth.refreshToken({ access: "only" });
    expect(unchanged).toEqual({ access: "only" });
  });

  it("ignores malformed or incomplete CLI session files", () => {
    const home = emptyKimiHome();
    expect(readKimiCliSession(home)).toBeUndefined();
    writeCliSession(home, { access_token: "acc-only" });
    expect(readKimiCliSession(home)).toBeUndefined();
    const dir = join(home, "credentials");
    writeFileSync(join(dir, "kimi-code.json"), "not json", "utf8");
    expect(readKimiCliSession(home)).toBeUndefined();
  });

  it("rewrites the payload onto Kimi's OpenAI wire shape", async () => {
    interface Captured {
      model: { api: string };
      options:
        | {
            reasoning?: string;
            headers?: Record<string, string>;
            onPayload?: (payload: unknown, model: unknown) => Promise<unknown>;
          }
        | undefined;
    }
    const captured: Captured[] = [];
    const delegate = ((model: unknown, _context: unknown, options: unknown) => {
      captured.push({ model, options } as unknown as Captured);
      return {} as unknown;
    }) as unknown as Parameters<typeof buildStreamSimpleKimi>[0]["delegate"];
    const stream = buildStreamSimpleKimi({ delegate, identity: TEST_IDENTITY });
    const model = {
      id: "kimi-for-coding",
      api: "kimi-openai-completions",
      reasoning: true,
      thinkingLevelMap: KIMI_THINKING_LEVEL_MAP,
    } as unknown as Parameters<typeof stream>[0];
    const context = { messages: [] } as unknown as Parameters<typeof stream>[1];

    const innerSeen: unknown[] = [];
    stream(model, context, {
      reasoning: "medium",
      onPayload: (payload: unknown) => {
        innerSeen.push(payload);
        return undefined;
      },
    } as unknown as Parameters<typeof stream>[2]);

    const call = captured[0];
    expect(call?.model.api).toBe("openai-completions");
    expect(call?.options?.headers?.["User-Agent"]).toBe(KIMI_USER_AGENT);
    const payload: Record<string, unknown> = {
      model: "kimi-for-coding",
      reasoning_effort: "high",
    };
    const result = (await call?.options?.onPayload?.(payload, model)) as Record<string, unknown>;
    expect(result["reasoning_effort"]).toBeUndefined();
    expect(result["thinking"]).toEqual({ type: "enabled", effort: "high" });
    expect(innerSeen).toHaveLength(1);

    // No reasoning level selected: thinking is explicitly disabled.
    stream(model, context, undefined);
    const offCall = captured[1];
    const offResult = (await offCall?.options?.onPayload?.(
      { model: "kimi-for-coding" },
      model,
    )) as Record<string, unknown>;
    expect(offResult["thinking"]).toEqual({ type: "disabled" });
  });

  it("registers the three subscription models with thinking maps", () => {
    expect(KIMI_MODELS.map((m) => m.id)).toEqual([
      "kimi-for-coding",
      "kimi-for-coding-highspeed",
      "k3",
    ]);
    for (const model of KIMI_MODELS) {
      expect(model.reasoning).toBe(true);
      expect(model.thinkingLevelMap).toBeDefined();
    }
  });

  it("resolves the CLI home from the profile, with the env as an override", () => {
    createHarness();
    const fallback = join(homedir(), ".kimi-code");
    // No profile, no env → the default ~/.kimi-code.
    expect(resolveKimiHome()).toBe(fallback);
    // A profile home is honored as the base (trimmed).
    writeProvidersProfile({ kimi: { home: "  /tmp/profile-kimi  " } });
    expect(resolveKimiHome()).toBe("/tmp/profile-kimi");
    // The env var overrides the profile base when set.
    process.env["KIMI_CODE_HOME"] = "/tmp/env-kimi";
    expect(resolveKimiHome()).toBe("/tmp/env-kimi");
  });

  it("uses a project home only after project trust", () => {
    const h = createHarness();
    writeProvidersProfile({ kimi: { home: "/tmp/global-kimi" } });
    mkdirSync(join(h.cwd, ".sypi"));
    writeFileSync(
      join(h.cwd, ".sypi", "profile.json"),
      JSON.stringify({ providers: { kimi: { home: "/tmp/project-kimi" } } }),
    );
    expect(resolveKimiHome(h.cwd)).toBe("/tmp/global-kimi");
    expect(resolveKimiHome(h.cwd, undefined, true)).toBe("/tmp/project-kimi");
  });

  it("warns and falls back to the default home on a mistyped home", () => {
    createHarness();
    resetExtConfigWarnings();
    writeProvidersProfile({ kimi: { home: 99 } });
    const warned: string[] = [];
    expect(resolveKimiHome(undefined, (message) => warned.push(message))).toBe(
      join(homedir(), ".kimi-code"),
    );
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("providers.kimi.home");
  });

  it("surfaces a mistyped home to the user once at session start", async () => {
    const h = createHarness();
    resetExtConfigWarnings();
    writeProvidersProfile({ kimi: { home: 99 } });
    await h.load(extension);
    await h.emit("session_start", {});
    const warning = h.notifications.find((n) => n.message.includes("providers.kimi.home"));
    expect(warning?.level).toBe("warning");
  });

  it("loads as an extension without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });
});
