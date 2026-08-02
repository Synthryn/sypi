import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { profilePath, resetExtConfigWarnings } from "../../core/profile.ts";
import { providerAuthSpec } from "../../core/provider-auth.ts";
import { createHarness } from "../../test/harness.ts";
import extension, {
  buildMinimaxModels,
  buildMinimaxOAuth,
  deviceAuthUrl,
  MINIMAX_CLIENT_ID,
  MINIMAX_OAUTH_SCOPE,
  minimaxAuthSpec,
  normalizeExpires,
  resolveApiBaseUrl,
  resolveMinimaxHost,
  resolveRegion,
  stripOauthPrefix,
  tokenUrl,
} from "./index.ts";

/** Write a `providers` block into the active ("personal") profile. */
function writeProvidersProfile(providers: Record<string, unknown>): void {
  writeFileSync(profilePath("personal"), JSON.stringify({ providers }), "utf8");
}

interface SeenRequest {
  url: string;
  form: URLSearchParams;
}

type Scripted = (form: URLSearchParams) => { status: number; body: Record<string, unknown> };

function scriptedFetch(script: Scripted[], seen: SeenRequest[]): typeof fetch {
  return async (input, init) => {
    const form = new URLSearchParams(typeof init?.body === "string" ? init.body : "");
    seen.push({ url: String(input), form });
    const next = script.shift();
    if (next === undefined) throw new Error("scripted fetch exhausted");
    const { status, body } = next(form);
    return new Response(JSON.stringify(body), { status });
  };
}

const NOW = 1_800_000_000_000;

function deps(fetchImpl: typeof fetch): Parameters<typeof buildMinimaxOAuth>[0] {
  return {
    region: "global",
    fetchImpl,
    sleep: async () => {},
    now: () => NOW,
  };
}

function authorizationResponse(form: URLSearchParams): {
  status: number;
  body: Record<string, unknown>;
} {
  return {
    status: 200,
    body: {
      user_code: "MMAX-1234",
      verification_uri: "https://account.minimax.io/device",
      expired_in: NOW + 600_000,
      interval: 1000,
      state: form.get("state") ?? "",
    },
  };
}

describe("sypi-minimax-oauth", () => {
  afterEach(() => {
    delete process.env["MINIMAX_API_HOST"];
  });

  it("pins endpoints to official MiniMax hosts and never presents sypi", () => {
    expect(deviceAuthUrl("global")).toBe("https://account.minimax.io/oauth2/device/code");
    expect(tokenUrl("global")).toBe("https://account.minimax.io/oauth2/token");
    expect(deviceAuthUrl("cn")).toBe("https://account.minimaxi.com/oauth2/device/code");
    expect(tokenUrl("cn")).toBe("https://account.minimaxi.com/oauth2/token");
    expect(MINIMAX_CLIENT_ID).not.toContain("sypi");
    expect(MINIMAX_OAUTH_SCOPE).toBe("group_id profile model.completion");
  });

  it("describes the login as data rather than a flow of its own", () => {
    const spec = minimaxAuthSpec("global");
    expect(spec.provider).toBe("minimax");
    expect(spec.clientId).toBe(MINIMAX_CLIENT_ID);
    expect(spec.tokenUrl).toBe(tokenUrl("global"));
    // Neither RFC-8628 nor plain RFC-6749: the exchange is the spec's own.
    expect(spec.grant.kind).toBe("custom");
    // The non-RFC token envelope and the prefixed wire key each need a hook.
    expect(spec.refresh).toBeDefined();
    expect(spec.apiKey).toBeDefined();
    expect(minimaxAuthSpec("cn").tokenUrl).toBe(tokenUrl("cn"));
  });

  it("derives region and OpenAI-compatible base URL from the resolved host", () => {
    // Empty host → global region defaults.
    expect(resolveRegion("")).toBe("global");
    expect(resolveApiBaseUrl("")).toBe("https://api.minimax.io/v1");
    // A CN host selects the cn region and is used verbatim (trailing slash trimmed).
    expect(resolveRegion("https://api.minimaxi.com")).toBe("cn");
    expect(resolveApiBaseUrl("https://api.minimaxi.com/")).toBe("https://api.minimaxi.com/v1");
  });

  it("resolves the API host from the profile, with the env as an override", () => {
    createHarness();
    // No profile, no env → region defaults (empty host).
    expect(resolveMinimaxHost()).toBe("");
    // A profile host is honored as the base and selects the region.
    writeProvidersProfile({ minimax: { host: "https://api.minimaxi.com" } });
    expect(resolveMinimaxHost()).toBe("https://api.minimaxi.com");
    expect(resolveRegion(resolveMinimaxHost())).toBe("cn");
    // The env var overrides the profile base when set.
    process.env["MINIMAX_API_HOST"] = "https://api.minimax.io";
    expect(resolveMinimaxHost()).toBe("https://api.minimax.io");
  });

  it("uses a project host only after project trust", () => {
    const h = createHarness();
    writeProvidersProfile({ minimax: { host: "https://api.minimax.io" } });
    mkdirSync(join(h.cwd, ".sypi"));
    writeFileSync(
      join(h.cwd, ".sypi", "profile.json"),
      JSON.stringify({ providers: { minimax: { host: "https://api.minimaxi.com" } } }),
    );
    expect(resolveMinimaxHost(h.cwd)).toBe("https://api.minimax.io");
    expect(resolveMinimaxHost(h.cwd, undefined, true)).toBe("https://api.minimaxi.com");
  });

  it("warns and falls back to the region default on a mistyped host", () => {
    createHarness();
    resetExtConfigWarnings();
    writeProvidersProfile({ minimax: { host: 42 } });
    const warned: string[] = [];
    expect(resolveMinimaxHost(undefined, (message) => warned.push(message))).toBe("");
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain("providers.minimax.host");
  });

  it("surfaces a mistyped host to the user once at session start", async () => {
    const h = createHarness();
    resetExtConfigWarnings();
    writeProvidersProfile({ minimax: { host: 42 } });
    await h.load(extension);
    await h.emit("session_start", {});
    const warning = h.notifications.find((n) => n.message.includes("providers.minimax.host"));
    expect(warning?.level).toBe("warning");
  });

  it("normalizes expired_in across relative seconds, epoch seconds, and epoch ms", () => {
    expect(normalizeExpires(3600, NOW)).toBe(NOW + 3_600_000);
    expect(normalizeExpires(1_800_000_100, NOW)).toBe(1_800_000_100_000);
    expect(normalizeExpires(1_800_000_100_000, NOW)).toBe(1_800_000_100_000);
  });

  it("runs the PKCE user_code login: authorize, surface code, poll to tokens", async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch(
      [
        authorizationResponse,
        () => ({ status: 200, body: { status: "pending" } }),
        () => ({
          status: 200,
          body: {
            status: "success",
            access_token: "acc",
            refresh_token: "ref",
            expired_in: 3600,
          },
        }),
      ],
      seen,
    );
    const oauth = buildMinimaxOAuth(deps(fetchImpl));
    const shown: string[] = [];
    const prompts: string[] = [];
    const creds = await oauth.login({
      onAuth: (info) => shown.push(info.url),
      onPrompt: (info) => {
        prompts.push(info.message);
      },
    });
    expect(creds).toEqual({ access: "acc", refresh: "ref", expires: NOW + 3_600_000 });
    expect(shown[0]).toBe("https://account.minimax.io/device");
    expect(prompts[0]).toContain("MMAX-1234");

    const authorize = seen[0];
    expect(authorize?.url).toBe("https://account.minimax.io/oauth2/device/code");
    expect(authorize?.form.get("client_id")).toBe(MINIMAX_CLIENT_ID);
    expect(authorize?.form.get("code_challenge_method")).toBe("S256");
    expect(authorize?.form.get("scope")).toBe(MINIMAX_OAUTH_SCOPE);
    const poll = seen[1];
    expect(poll?.url).toBe("https://account.minimax.io/oauth2/token");
    expect(poll?.form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:user_code");
    expect(poll?.form.get("user_code")).toBe("MMAX-1234");
    expect(poll?.form.get("code_verifier")).not.toBeNull();
  });

  it("rejects an authorization response with a mismatched state", async () => {
    const fetchImpl = scriptedFetch(
      [
        () => ({
          status: 200,
          body: {
            user_code: "MMAX-1234",
            verification_uri: "https://account.minimax.io/device",
            expired_in: NOW + 600_000,
            state: "tampered",
          },
        }),
      ],
      [],
    );
    const oauth = buildMinimaxOAuth(deps(fetchImpl));
    await expect(oauth.login({ onAuth: () => {} })).rejects.toThrow(/state mismatch/);
  });

  it("throws when the token poll reports an error status", async () => {
    const fetchImpl = scriptedFetch(
      [authorizationResponse, () => ({ status: 200, body: { status: "error" } })],
      [],
    );
    const oauth = buildMinimaxOAuth(deps(fetchImpl));
    await expect(oauth.login({ onAuth: () => {} })).rejects.toThrow(/error/);
  });

  it("refreshes with the refresh_token grant and keeps the old refresh on rotation-less responses", async () => {
    const seen: SeenRequest[] = [];
    const fetchImpl = scriptedFetch(
      [
        () => ({
          status: 200,
          body: { status: "success", access_token: "acc2", expired_in: 60 },
        }),
      ],
      seen,
    );
    const oauth = buildMinimaxOAuth(deps(fetchImpl));
    const refreshed = await oauth.refreshToken({ access: "old", refresh: "keep-me" });
    expect(refreshed).toEqual({ access: "acc2", refresh: "keep-me", expires: NOW + 60_000 });
    expect(seen[0]?.form.get("grant_type")).toBe("refresh_token");
    expect(seen[0]?.form.get("refresh_token")).toBe("keep-me");

    const unchanged = await oauth.refreshToken({ access: "only" });
    expect(unchanged).toEqual({ access: "only" });
  });

  it("strips an accidental oauth: prefix from stored keys", () => {
    expect(stripOauthPrefix("oauth:sk-cp-abc")).toBe("sk-cp-abc");
    expect(stripOauthPrefix("sk-api-abc")).toBe("sk-api-abc");
    const oauth = buildMinimaxOAuth(deps(fetch));
    expect(oauth.getApiKey({ access: "oauth:tok" })).toBe("tok");
  });

  it("builds the catalog on the OpenAI-compatible endpoint, never /anthropic", () => {
    const models = buildMinimaxModels("https://api.minimax.io/v1");
    expect(models.map((model) => model.id)).toEqual([
      "MiniMax-M3",
      "MiniMax-M2.7",
      "MiniMax-M2.7-highspeed",
    ]);
    for (const model of models) {
      expect(model.api).toBe("openai-completions");
      expect(model.baseUrl).toBe("https://api.minimax.io/v1");
      expect(model.baseUrl).not.toContain("/anthropic");
    }
  });

  it("loads as an extension and records its spec in the central inventory", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
    const spec = providerAuthSpec("minimax");
    expect(spec?.clientId).toBe(MINIMAX_CLIENT_ID);
    expect(spec?.grant.kind).toBe("custom");
  });
});
