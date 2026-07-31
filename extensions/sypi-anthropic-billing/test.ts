import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import type { RawMessageStreamEvent } from "@anthropic-ai/sdk/resources/messages";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Message,
  Model,
  Tool,
} from "@synthryn/sypi-ai/compat";
import { ModelRuntime } from "@synthryn/sypi-coding-agent";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension, {
  anthropicAuthSpec,
  buildAnthropicOAuth,
  buildProviderConfig,
  CACHE_ATTRIBUTION_ENTRY,
  collectAnthropicModels,
  createAttributionSink,
  readIdentityRunState,
} from "./index.ts";
import * as ccSeed from "../../core/cc-seed.ts";
import { providerAuthSpec } from "../../core/provider-auth.ts";
import {
  cacheDollars,
  CacheAttributionTracker,
  diffCause,
  fingerprintPayload,
  formatAttributionLine,
  segmentHash,
  type AttributionSample,
  type CacheAttributionEntry,
  type RequestFingerprint,
} from "./cache-attribution.ts";
import {
  type IdentityObservation,
  onIdentityObservation,
  REDACTED_HEADER_VALUE,
  resetIdentityWitness,
} from "../../core/identity-witness.ts";
import { authPath } from "../../core/paths.ts";
import { resetExtConfigWarnings, setActiveProfile, writeProfile } from "../../core/profile.ts";
import {
  AUTHORIZE_URL,
  CLAUDE_CODE_VERSION_FALLBACK,
  CLIENT_ID,
  computeUserAgent,
  getUserAgent,
  isClaudeOAuthAccessToken,
  loginAnthropic,
  makeAuthorizeUrl,
  parseAuthInput,
  REDIRECT_URI,
  refreshAnthropicToken,
  SCOPES,
  TOKEN_URL,
  type AuthTransport,
  type CallbackServer,
} from "./auth.ts";
import {
  CLAUDE_CODE_TOOL_NAMES,
  convertPiMessagesToAnthropic,
  convertPiToolsToAnthropic,
  toClaudeCodeToolName,
} from "./convert.ts";
import {
  anthropicConfigBlock,
  buildAnthropicSystemPrompt,
  CLAUDE_AGENT_IDENTITY,
  CLAUDE_CODE_IDENTITY,
  CLAUDE_CODE_IDENTITY_SDK_APPENDED,
  DEFAULT_REWRITE_MODE,
  resetIdentityRunState,
  resetRewriteModeEnvWarning,
  resolveRewriteMode,
  selectIdentityBlock,
  setIdentityRunState,
  REWRITE_MODE_ENV,
  sanitizeSystemText,
} from "./prompt.ts";
import { loadTokens, tokensPath, type AnthropicCredentials } from "./store.ts";
import {
  ADAPTIVE_THINKING_OAUTH_BETAS,
  buildAnthropicOAuthStream,
  defaultStreamDeps,
  makeDefaultHeaders,
  REQUIRED_OAUTH_BETAS,
  type StreamClientConfig,
  type StreamDeps,
  type StreamRequest,
} from "./stream.ts";

const OAT = "sk-ant-oat01-test-access";

/**
 * Shape check for the call sites that read a runtime-resolved UA. The trailing
 * segments come from the ambient environment, so they stay open here to keep
 * these assertions hermetic; the exact bytes are pinned against the recorded
 * first-party sample below, with the environment injected.
 */
const USER_AGENT_PATTERN = /^claude-cli\/\d+\.\d+\.\d+ \(external, [^)]+\)$/;

/**
 * Recorded verbatim from the officially installed client (2.1.220), which
 * composes `claude-cli/${VERSION} (external, ${CLAUDE_CODE_ENTRYPOINT ?? "cli"}
 * ${agentSdk}${clientApp}${workload})`. This is the sample the composition is
 * pinned against so it cannot silently drift.
 */
const RECORDED_FIRST_PARTY_USER_AGENT = "claude-cli/2.1.220 (external, cli)";
const RECORDED_FIRST_PARTY_VERSION = "2.1.220";

/** Environment with every User-Agent segment unset (a plain CLI invocation). */
const BARE_ENV: NodeJS.ProcessEnv = {};

const failingFetch: typeof fetch = () => Promise.reject(new Error("offline"));

interface RecordedFetch {
  url: string;
  init: RequestInit;
}

function scriptedFetch(
  responses: Array<{ status: number; body: unknown }>,
  seen: RecordedFetch[],
): typeof fetch {
  return (input, init) => {
    seen.push({ url: String(input), init: init ?? {} });
    const next = responses.shift();
    if (next === undefined) throw new Error("scripted fetch exhausted");
    return Promise.resolve(
      new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { "x-should-retry": "false" },
      }),
    );
  };
}

function transport(overrides: AuthTransport): AuthTransport {
  return {
    now: () => 1_000_000,
    random: (size) => Buffer.alloc(size, 7),
    sleep: () => Promise.resolve(),
    ...overrides,
  };
}

function bodyOf(record: RecordedFetch): Record<string, unknown> {
  return JSON.parse(String(record.init.body)) as Record<string, unknown>;
}

const EXPECTED_STATE = Buffer.alloc(16, 7).toString("hex");

function fakeCallbackServer(code: string): (state: string) => Promise<CallbackServer> {
  return (state) =>
    Promise.resolve({
      redirectUri: "http://localhost:53692/callback",
      wait: () => Promise.resolve(`http://localhost:53692/callback?code=${code}&state=${state}`),
      cancel: () => {},
    });
}

describe("first-party identity constants", () => {
  it("pins Anthropic's official client id, endpoints, and UA", () => {
    expect(CLIENT_ID).toBe("9d1c250a-e61b-44d9-88ed-5944d1962f5e");
    expect(AUTHORIZE_URL).toBe("https://claude.ai/oauth/authorize");
    expect(TOKEN_URL).toBe("https://platform.claude.com/v1/oauth/token");
    expect(REDIRECT_URI).toBe("https://platform.claude.com/oauth/code/callback");
    expect(CLAUDE_CODE_VERSION_FALLBACK).toBe("2.1.97");
    expect(getUserAgent()).toMatch(USER_AGENT_PATTERN);
    expect(REQUIRED_OAUTH_BETAS).toContain("oauth-2025-04-20");
    expect(REQUIRED_OAUTH_BETAS).toContain("claude-code-20250219");
    const userAgent = getUserAgent();
    const everything = JSON.stringify({ CLIENT_ID, AUTHORIZE_URL, TOKEN_URL, SCOPES, userAgent });
    expect(everything.toLowerCase()).not.toContain("sypi");
  });

  it("detects Claude subscription OAuth tokens", () => {
    expect(isClaudeOAuthAccessToken(OAT)).toBe(true);
    expect(isClaudeOAuthAccessToken("sk-ant-api03-key")).toBe(false);
  });
});

describe("user agent (runtime version)", () => {
  it("reproduces the recorded first-party value byte for byte", () => {
    expect(computeUserAgent(() => RECORDED_FIRST_PARTY_VERSION, BARE_ENV)).toBe(
      RECORDED_FIRST_PARTY_USER_AGENT,
    );
  });

  it("carries the resolved version into the recorded shape", () => {
    expect(computeUserAgent(() => "2.1.211", BARE_ENV)).toBe("claude-cli/2.1.211 (external, cli)");
    expect(computeUserAgent(() => "9.9.9", BARE_ENV)).toMatch(USER_AGENT_PATTERN);
  });

  it("falls back to the pinned literal when the resolver yields nothing", () => {
    expect(computeUserAgent(() => undefined, BARE_ENV)).toBe(
      `claude-cli/${CLAUDE_CODE_VERSION_FALLBACK} (external, cli)`,
    );
    expect(computeUserAgent(() => undefined, BARE_ENV)).toBe("claude-cli/2.1.97 (external, cli)");
  });

  it("takes the entrypoint from the environment, as the official client does", () => {
    expect(computeUserAgent(() => "2.1.220", { CLAUDE_CODE_ENTRYPOINT: "sdk-ts" })).toBe(
      "claude-cli/2.1.220 (external, sdk-ts)",
    );
  });

  it("appends the agent-sdk and client-app segments in the official order", () => {
    expect(
      computeUserAgent(() => "2.1.220", {
        CLAUDE_AGENT_SDK_CLIENT_APP: "acme",
        CLAUDE_AGENT_SDK_VERSION: "0.5.1",
      }),
    ).toBe("claude-cli/2.1.220 (external, cli, agent-sdk/0.5.1, client-app/acme)");
  });

  it("treats blank environment values as unset", () => {
    expect(
      computeUserAgent(() => "2.1.220", {
        CLAUDE_AGENT_SDK_VERSION: "",
        CLAUDE_CODE_ENTRYPOINT: "   ",
      }),
    ).toBe(RECORDED_FIRST_PARTY_USER_AGENT);
  });

  it("drops an environment value that would inject a header or leak identity", () => {
    expect(computeUserAgent(() => "2.1.220", { CLAUDE_CODE_ENTRYPOINT: "cli\r\nx-evil: 1" })).toBe(
      RECORDED_FIRST_PARTY_USER_AGENT,
    );
    expect(computeUserAgent(() => "2.1.220", { CLAUDE_CODE_ENTRYPOINT: "sypi" })).toBe(
      RECORDED_FIRST_PARTY_USER_AGENT,
    );
    expect(
      computeUserAgent(() => "2.1.220", { CLAUDE_AGENT_SDK_CLIENT_APP: "pi-coding-agent" }),
    ).toBe(RECORDED_FIRST_PARTY_USER_AGENT);
  });

  it("never emits a sypi identity, resolved or fallen back", () => {
    expect(computeUserAgent(() => "2.1.211", BARE_ENV).toLowerCase()).not.toContain("sypi");
    expect(computeUserAgent(() => undefined, BARE_ENV).toLowerCase()).not.toContain("sypi");
  });

  it("resolves once and reuses the cached value", () => {
    expect(getUserAgent()).toBe(getUserAgent());
    expect(getUserAgent()).toMatch(USER_AGENT_PATTERN);
  });
});

describe("login flow", () => {
  let h: Harness;
  beforeEach(() => {
    h = createHarness();
  });

  it("runs browser login via the local callback and exchanges the code", async () => {
    const seen: RecordedFetch[] = [];
    const fetchImpl = scriptedFetch(
      [{ status: 200, body: { access_token: OAT, refresh_token: "rt-1", expires_in: 3600 } }],
      seen,
    );
    const shown: string[] = [];
    const creds = await loginAnthropic(
      {
        onAuth: (info) => shown.push(info.url),
        onPrompt: () => Promise.reject(new Error("prompt should not be needed")),
      },
      transport({ fetchImpl, openCallbackServer: fakeCallbackServer("authcode") }),
    );

    expect(creds).toEqual({
      access: OAT,
      refresh: "rt-1",
      expires: 1_000_000 + 3_600_000 - 300_000,
    });

    const authorize = new URL(shown[0] ?? "");
    expect(shown).toHaveLength(1);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(AUTHORIZE_URL);
    expect(authorize.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(authorize.searchParams.get("code")).toBe("true");
    expect(authorize.searchParams.get("scope")).toBe(SCOPES);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("state")).toBe(EXPECTED_STATE);
    expect(authorize.searchParams.get("redirect_uri")).toBe("http://localhost:53692/callback");

    expect(seen[0]?.url).toBe(TOKEN_URL);
    const body = bodyOf(seen[0] ?? { url: "", init: {} });
    expect(body).toEqual({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code: "authcode",
      state: EXPECTED_STATE,
      redirect_uri: "http://localhost:53692/callback",
      code_verifier: Buffer.alloc(32, 7).toString("base64url"),
    });
    expect(JSON.stringify(body).toLowerCase()).not.toContain("sypi");

    // Tokens land in the sypi store (temp PI_CODING_AGENT_DIR) with 0600.
    expect(tokensPath().startsWith(h.home)).toBe(true);
    expect(loadTokens()).toEqual(creds);
    expect(statSync(tokensPath()).mode & 0o777).toBe(0o600);
  });

  it("falls back to the hosted callback page and manual paste", async () => {
    const seen: RecordedFetch[] = [];
    const fetchImpl = scriptedFetch(
      [{ status: 200, body: { access_token: OAT, refresh_token: "rt-1", expires_in: 60 } }],
      seen,
    );
    const shown: string[] = [];
    const creds = await loginAnthropic(
      {
        onAuth: (info) => shown.push(info.url),
        onPrompt: () => Promise.resolve(`pastedcode#${EXPECTED_STATE}`),
      },
      transport({
        fetchImpl,
        openCallbackServer: () => Promise.reject(new Error("port busy")),
        persist: () => {},
      }),
    );
    expect(creds.access).toBe(OAT);
    expect(shown).toHaveLength(1);
    expect(new URL(shown[0] ?? "").searchParams.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(bodyOf(seen[0] ?? { url: "", init: {} })["redirect_uri"]).toBe(REDIRECT_URI);
  });

  it("rejects a state mismatch", async () => {
    await expect(
      loginAnthropic(
        { onAuth: () => {}, onPrompt: () => Promise.resolve("code#wrong-state") },
        transport({
          fetchImpl: scriptedFetch([], []),
          openCallbackServer: () => Promise.reject(new Error("no server")),
          persist: () => {},
        }),
      ),
    ).rejects.toThrow(/state mismatch/i);
  });

  it("parses every supported callback input shape", () => {
    expect(parseAuthInput("https://x.test/cb?code=c1&state=s1")).toEqual({
      code: "c1",
      state: "s1",
    });
    expect(parseAuthInput(" c2#s2 ")).toEqual({ code: "c2", state: "s2" });
    expect(parseAuthInput("code=c3&state=s3")).toEqual({ code: "c3", state: "s3" });
    expect(parseAuthInput("garbage")).toBeUndefined();
  });

  it("builds authorize URLs that never mention sypi", () => {
    const url = makeAuthorizeUrl("challenge", "state", REDIRECT_URI);
    expect(url.toLowerCase()).not.toContain("sypi");
  });
});

describe("token refresh", () => {
  const creds: AnthropicCredentials = { access: OAT, refresh: "rt-old", expires: 2_000_000 };

  it("refreshes and rotates the refresh token", async () => {
    const seen: RecordedFetch[] = [];
    const saved: AnthropicCredentials[] = [];
    const next = await refreshAnthropicToken(
      creds,
      transport({
        fetchImpl: scriptedFetch(
          [
            {
              status: 200,
              body: {
                access_token: "sk-ant-oat01-next",
                refresh_token: "rt-new",
                expires_in: 3600,
              },
            },
          ],
          seen,
        ),
        persist: (value) => saved.push(value),
      }),
    );
    expect(next).toEqual({
      access: "sk-ant-oat01-next",
      refresh: "rt-new",
      expires: 1_000_000 + 3_600_000 - 300_000,
    });
    expect(saved).toEqual([next]);
    expect(bodyOf(seen[0] ?? { url: "", init: {} })).toEqual({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: "rt-old",
    });
  });

  it("keeps the old refresh token when the response omits one", async () => {
    const next = await refreshAnthropicToken(
      creds,
      transport({
        fetchImpl: scriptedFetch(
          [{ status: 200, body: { access_token: "a2", expires_in: 60 } }],
          [],
        ),
        persist: () => {},
      }),
    );
    expect(next.refresh).toBe("rt-old");
  });

  it("grants a short grace window when refresh fails but the token is valid", async () => {
    const next = await refreshAnthropicToken(
      creds,
      transport({ fetchImpl: failingFetch, persist: () => {} }),
    );
    expect(next).toEqual({ ...creds, expires: 1_000_000 + 30_000 });
  });

  it("throws when refresh fails and the token is already expired", async () => {
    const expired: AnthropicCredentials = { ...creds, expires: 1 };
    await expect(
      refreshAnthropicToken(expired, transport({ fetchImpl: failingFetch, persist: () => {} })),
    ).rejects.toThrow("offline");
  });
});

describe("declared login compiled by core/provider-auth", () => {
  const creds: AnthropicCredentials = { access: OAT, refresh: "rt-old", expires: 2_000_000 };

  it("runs the browser login through the compiled trio with identical wire bytes", async () => {
    const seen: RecordedFetch[] = [];
    const saved: AnthropicCredentials[] = [];
    const oauth = buildAnthropicOAuth({
      ...transport({ persist: (value) => saved.push(value) }),
      fetchImpl: scriptedFetch(
        [{ status: 200, body: { access_token: OAT, refresh_token: "rt-1", expires_in: 3600 } }],
        seen,
      ),
      openCallbackServer: fakeCallbackServer("authcode"),
    });
    const shown: string[] = [];
    const result = await oauth.login({
      onAuth: (info) => shown.push(info.url),
      onPrompt: () => Promise.reject(new Error("prompt should not be needed")),
    });

    expect(result).toEqual({
      access: OAT,
      refresh: "rt-1",
      expires: 1_000_000 + 3_600_000 - 300_000,
    });
    expect(saved).toEqual([result]);
    expect(shown).toHaveLength(1);
    expect(new URL(shown[0] ?? "").searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(seen[0]?.url).toBe(TOKEN_URL);
    expect(bodyOf(seen[0] ?? { url: "", init: {} })).toEqual({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code: "authcode",
      state: EXPECTED_STATE,
      redirect_uri: "http://localhost:53692/callback",
      code_verifier: Buffer.alloc(32, 7).toString("base64url"),
    });
  });

  it("preserves the manual-paste race and 0600 store through the compiled login", async () => {
    const h = createHarness();
    const seen: RecordedFetch[] = [];
    let finishWait: ((value: string | null) => void) | undefined;
    const wait = new Promise<string | null>((resolve) => {
      finishWait = resolve;
    });
    let canceled = false;
    const oauth = buildAnthropicOAuth({
      ...transport({}),
      fetchImpl: scriptedFetch(
        [{ status: 200, body: { access_token: OAT, refresh_token: "rt-1", expires_in: 60 } }],
        seen,
      ),
      openCallbackServer: () =>
        Promise.resolve({
          redirectUri: "http://localhost:53692/callback",
          wait: () => wait,
          cancel: () => {
            canceled = true;
            finishWait?.(null);
          },
        }),
    });

    const result = await oauth.login({
      onAuth: () => {},
      onPrompt: () => Promise.reject(new Error("fallback prompt should not be needed")),
      onManualCodeInput: () => Promise.resolve(`pastedcode#${EXPECTED_STATE}`),
    });

    expect(canceled).toBe(true);
    expect(bodyOf(seen[0] ?? { url: "", init: {} })).toMatchObject({
      code: "pastedcode",
      redirect_uri: "http://localhost:53692/callback",
    });
    expect(tokensPath().startsWith(h.home)).toBe(true);
    expect(loadTokens()).toEqual(result);
    expect(statSync(tokensPath()).mode & 0o777).toBe(0o600);
  });

  it("refreshes through the compiled trio, keeping the grace window", async () => {
    const oauth = buildAnthropicOAuth({
      ...transport({ persist: () => {} }),
      fetchImpl: failingFetch,
    });
    await expect(oauth.refreshToken(creds)).resolves.toEqual({
      ...creds,
      expires: 1_000_000 + 30_000,
    });
  });

  it("carries the injected sleep into the refresh retry backoff", async () => {
    const slept: number[] = [];
    const responses = [
      new Response("busy", { status: 429, headers: { "retry-after": "2" } }),
      new Response(JSON.stringify({ access_token: "a2", refresh_token: "rt-new" }), {
        status: 200,
      }),
    ];
    const oauth = buildAnthropicOAuth({
      ...transport({ persist: () => {} }),
      sleep: (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
      fetchImpl: () => {
        const next = responses.shift();
        if (next === undefined) throw new Error("scripted fetch exhausted");
        return Promise.resolve(next);
      },
    });
    const next = await oauth.refreshToken(creds);
    expect(next.access).toBe("a2");
    expect(slept).toEqual([2000]);
  });

  it("short-circuits a credential with no refresh token without a request", async () => {
    const seen: RecordedFetch[] = [];
    const oauth = buildAnthropicOAuth({
      ...transport({ persist: () => {} }),
      fetchImpl: scriptedFetch([], seen),
    });
    await expect(oauth.refreshToken({ access: "only" })).resolves.toEqual({ access: "only" });
    expect(seen).toHaveLength(0);
  });

  it("declares the identity constants and derives the api key from access", () => {
    const spec = anthropicAuthSpec();
    expect(spec.provider).toBe("anthropic");
    expect(spec.clientId).toBe(CLIENT_ID);
    expect(spec.tokenUrl).toBe(TOKEN_URL);
    expect(spec.grant.kind).toBe("custom");
    expect(spec.identity).toBeUndefined();
    const oauth = buildAnthropicOAuth();
    expect(oauth.name).toBe("Claude Pro/Max (sypi)");
    expect(oauth.getApiKey(creds)).toBe(OAT);
  });

  it("loads as an extension and records its spec in the central inventory", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
    const spec = providerAuthSpec("anthropic");
    expect(spec?.clientId).toBe(CLIENT_ID);
    expect(spec?.grant.kind).toBe("custom");
  });
});

describe("identity block selection", () => {
  // Recorded verbatim from the installed official client (2.1.220), whose own
  // selector returns one of exactly these three. Byte-exact, not paraphrased.
  const INTERACTIVE = "You are Claude Code, Anthropic's official CLI for Claude.";
  const SDK_APPENDED =
    "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.";
  const SDK_BARE = "You are a Claude agent, built on Anthropic's Claude Agent SDK.";

  afterEach(() => {
    resetIdentityRunState();
  });

  it("pins all three first-party variants byte for byte", () => {
    expect(CLAUDE_CODE_IDENTITY).toBe(INTERACTIVE);
    expect(CLAUDE_CODE_IDENTITY_SDK_APPENDED).toBe(SDK_APPENDED);
    expect(CLAUDE_AGENT_IDENTITY).toBe(SDK_BARE);
    // The appended variant replaces the interactive one's final period.
    expect(SDK_APPENDED).toBe(`${INTERACTIVE.slice(0, -1)}, running within the Claude Agent SDK.`);
    expect(new Set([INTERACTIVE, SDK_APPENDED, SDK_BARE]).size).toBe(3);
  });

  it("selects each variant from the run state, matching the official branching", () => {
    const cases: Array<[boolean, boolean, string]> = [
      [false, false, INTERACTIVE],
      [false, true, INTERACTIVE],
      [true, false, SDK_BARE],
      [true, true, SDK_APPENDED],
    ];
    for (const [nonInteractive, hasAppendSystemPrompt, expected] of cases) {
      expect(selectIdentityBlock({ nonInteractive, hasAppendSystemPrompt })).toBe(expected);
    }
  });

  it("defaults to the interactive variant before any turn is observed", () => {
    expect(selectIdentityBlock()).toBe(INTERACTIVE);
    expect(buildAnthropicSystemPrompt(undefined, true)?.[0]?.text).toBe(INTERACTIVE);
  });

  it("carries the selected variant into the outgoing system blocks", () => {
    setIdentityRunState({ nonInteractive: true, hasAppendSystemPrompt: false });
    expect(buildAnthropicSystemPrompt("Be brief.", true)?.[0]?.text).toBe(SDK_BARE);
    setIdentityRunState({ nonInteractive: true, hasAppendSystemPrompt: true });
    expect(buildAnthropicSystemPrompt("Be brief.", true)?.[0]?.text).toBe(SDK_APPENDED);
  });

  it("never adds an identity block to an API-key request", () => {
    setIdentityRunState({ nonInteractive: true, hasAppendSystemPrompt: true });
    const blocks = buildAnthropicSystemPrompt("Be brief.", false);
    expect(blocks).toHaveLength(1);
    expect(blocks?.[0]?.text).toBe("Be brief.");
  });

  it("resets to the interactive default", () => {
    setIdentityRunState({ nonInteractive: true, hasAppendSystemPrompt: false });
    resetIdentityRunState();
    expect(selectIdentityBlock()).toBe(INTERACTIVE);
  });
});

describe("identity run state read from the host", () => {
  const cwd = "/tmp/project";

  it("treats a UI-less run as non-interactive and a UI-bearing one as interactive", () => {
    expect(readIdentityRunState({ cwd }, { hasUI: false }).nonInteractive).toBe(true);
    expect(readIdentityRunState({ cwd }, { hasUI: true }).nonInteractive).toBe(false);
  });

  it("reports an appended system prompt only when it carries text", () => {
    expect(readIdentityRunState({ cwd }, { hasUI: false }).hasAppendSystemPrompt).toBe(false);
    expect(
      readIdentityRunState({ cwd, appendSystemPrompt: "   " }, { hasUI: false })
        .hasAppendSystemPrompt,
    ).toBe(false);
    expect(
      readIdentityRunState({ cwd, appendSystemPrompt: "extra" }, { hasUI: false })
        .hasAppendSystemPrompt,
    ).toBe(true);
  });

  it("does not treat a replacing custom prompt as an appended one", () => {
    expect(
      readIdentityRunState({ cwd, customPrompt: "replaced" }, { hasUI: false })
        .hasAppendSystemPrompt,
    ).toBe(false);
  });

  it("selects the headless variant end to end from a UI-less turn", () => {
    setIdentityRunState(readIdentityRunState({ cwd }, { hasUI: false }));
    expect(buildAnthropicSystemPrompt(undefined, true)?.[0]?.text).toBe(
      "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
    );
    resetIdentityRunState();
  });

  it("picks the variant up from a real turn event on the loaded extension", async () => {
    const h = createHarness();
    h.hasUI = false;
    h.mode = "print";
    await h.load(extension);
    await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "go",
      systemPrompt: "assembled",
      systemPromptOptions: { cwd },
    });
    expect(buildAnthropicSystemPrompt(undefined, true)?.[0]?.text).toBe(
      "You are a Claude agent, built on Anthropic's Claude Agent SDK.",
    );

    await h.emit("before_agent_start", {
      type: "before_agent_start",
      prompt: "go",
      systemPrompt: "assembled",
      systemPromptOptions: { cwd, appendSystemPrompt: "house rules" },
    });
    expect(buildAnthropicSystemPrompt(undefined, true)?.[0]?.text).toBe(
      "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.",
    );
    resetIdentityRunState();
  });
});

describe("system prompt shaping", () => {
  const piPrompt = "You are Pi, a coding agent.\n\nSee pi-coding-agent docs.\n\nUse pi tools well.";

  it("leads with the Claude Code identity and scrubs Pi on OAuth", () => {
    const blocks = buildAnthropicSystemPrompt(piPrompt, true);
    expect(blocks?.[0]).toEqual({
      type: "text",
      text: CLAUDE_CODE_IDENTITY,
      cache_control: { type: "ephemeral" },
    });
    expect(blocks?.[1]?.text).toBe("Use Claude Code tools well.");
    expect(JSON.stringify(blocks)).not.toContain("sypi");
  });

  it("leaves API-key prompts untouched apart from surrogate sanitizing", () => {
    const blocks = buildAnthropicSystemPrompt(piPrompt, false);
    expect(blocks?.[0]?.text).toBe(piPrompt);
  });

  it("emits only the identity block when the prompt is empty", () => {
    const blocks = buildAnthropicSystemPrompt(undefined, true);
    expect(blocks).toHaveLength(1);
    expect(blocks?.[0]?.text).toBe(CLAUDE_CODE_IDENTITY);
  });

  it("applies each rewrite mode to the system text", () => {
    const text = "pi runs /usr/bin/pi daily";
    expect(sanitizeSystemText(text)).toBe("Claude Code runs /usr/bin/Claude Code daily");
    expect(sanitizeSystemText(text, "aggressive")).toBe(
      "Claude Code runs /usr/bin/Claude Code daily",
    );
    expect(sanitizeSystemText(text, "path-safe")).toBe("Claude Code runs /usr/bin/pi daily");
    expect(sanitizeSystemText(text, "off")).toBe(text);
  });
});

describe("rewrite-mode resolution (profile-first, env override)", () => {
  beforeEach(() => {
    resetExtConfigWarnings();
    resetRewriteModeEnvWarning();
  });

  it("honors the profile value when set", () => {
    expect(resolveRewriteMode({ block: { rewriteMode: "path-safe" }, env: {} })).toBe("path-safe");
    expect(resolveRewriteMode({ block: { rewriteMode: "off" }, env: {} })).toBe("off");
  });

  it("falls back to the default when the block is absent or the key unset", () => {
    expect(resolveRewriteMode({ block: undefined, env: {} })).toBe(DEFAULT_REWRITE_MODE);
    expect(resolveRewriteMode({ block: {}, env: {} })).toBe("aggressive");
  });

  it("lets the env var override the profile value", () => {
    expect(
      resolveRewriteMode({
        block: { rewriteMode: "off" },
        env: { [REWRITE_MODE_ENV]: "path-safe" },
      }),
    ).toBe("path-safe");
  });

  it("warns once and falls back to the default on a bad profile value", () => {
    const warnings: { message: string; key: string }[] = [];
    const onBadKey = (message: string, key: string): void => {
      warnings.push({ message, key });
    };
    expect(resolveRewriteMode({ block: { rewriteMode: "nope" }, env: {}, onBadKey })).toBe(
      DEFAULT_REWRITE_MODE,
    );
    // A second read of the same bad value does not re-warn (once per session).
    expect(resolveRewriteMode({ block: { rewriteMode: "nope" }, env: {}, onBadKey })).toBe(
      DEFAULT_REWRITE_MODE,
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.key).toBe("rewriteMode");
    expect(warnings[0]?.message).toContain("anthropic.rewriteMode");
    expect(warnings[0]?.message).toContain("nope");
  });

  it("warns once and keeps the profile value on a bad env override", () => {
    const warnings: string[] = [];
    const onBadKey = (message: string): void => {
      warnings.push(message);
    };
    expect(
      resolveRewriteMode({
        block: { rewriteMode: "off" },
        env: { [REWRITE_MODE_ENV]: "bogus" },
        onBadKey,
      }),
    ).toBe("off");
    expect(
      resolveRewriteMode({
        block: { rewriteMode: "off" },
        env: { [REWRITE_MODE_ENV]: "bogus" },
        onBadKey,
      }),
    ).toBe("off");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(REWRITE_MODE_ENV);
    expect(warnings[0]).toContain("bogus");
  });

  it("stays silent on the request path (no onBadKey) but still falls back", () => {
    // The stream path passes no onBadKey; a bad value quietly uses the fallback
    // there (the context hook is the sole warning surface).
    expect(resolveRewriteMode({ block: { rewriteMode: "nope" }, env: {} })).toBe(
      DEFAULT_REWRITE_MODE,
    );
    expect(
      resolveRewriteMode({ block: { rewriteMode: "off" }, env: { [REWRITE_MODE_ENV]: "bad" } }),
    ).toBe("off");
  });

  it("reads the active profile's anthropic block (or undefined when unset)", () => {
    createHarness();
    expect(anthropicConfigBlock()).toBeUndefined();
    // `anthropic` is a defensively-read extension block, not on the Profile type;
    // the strict body schema is permissive so readProfile round-trips it.
    writeProfile({
      name: "personal",
      anthropic: { rewriteMode: "path-safe" },
    } as unknown as Parameters<typeof writeProfile>[0]);
    setActiveProfile("personal");
    expect(resolveRewriteMode({ block: anthropicConfigBlock(), env: {} })).toBe("path-safe");
  });

  it("surfaces a mistyped rewriteMode to the user through the context hook", async () => {
    const h = createHarness();
    writeProfile({ name: "personal", anthropic: { rewriteMode: "nope" } } as unknown as Parameters<
      typeof writeProfile
    >[0]);
    setActiveProfile("personal");
    await h.load(extension);
    await h.emit("context", { type: "context", messages: [] });
    expect(h.notifications).toHaveLength(1);
    expect(h.notifications[0]?.level).toBe("warning");
    expect(h.notifications[0]?.message).toContain("anthropic.rewriteMode");
  });
});

function assistantMessage(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
): Message {
  return {
    role: "assistant",
    content,
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-opus-4-8",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: 0,
  };
}

describe("message and tool conversion", () => {
  it("shims tool names to Claude Code casing on OAuth only", () => {
    expect(toClaudeCodeToolName("read")).toBe("Read");
    expect(toClaudeCodeToolName("custom_tool")).toBe("custom_tool");
    const tools: Tool[] = [
      {
        name: "read",
        description: "read a file",
        parameters: Type.Object({ path: Type.String() }),
      },
    ];
    expect(convertPiToolsToAnthropic(tools, true)[0]?.name).toBe("Read");
    expect(convertPiToolsToAnthropic(tools, false)[0]?.name).toBe("read");
    const schema = convertPiToolsToAnthropic(tools, true)[0];
    expect(schema && "input_schema" in schema && schema.input_schema.required).toEqual(["path"]);
  });

  it("shims the full first-party tool-name set, byte for byte", () => {
    // The canonical names the first-party client registers; the casing is the
    // wire contract, so the whole list is pinned verbatim.
    expect([...CLAUDE_CODE_TOOL_NAMES]).toEqual([
      "Read",
      "Write",
      "Edit",
      "Bash",
      "Grep",
      "Glob",
      "AskUserQuestion",
      "EnterPlanMode",
      "ExitPlanMode",
      "KillShell",
      "NotebookEdit",
      "Skill",
      "Task",
      "TaskOutput",
      "TodoWrite",
      "WebFetch",
      "WebSearch",
    ]);
    for (const name of CLAUDE_CODE_TOOL_NAMES) {
      expect(toClaudeCodeToolName(name.toLowerCase())).toBe(name);
    }
  });

  it("synthesizes error tool_results for orphan tool_use blocks", () => {
    const messages: Message[] = [
      { role: "user", content: "hi", timestamp: 0 },
      assistantMessage(
        [{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "a" } }],
        "toolUse",
      ),
      { role: "user", content: "continue anyway", timestamp: 0 },
    ];
    const params = convertPiMessagesToAnthropic(messages, true);
    expect(params.map((message) => message.role)).toEqual(["user", "assistant", "user", "user"]);
    const synthetic = params[2];
    expect(synthetic && Array.isArray(synthetic.content) && synthetic.content[0]).toMatchObject({
      type: "tool_result",
      content: "No result provided",
      is_error: true,
    });
    const assistant = params[1];
    expect(assistant && Array.isArray(assistant.content) && assistant.content[0]).toMatchObject({
      type: "tool_use",
      name: "Read",
    });
  });

  it("round-trips signed thinking blocks on tool-use turns (no 400 on turn 2)", () => {
    const messages: Message[] = [
      { role: "user", content: "go", timestamp: 0 },
      assistantMessage(
        [
          { type: "thinking", thinking: "plan the read", thinkingSignature: "sig-1" },
          { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a" } },
        ],
        "toolUse",
      ),
      {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read",
        content: [{ type: "text", text: "file body" }],
        isError: false,
        timestamp: 0,
      },
    ];
    const params = convertPiMessagesToAnthropic(messages, true);
    const assistant = params[1];
    const blocks = assistant && Array.isArray(assistant.content) ? assistant.content : [];
    expect(blocks[0]).toEqual({ type: "thinking", thinking: "plan the read", signature: "sig-1" });
    expect(blocks[1]).toMatchObject({ type: "tool_use", name: "Read" });
  });

  it("passes redacted thinking back and downgrades unsigned thinking to text", () => {
    const messages: Message[] = [
      { role: "user", content: "go", timestamp: 0 },
      assistantMessage(
        [
          {
            type: "thinking",
            thinking: "[Reasoning redacted]",
            thinkingSignature: "opaque-payload",
            redacted: true,
          },
          { type: "thinking", thinking: "unsigned tail", thinkingSignature: "" },
          { type: "thinking", thinking: "", thinkingSignature: "" }, // dropped
          { type: "text", text: "done" },
        ],
        "stop",
      ),
    ];
    const params = convertPiMessagesToAnthropic(messages, true);
    const assistant = params[1];
    const blocks = assistant && Array.isArray(assistant.content) ? assistant.content : [];
    expect(blocks).toEqual([
      { type: "redacted_thinking", data: "opaque-payload" },
      { type: "text", text: "unsigned tail" },
      { type: "text", text: "done" },
    ]);
  });

  it("drops aborted turns and completes partial tool_result runs", () => {
    const messages: Message[] = [
      { role: "user", content: "go", timestamp: 0 },
      assistantMessage([{ type: "text", text: "half" }], "aborted"),
      assistantMessage(
        [
          { type: "toolCall", id: "a", name: "read", arguments: {} },
          { type: "toolCall", id: "b", name: "bash", arguments: {} },
        ],
        "toolUse",
      ),
      {
        role: "toolResult",
        toolCallId: "a",
        toolName: "read",
        content: [{ type: "text", text: "file body" }],
        isError: false,
        timestamp: 0,
      },
    ];
    const params = convertPiMessagesToAnthropic(messages, true);
    expect(params).toHaveLength(3); // aborted turn dropped
    const results = params[2];
    expect(results && Array.isArray(results.content) ? results.content : []).toHaveLength(2);
    const blocks = results && Array.isArray(results.content) ? results.content : [];
    expect(blocks[1]).toMatchObject({ type: "tool_result", tool_use_id: "b", is_error: true });
    // Cache breakpoint on the last block of the last user message.
    expect(blocks[1]).toMatchObject({ cache_control: { type: "ephemeral" } });
  });
});

describe("request headers", () => {
  it("presents the exact Claude Code identity on OAuth requests", () => {
    const headers = makeDefaultHeaders(true);
    expect(headers["user-agent"]).toMatch(USER_AGENT_PATTERN);
    expect(headers["x-app"]).toBe("cli");
    expect(headers["anthropic-beta"]).toBe(REQUIRED_OAUTH_BETAS.join(","));
    expect(headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(JSON.stringify(headers).toLowerCase()).not.toContain("sypi");
  });

  it("sends the exact beta set the first-party client sends, per model kind", () => {
    // Byte-exact, both ways: an adaptive-thinking model has interleaved
    // thinking built in and the real client suppresses that beta for it.
    expect(makeDefaultHeaders(true, undefined, false)["anthropic-beta"]).toBe(
      "claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14",
    );
    expect(makeDefaultHeaders(true, undefined, true)["anthropic-beta"]).toBe(
      "claude-code-20250219,oauth-2025-04-20",
    );
    expect(REQUIRED_OAUTH_BETAS.join(",")).toBe(
      "claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14",
    );
    expect(ADAPTIVE_THINKING_OAUTH_BETAS.join(",")).toBe("claude-code-20250219,oauth-2025-04-20");
    // API-key requests gate the same way: the beta header is present exactly
    // for a non-adaptive model and absent entirely for an adaptive one.
    expect(makeDefaultHeaders(false, undefined, false)["anthropic-beta"]).toBe(
      "interleaved-thinking-2025-05-14",
    );
    expect("anthropic-beta" in makeDefaultHeaders(false, undefined, true)).toBe(false);
  });

  it("drops upstream auth overrides and identity leaks", () => {
    const headers = makeDefaultHeaders(true, {
      "X-Api-Key": "evil",
      Authorization: "Basic evil",
      "x-sypi-trace": "1",
      "x-title": "SyPi session",
      "x-client": "pi-coding-agent/0.80",
      "x-keep": "yes",
      "anthropic-beta": null,
    });
    expect(headers["x-keep"]).toBe("yes");
    expect(headers["x-api-key"]).toBeUndefined();
    expect(headers["authorization"]).toBeUndefined();
    expect("anthropic-beta" in headers).toBe(false); // null suppresses a default
    expect(JSON.stringify(headers).toLowerCase()).not.toContain("sypi");
    expect(JSON.stringify(headers).toLowerCase()).not.toContain("pi-coding-agent");
  });

  it("keeps API-key requests plain (no OAuth identity, key preserved)", () => {
    const headers = makeDefaultHeaders(false, { "x-api-key": "sk-ant-api03-x" });
    expect(headers["user-agent"]).toBeUndefined();
    expect(headers["x-app"]).toBeUndefined();
    expect(headers["anthropic-beta"]).toBe("interleaved-thinking-2025-05-14");
    expect(headers["x-api-key"]).toBe("sk-ant-api03-x");
  });
});

describe("identity witness (observability)", () => {
  // The production injector (defaultStreamDeps) sits below Pi's
  // `before_provider_headers` event, so this verifies the identity from the
  // observation published here. Client construction is local; no request
  // leaves the machine.
  beforeEach(() => {
    resetIdentityWitness();
  });

  it("publishes the SDK default-header map with credentials redacted (OAuth)", () => {
    const seen: IdentityObservation[] = [];
    onIdentityObservation((o) => seen.push(o));
    defaultStreamDeps().createClient({
      baseUrl: "https://api.anthropic.com",
      apiKey: OAT,
      isOAuth: true,
      defaultHeaders: makeDefaultHeaders(true),
    });
    expect(seen).toHaveLength(1);
    const observed = seen[0];
    expect(observed?.provider).toBe("anthropic");
    expect(observed?.transport).toBe("anthropic-sdk");
    expect(observed?.headers["user-agent"]).toMatch(USER_AGENT_PATTERN);
    expect(observed?.headers["x-app"]).toBe("cli");
    expect(observed?.headers["anthropic-beta"]).toBe(REQUIRED_OAUTH_BETAS.join(","));
    expect(observed?.headers["authorization"]).toBe(REDACTED_HEADER_VALUE);
    expect(JSON.stringify(observed)).not.toContain(OAT);
  });

  it("marks API-key requests with a redacted x-api-key (observer skips the OAuth UA check)", () => {
    const seen: IdentityObservation[] = [];
    onIdentityObservation((o) => seen.push(o));
    defaultStreamDeps().createClient({
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-ant-api03-secret",
      isOAuth: false,
      defaultHeaders: makeDefaultHeaders(false),
    });
    expect(seen).toHaveLength(1);
    const observed = seen[0];
    expect(observed?.headers["x-api-key"]).toBe(REDACTED_HEADER_VALUE);
    expect(observed?.headers["user-agent"]).toBeUndefined();
    expect(JSON.stringify(observed)).not.toContain("sk-ant-api03-secret");
  });
});

const model: Model<Api> = {
  id: "claude-opus-4-8",
  name: "Claude Opus 4.8",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "https://api.anthropic.com",
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  contextWindow: 1_000_000,
  maxTokens: 30_000,
};

// Scripted wire events: only the fields the handler reads are provided, so a
// single cast stands in for the SDK's full (deeply nested) event types.
const WIRE_EVENTS = [
  {
    type: "message_start",
    message: {
      usage: {
        input_tokens: 100,
        output_tokens: 1,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 7,
      },
    },
  },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello" } },
  { type: "content_block_stop", index: 0 },
  {
    type: "content_block_start",
    index: 1,
    content_block: { type: "tool_use", id: "toolu_1", name: "Read", input: {} },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "input_json_delta", partial_json: '{"path":' },
  },
  {
    type: "content_block_delta",
    index: 1,
    delta: { type: "input_json_delta", partial_json: '"a.ts"}' },
  },
  { type: "content_block_stop", index: 1 },
  {
    type: "message_delta",
    delta: { stop_reason: "tool_use", stop_sequence: null },
    usage: {
      output_tokens: 42,
      input_tokens: null,
      cache_read_input_tokens: null,
      cache_creation_input_tokens: null,
    },
  },
] as unknown as RawMessageStreamEvent[];

interface StreamCapture {
  config?: StreamClientConfig;
  request?: StreamRequest;
}

function fakeStreamDeps(events: RawMessageStreamEvent[], capture: StreamCapture): StreamDeps {
  return {
    createClient: (config) => {
      capture.config = config;
      return (request) => {
        capture.request = request;
        return Promise.resolve({
          events: (async function* () {
            for (const event of events) yield event;
          })(),
          status: 200,
          headers: { "request-id": "req_test" },
        });
      };
    },
    fallback: () => {
      throw new Error("fallback must not run for the anthropic provider");
    },
  };
}

async function collect(
  stream: AsyncIterable<AssistantMessageEvent>,
): Promise<AssistantMessageEvent[]> {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("OAuth stream handler", () => {
  const context: Context = {
    systemPrompt: "You are Pi, a coding agent.",
    messages: [{ role: "user", content: "hello", timestamp: 0 }],
    tools: [
      {
        name: "read",
        description: "read a file",
        parameters: Type.Object({ path: Type.String() }),
      },
    ],
  };

  it("suppresses the interleaved-thinking beta on an adaptive-thinking model", async () => {
    const capture: StreamCapture = {};
    const handler = buildAnthropicOAuthStream(fakeStreamDeps(WIRE_EVENTS, capture));
    const adaptive: Model<Api> = { ...model, compat: { forceAdaptiveThinking: true } };
    await collect(handler(adaptive, context, { apiKey: OAT, reasoning: "high" }));

    expect(capture.config?.defaultHeaders["anthropic-beta"]).toBe(
      ADAPTIVE_THINKING_OAUTH_BETAS.join(","),
    );
  });

  it("streams through the official client with the Claude Code identity", async () => {
    const capture: StreamCapture = {};
    const handler = buildAnthropicOAuthStream(fakeStreamDeps(WIRE_EVENTS, capture));
    const responses: Array<{ status: number }> = [];
    const events = await collect(
      handler(model, context, {
        apiKey: OAT,
        maxTokens: 30_000,
        reasoning: "high",
        onResponse: (response) => {
          responses.push({ status: response.status });
        },
      }),
    );

    // Client config: Bearer identity, official UA and betas, no sypi.
    expect(capture.config?.isOAuth).toBe(true);
    expect(capture.config?.baseUrl).toBe("https://api.anthropic.com");
    expect(capture.config?.defaultHeaders["user-agent"]).toMatch(USER_AGENT_PATTERN);
    expect(capture.config?.defaultHeaders["anthropic-beta"]).toBe(REQUIRED_OAUTH_BETAS.join(","));
    expect(JSON.stringify(capture.config).toLowerCase()).not.toContain("sypi");

    // Request shape: identity block leads, tool names shimmed, thinking on.
    const params = capture.request?.params;
    expect(params?.model).toBe("claude-opus-4-8");
    expect(Array.isArray(params?.system) ? params.system[0]?.text : undefined).toBe(
      CLAUDE_CODE_IDENTITY,
    );
    expect(params?.tools?.[0]?.name).toBe("Read");
    expect(params?.thinking).toEqual({ type: "enabled", budget_tokens: 20_480 });
    expect(JSON.stringify(params).toLowerCase()).not.toContain("sypi");

    // Streamed result: text + mapped-back tool call, usage, cost, done event.
    expect(responses).toEqual([{ status: 200 }]);
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    const message = done?.type === "done" ? done.message : undefined;
    expect(message?.stopReason).toBe("toolUse");
    expect(message?.content[0]).toEqual({ type: "text", text: "Hello" });
    expect(message?.content[1]).toEqual({
      type: "toolCall",
      id: "toolu_1",
      name: "read", // mapped back from Claude Code's "Read"
      arguments: { path: "a.ts" },
    });
    expect(message?.usage.totalTokens).toBe(100 + 42 + 5 + 7);
    expect(message?.usage.cost.total).toBeGreaterThan(0);
    expect(JSON.stringify(message?.content)).not.toContain("partialJson");
    expect(events.filter((event) => event.type === "text_delta")).toHaveLength(1);
    expect(events.filter((event) => event.type === "toolcall_delta")).toHaveLength(2);
  });

  it("captures signed and redacted thinking blocks from the wire", async () => {
    const thinkingEvents = [
      {
        type: "message_start",
        message: {
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      },
      { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "plan" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "sig-1" },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "content_block_start",
        index: 1,
        content_block: { type: "redacted_thinking", data: "opaque-payload" },
      },
      { type: "content_block_stop", index: 1 },
      { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "done" } },
      { type: "content_block_stop", index: 2 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: {
          output_tokens: 3,
          input_tokens: null,
          cache_read_input_tokens: null,
          cache_creation_input_tokens: null,
        },
      },
    ] as unknown as RawMessageStreamEvent[];
    const handler = buildAnthropicOAuthStream(fakeStreamDeps(thinkingEvents, {}));
    const events = await collect(handler(model, context, { apiKey: OAT, reasoning: "high" }));
    const done = events.at(-1);
    const message = done?.type === "done" ? done.message : undefined;
    expect(message?.content[0]).toEqual({
      type: "thinking",
      thinking: "plan",
      thinkingSignature: "sig-1",
    });
    expect(message?.content[1]).toEqual({
      type: "thinking",
      thinking: "[Reasoning redacted]",
      thinkingSignature: "opaque-payload",
      redacted: true,
    });
    expect(message?.content[2]).toEqual({ type: "text", text: "done" });
  });

  it("keeps API-key requests un-shimmed", async () => {
    const capture: StreamCapture = {};
    const handler = buildAnthropicOAuthStream(fakeStreamDeps(WIRE_EVENTS, capture));
    await collect(handler(model, context, { apiKey: "sk-ant-api03-key" }));
    expect(capture.config?.isOAuth).toBe(false);
    const params = capture.request?.params;
    expect(Array.isArray(params?.system) ? params.system[0]?.text : undefined).toBe(
      "You are Pi, a coding agent.",
    );
    expect(params?.tools?.[0]?.name).toBe("read");
  });

  it("errors without credentials, pointing at /login", async () => {
    const handler = buildAnthropicOAuthStream(fakeStreamDeps([], {}));
    const events = await collect(handler(model, context, {}));
    const last = events.at(-1);
    expect(last?.type).toBe("error");
    expect(last?.type === "error" ? last.error.errorMessage : "").toContain("/login");
  });

  it("delegates non-anthropic providers to the stock implementation", () => {
    let delegated = 0;
    const deps: StreamDeps = {
      createClient: () => {
        throw new Error("must not build a client for other providers");
      },
      fallback: (fallbackModel) => {
        delegated += 1;
        expect(fallbackModel.provider).toBe("github-copilot");
        // The fake stream is only identity-checked, never consumed.
        return { sentinel: true } as unknown as ReturnType<StreamDeps["fallback"]>;
      },
    };
    const handler = buildAnthropicOAuthStream(deps);
    const copilot: Model<Api> = { ...model, provider: "github-copilot" };
    handler(copilot, context, { apiKey: "x" });
    expect(delegated).toBe(1);
  });
});

describe("provider registration", () => {
  beforeEach(() => {
    createHarness(); // temp PI_CODING_AGENT_DIR for the model registry
  });

  it("registers a full anthropic provider (models, oauth, streamSimple)", () => {
    const config = buildProviderConfig(fakeStreamDeps([], {}));
    expect(config.baseUrl).toBe("https://api.anthropic.com");
    expect(config.api).toBe("anthropic-messages");
    expect(typeof config.streamSimple).toBe("function");
    const ids = (config.models ?? []).map((entry) => entry.id);
    expect(ids).toContain("claude-opus-4-8");
    expect(ids).toContain("claude-fable-5");
    const oauth = buildAnthropicOAuth();
    expect(oauth.name).toContain("Claude Pro/Max");
    const creds: AnthropicCredentials = { access: OAT, refresh: "r", expires: 1 };
    // getApiKey is synchronous and pure; it must hand Pi the access token.
    expect(oauth.getApiKey(creds)).toBe(OAT);
  });

  it("collects host-catalog models and fills in the additions once", async () => {
    const models = await collectAnthropicModels();
    const fable = models.filter((entry) => entry.id === "claude-fable-5");
    expect(fable).toHaveLength(1);
    // The vendored catalog is readable, so the list is the real catalog plus
    // the additions, more than the additions alone.
    expect(models.length).toBeGreaterThan(2);
    expect(
      models.every((entry) => entry.api === "anthropic-messages" || entry.api !== undefined),
    ).toBe(true);
  });

  it("still registers the additions when the host catalog cannot be read", async () => {
    const spy = vi.spyOn(ModelRuntime, "create").mockRejectedValue(new Error("catalog unreadable"));
    try {
      const models = await collectAnthropicModels();
      expect(models.map((entry) => entry.id).toSorted()).toEqual([
        "claude-fable-5",
        "claude-opus-4-8",
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("loads as an extension and replaces the anthropic provider in two phases", async () => {
    const registered: { name: string; modelCount: number }[] = [];
    const fakePi = {
      registerProvider: (name: string, config: { models?: unknown[] }) => {
        registered.push({ name, modelCount: config.models?.length ?? 0 });
      },
      registerEntryRenderer: () => {},
      on: () => {},
    } as unknown as Parameters<typeof extension>[0];
    extension(fakePi);
    // Phase 1 is synchronous; the provider is usable immediately.
    expect(registered).toHaveLength(1);
    expect(registered[0]?.name).toBe("anthropic");
    // Phase 2 re-registers with the host catalog once the async read lands.
    await vi.waitFor(() => {
      expect(registered).toHaveLength(2);
    });
    expect(registered[1]?.name).toBe("anthropic");
    // On this dev host the catalog is readable → phase 2 carries MORE models
    // than the phase-1 additions-only seed.
    expect(registered[1]?.modelCount ?? 0).toBeGreaterThan(registered[0]?.modelCount ?? 0);
  });

  it("loads under the shared harness without throwing", async () => {
    const h = createHarness();
    await expect(h.load(extension)).resolves.toBeUndefined();
  });
});

const COST = { input: 5, cacheRead: 0.5, cacheWrite: 6.25 };

function seedPersonalProfile(cacheAttribution: boolean): void {
  writeProfile({ name: "personal", ...(cacheAttribution ? { cacheAttribution: true } : {}) });
  setActiveProfile("personal");
}

function usage(
  cacheRead: number,
  cacheWrite: number,
  input = 100,
): {
  cacheReadTokens: number;
  cacheWriteTokens: number;
  inputTokens: number;
} {
  return { cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, inputTokens: input };
}

function fp(overrides: Partial<RequestFingerprint> = {}): RequestFingerprint {
  return {
    model: "claude-opus-4-8",
    thinking: "",
    system: "sys0",
    tools: "tools0",
    messages: ["m0", "m1"],
    ...overrides,
  };
}

describe("cache-attribution: fingerprint strips cache_control", () => {
  it("hashes a system block identically with or without a cache_control breakpoint", () => {
    const withBreak = [
      { type: "text", text: "You are Claude Code.", cache_control: { type: "ephemeral" } },
    ];
    const withoutBreak = [{ type: "text", text: "You are Claude Code." }];
    expect(segmentHash(withBreak)).toBe(segmentHash(withoutBreak));
  });

  it("hashes a message identically when only the breakpoint moved", () => {
    const turnA = {
      role: "user",
      content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }],
    };
    const turnB = { role: "user", content: [{ type: "text", text: "hi" }] };
    expect(segmentHash(turnA)).toBe(segmentHash(turnB));
  });

  it("still detects a real text change (breakpoint stripping is not content-blind)", () => {
    expect(segmentHash({ text: "a" })).not.toBe(segmentHash({ text: "b" }));
  });

  it("fingerprints each message separately, in order", () => {
    const print = fingerprintPayload({
      model: "m",
      thinking: "",
      system: [{ type: "text", text: "s", cache_control: { type: "ephemeral" } }],
      tools: [{ name: "Read" }],
      messages: [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
      ],
    });
    expect(print.messages).toHaveLength(2);
    expect(print.messages[0]).not.toBe(print.messages[1]);
  });
});

describe("cache-attribution: diffCause names the miss", () => {
  it("first turn has no prior fingerprint", () => {
    expect(diffCause(undefined, fp(), usage(0, 100))).toBe("first-turn");
  });

  it("identical structure with a cache read is a hit", () => {
    expect(diffCause(fp(), fp(), usage(5, 0))).toBe("cache-hit");
  });

  it("identical structure with NO cache read is a TTL expiry", () => {
    expect(diffCause(fp(), fp(), usage(0, 120))).toBe("ttl-expiry");
  });

  it("a pure message append that still reads cache is a hit", () => {
    const next = fp({ messages: ["m0", "m1", "m2"] });
    expect(diffCause(fp(), next, usage(5, 3))).toBe("cache-hit");
  });

  it("a changed tool list is attributed to the tools", () => {
    expect(diffCause(fp(), fp({ tools: "tools1" }), usage(0, 100))).toBe("tool-list-change");
  });

  it("a changed system prompt is attributed to the system", () => {
    expect(diffCause(fp(), fp({ system: "sys1" }), usage(0, 100))).toBe("system-change");
  });

  it("a model swap is attributed to the model/thinking switch", () => {
    expect(diffCause(fp(), fp({ model: "claude-fable-5" }), usage(0, 100))).toBe("model-switch");
  });

  it("a thinking-level swap is a model/thinking switch", () => {
    expect(diffCause(fp(), fp({ thinking: "20480" }), usage(5, 0))).toBe("model-switch");
  });

  it("an in-place edit of a past message (same length) is a history mutation", () => {
    expect(diffCause(fp(), fp({ messages: ["mX", "m1"] }), usage(0, 100))).toBe("history-mutation");
  });

  it("a collapsed, shorter history is a compaction", () => {
    const prev = fp({ messages: ["m0", "m1", "m2", "m3"] });
    const next = fp({ messages: ["summary"] });
    expect(diffCause(prev, next, usage(0, 200))).toBe("compaction");
  });

  it("prioritises a model switch over a history change", () => {
    const next = fp({ model: "claude-fable-5", messages: ["z"] });
    expect(diffCause(fp(), next, usage(0, 100))).toBe("model-switch");
  });
});

describe("cache-attribution: dollars come from real usage", () => {
  it("values savings at the (input - cacheRead) gap and loss at the cacheWrite premium", () => {
    const d = cacheDollars(usage(1_000_000, 1_000_000), COST);
    expect(d.savedUsd).toBeCloseTo(4.5, 10);
    expect(d.lostUsd).toBeCloseTo(1.25, 10);
  });

  it("is zero when no cache tokens were read or written", () => {
    const d = cacheDollars(usage(0, 0), COST);
    expect(d.savedUsd).toBe(0);
    expect(d.lostUsd).toBe(0);
  });
});

describe("cache-attribution: tracker + line", () => {
  it("remembers the previous turn per key: first-turn then cache-hit", () => {
    const tracker = new CacheAttributionTracker();
    const sample: AttributionSample = {
      model: "claude-opus-4-8",
      thinking: "",
      system: [{ type: "text", text: "s", cache_control: { type: "ephemeral" } }],
      tools: [{ name: "Read" }],
      messages: [{ role: "user", content: "hi" }],
      usage: usage(5, 3),
      cost: COST,
    };
    expect(tracker.attribute("k", sample).cause).toBe("first-turn");
    // Same structure, breakpoint moved onto a later block; still a hit.
    const again: AttributionSample = { ...sample, system: [{ type: "text", text: "s" }] };
    expect(tracker.attribute("k", again).cause).toBe("cache-hit");
  });

  it("does not cross-contaminate distinct keys", () => {
    const tracker = new CacheAttributionTracker();
    const sample: AttributionSample = {
      model: "m",
      thinking: "",
      system: null,
      tools: null,
      messages: [{ role: "user", content: "a" }],
      usage: usage(1, 0),
      cost: COST,
    };
    expect(tracker.attribute("a", sample).cause).toBe("first-turn");
    expect(tracker.attribute("b", sample).cause).toBe("first-turn");
  });

  it("formats a single glyph-safe billing line", () => {
    const entry: CacheAttributionEntry = {
      cause: "ttl-expiry",
      label: "cache TTL expired",
      savedUsd: 0,
      lostUsd: 0.0123,
      model: "claude-opus-4-8",
      cacheReadTokens: 0,
      cacheWriteTokens: 2000,
    };
    expect(formatAttributionLine(entry)).toBe(
      "cache: cache TTL expired · saved $0.0000 · write $0.0123",
    );
  });
});

describe("cache-attribution: profile gate + stream wiring", () => {
  const context: Context = {
    systemPrompt: "You are Pi, a coding agent.",
    messages: [{ role: "user", content: "hello", timestamp: 0 }],
    tools: [
      {
        name: "read",
        description: "read a file",
        parameters: Type.Object({ path: Type.String() }),
      },
    ],
  };

  it("the stream handler feeds the sink one sample per completed request with real usage", async () => {
    const samples: AttributionSample[] = [];
    const deps = fakeStreamDeps(WIRE_EVENTS, {});
    deps.onAttribution = (sample) => samples.push(sample);
    const handler = buildAnthropicOAuthStream(deps);
    await collect(handler(model, context, { apiKey: OAT, maxTokens: 30_000 }));
    expect(samples).toHaveLength(1);
    // Real provider usage flows through (WIRE_EVENTS message_start).
    expect(samples[0]?.usage.cacheReadTokens).toBe(5);
    expect(samples[0]?.usage.cacheWriteTokens).toBe(7);
    expect(samples[0]?.cost.input).toBe(5);
  });

  it("records a session entry only when the active profile enables attribution", async () => {
    const enabled = createHarness();
    seedPersonalProfile(true);
    const tracker = new CacheAttributionTracker();
    const sinkOn = createAttributionSink(enabled.pi, tracker);
    const sample: AttributionSample = {
      model: "claude-opus-4-8",
      thinking: "",
      system: null,
      tools: null,
      messages: [{ role: "user", content: "hi" }],
      usage: usage(1_000_000, 1_000_000),
      cost: COST,
    };
    sinkOn(sample);
    const entries = enabled.entries.filter((e) => e.customType === CACHE_ATTRIBUTION_ENTRY);
    expect(entries).toHaveLength(1);
    const data = entries[0]?.data as CacheAttributionEntry;
    expect(data.cause).toBe("first-turn");
    expect(data.savedUsd).toBeCloseTo(4.5, 10);

    // Same temp home, attribution turned off → no entry recorded.
    const off = createHarness();
    seedPersonalProfile(false);
    createAttributionSink(off.pi, new CacheAttributionTracker())(sample);
    expect(off.entries.filter((e) => e.customType === CACHE_ATTRIBUTION_ENTRY)).toHaveLength(0);
  });
});

const CC_FIXTURE = {
  claudeAiOauth: {
    accessToken: "cc-access-token",
    refreshToken: "cc-refresh-token",
    expiresAt: 1_752_000_000_000,
  },
};

/** Point SYPI_CC_CREDENTIALS at a temp CC creds fixture (never the keychain). */
function writeCcFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-cc-seed-"));
  const file = join(dir, "credentials.json");
  writeFileSync(file, JSON.stringify(CC_FIXTURE));
  process.env["SYPI_CC_CREDENTIALS"] = file;
  return file;
}

/** Point the override at a path that does not exist (blocks the keychain fallback). */
function setMissingCcFixture(): void {
  const dir = mkdtempSync(join(tmpdir(), "sypi-cc-seed-"));
  process.env["SYPI_CC_CREDENTIALS"] = join(dir, "missing.json");
}

/**
 * Loading this extension constructs the host's ModelRuntime, whose auth
 * storage creates an empty `auth.json` as a side effect — so "did not seed"
 * is asserted as "no anthropic entry", never as file absence.
 */
function readSeededAuth(): Record<string, unknown> {
  if (!existsSync(authPath())) return {};
  return JSON.parse(readFileSync(authPath(), "utf8")) as Record<string, unknown>;
}

describe("Claude Code credential seeding (session_start)", () => {
  const startEvent = { type: "session_start", reason: "startup" };

  afterEach(() => {
    delete process.env["SYPI_CC_CREDENTIALS"];
  });

  it("seeds Pi auth.json from CC creds after confirmation", async () => {
    writeCcFixture();
    const h = createHarness();
    await h.load(extension);

    await h.emit("session_start", startEvent);

    const raw: unknown = JSON.parse(readFileSync(authPath(), "utf8"));
    expect(raw).toEqual({
      anthropic: {
        type: "oauth",
        access: "cc-access-token",
        refresh: "cc-refresh-token",
        expires: 1_752_000_000_000,
      },
    });
    expect(h.confirmations).toEqual([
      {
        title: "Seed SyPi credentials?",
        message:
          "Claude Code credentials were found on this machine. Copy them into SyPi so /login can be skipped?",
      },
    ]);
    expect(h.notifications[0]?.message).toBe("anthropic auth seeded from Claude Code");
  });

  it("writes auth.json with owner-only 0600 perms", async () => {
    writeCcFixture();
    const h = createHarness();
    await h.load(extension);

    await h.emit("session_start", startEvent);

    const mode = statSync(authPath()).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it("does not write when the confirmation is declined", async () => {
    writeCcFixture();
    const h = createHarness();
    h.queueConfirm(false);
    await h.load(extension);

    await h.emit("session_start", startEvent);

    expect(readSeededAuth()).not.toHaveProperty("anthropic");
    expect(h.notifications).toHaveLength(0);
  });

  it("no-ops when Pi already has anthropic auth", async () => {
    writeCcFixture();
    const h = createHarness();
    const existing = JSON.stringify({ anthropic: { type: "oauth", access: "keep-me" } });
    writeFileSync(authPath(), existing);
    await h.load(extension);

    await h.emit("session_start", startEvent);

    expect(readFileSync(authPath(), "utf8")).toBe(existing);
    expect(h.notifications).toHaveLength(0);
  });

  it("no-ops when no CC creds file exists", async () => {
    setMissingCcFixture();
    const h = createHarness();
    await h.load(extension);

    await h.emit("session_start", startEvent);

    expect(readSeededAuth()).not.toHaveProperty("anthropic");
    expect(h.notifications).toHaveLength(0);
  });

  it("never seeds without a UI", async () => {
    writeCcFixture();
    const find = vi.spyOn(ccSeed, "findCcCredentials");
    const h = createHarness();
    h.hasUI = false;
    try {
      await h.load(extension);

      await h.emit("session_start", startEvent);

      expect(find).not.toHaveBeenCalled();
      expect(readSeededAuth()).not.toHaveProperty("anthropic");
      expect(h.notifications).toHaveLength(0);
    } finally {
      find.mockRestore();
    }
  });

  it("continues startup when credential probing rejects", async () => {
    setMissingCcFixture();
    const find = vi.spyOn(ccSeed, "findCcCredentials").mockRejectedValue(new Error("probe failed"));
    try {
      const h = createHarness();
      await h.load(extension);

      await expect(h.emit("session_start", startEvent)).resolves.toEqual([undefined]);
      expect(h.notifications).toHaveLength(0);
    } finally {
      find.mockRestore();
    }
  });

  it("continues startup when writing seeded auth rejects", async () => {
    writeCcFixture();
    const write = vi.spyOn(ccSeed, "writeSeededAuth").mockRejectedValue(new Error("write failed"));
    try {
      const h = createHarness();
      await h.load(extension);

      await expect(h.emit("session_start", startEvent)).resolves.toEqual([undefined]);
      expect(h.notifications).toHaveLength(0);
    } finally {
      write.mockRestore();
    }
  });
});
