import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, afterAll } from "vitest";
import {
  CredentialStore,
  type CredentialBinding,
} from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import { ProviderAuth } from "../../../../../packages/runtime/src/providers/_shared/provider-auth.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: string;
}
const NOW = 1_800_000_000_000;
const jwt = (expiresAtMs: number) =>
  `h.${Buffer.from(JSON.stringify({ exp: Math.floor(expiresAtMs / 1000) })).toString("base64url")}.s`;

const open: ProviderAuth[] = [];
afterEach(() => {
  for (const auth of open.splice(0)) auth.close();
});

function setup(respond: (call: Call, index: number) => Response) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-browser-login-"));
  temporaryRoots.push(root);
  mkdirSync(join(root, "state"), { mode: 0o700 });
  mkdirSync(join(root, "workspace"), { mode: 0o700 });
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let now = NOW;
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: input instanceof Request ? input.url : String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    return respond(calls.at(-1) as Call, calls.length - 1);
  };
  const auth = new ProviderAuth(
    new CredentialStore(join(root, "state"), join(root, "workspace")),
    fetcher,
    () => now,
    undefined,
    async (milliseconds) => {
      sleeps.push(milliseconds);
      now += milliseconds;
    },
  );
  open.push(auth);
  return { auth, calls, sleeps, advance: (ms: number) => (now += ms) };
}
const binding = (provider: string, kind: string): CredentialBinding => ({
  provider,
  accountId: `${provider}-main`,
  model: "m",
  kind,
});
const form = (call: Call | undefined) => new URLSearchParams(call?.body);
const json = (call: Call | undefined) => JSON.parse(call?.body ?? "{}") as Record<string, unknown>;
const stateOf = (url: string) => new URL(url).searchParams.get("state") ?? "";

describe("Google sign-in (Gemini CLI)", () => {
  const PROJECT = "demo-project-1a2b3";
  const tokens = Response.json({
    access_token: "ya29.synthetic-access-token-0123456789",
    refresh_token: "1//0synthetic-refresh-token-0123456789abcdef",
    expires_in: 3599,
  });
  const route = (steps: Record<string, () => Response>) => (call: Call) => {
    for (const [suffix, answer] of Object.entries(steps))
      if (call.url.endsWith(suffix)) return answer();
    return new Response("{}", { status: 404 });
  };

  it("asks for offline access under PKCE and stores the project discovery finds as the account id", async () => {
    const { auth, calls } = setup(
      route({
        "/token": () => tokens.clone(),
        ":loadCodeAssist": () =>
          Response.json({ currentTier: { id: "free-tier" }, cloudaicompanionProject: PROJECT }),
      }),
    );
    const challenge = await auth.begin(
      "ui",
      "google-gemini-cli",
      binding("google-gemini-cli", "generate-content"),
    );
    const url = new URL(challenge.url);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:8085/oauth2callback");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("scope")).toContain("cloud-platform");
    const record = await auth.finish(
      "ui",
      challenge.loginId,
      `http://localhost:8085/oauth2callback?code=auth-code&state=${stateOf(challenge.url)}`,
    );
    const exchange = form(calls[0]);
    expect(exchange.get("grant_type")).toBe("authorization_code");
    expect(exchange.get("code")).toBe("auth-code");
    expect(exchange.get("code_verifier")).toBeTruthy();
    expect(exchange.get("client_secret")).toMatch(/^GOCSPX-/u);
    expect(calls[1]?.headers.get("authorization")).toBe(
      "Bearer ya29.synthetic-access-token-0123456789",
    );
    expect(record.binding.accountId).toBe(PROJECT);
    expect(record.secret).toMatchObject({ type: "oauth", expiresAt: NOW + 3_599_000 });
  });

  it("provisions the free tier and waits for the operation when the account has none", async () => {
    let polls = 0;
    const { auth, calls, sleeps } = setup((call) => {
      if (call.url.endsWith("/token")) return tokens.clone();
      if (call.url.endsWith(":loadCodeAssist"))
        return Response.json({ allowedTiers: [{ id: "free-tier", isDefault: true }] });
      if (call.url.endsWith(":onboardUser")) return Response.json({ name: "operations/op-1" });
      polls++;
      return polls < 2
        ? Response.json({ name: "operations/op-1" })
        : Response.json({
            name: "operations/op-1",
            done: true,
            response: { cloudaicompanionProject: { id: PROJECT } },
          });
    });
    const challenge = await auth.begin(
      "ui",
      "google-gemini-cli",
      binding("google-gemini-cli", "generate-content"),
    );
    const record = await auth.finish(
      "ui",
      challenge.loginId,
      `auth-code#${stateOf(challenge.url)}`,
    );
    expect(JSON.parse(calls[2]?.body ?? "{}")).toMatchObject({
      tierId: "free-tier",
      metadata: { pluginType: "GEMINI" },
    });
    expect(calls.filter((call) => call.url.includes("/operations/"))).toHaveLength(2);
    expect(sleeps).toEqual([1000, 1000]);
    expect(record.binding.accountId).toBe(PROJECT);
    expect(calls[2]?.url).toBe("https://cloudcode-pa.googleapis.com/v1internal:onboardUser");
  });

  it("refuses an account the free tier excludes, and stores nothing", async () => {
    const { auth } = setup(
      route({
        "/token": () => tokens.clone(),
        ":loadCodeAssist": () =>
          Response.json({ ineligibleTiers: [{ tierId: "free-tier", reasonMessage: "region" }] }),
      }),
    );
    const challenge = await auth.begin(
      "ui",
      "google-gemini-cli",
      binding("google-gemini-cli", "generate-content"),
    );
    await expect(
      auth.finish("ui", challenge.loginId, `c#${stateOf(challenge.url)}`),
    ).rejects.toThrow("Provider token exchange failed");
    expect(auth.accounts()).toEqual([]);
  });

  it("refuses a callback carrying another state or another address", async () => {
    const { auth, calls } = setup(route({ "/token": () => tokens.clone() }));
    const challenge = await auth.begin(
      "ui",
      "google-gemini-cli",
      binding("google-gemini-cli", "generate-content"),
    );
    await expect(
      auth.finish(
        "ui",
        challenge.loginId,
        "http://localhost:8085/oauth2callback?code=c&state=forged",
      ),
    ).rejects.toThrow("state");
    await expect(
      auth.finish(
        "ui",
        challenge.loginId,
        `https://evil.example/oauth2callback?code=c&state=${stateOf(challenge.url)}`,
      ),
    ).rejects.toThrow("state");
    expect(calls).toEqual([]);
  });

  it("renews the access token with the client's secret and keeps the project", async () => {
    const { auth, calls, advance } = setup((call) =>
      call.url.endsWith("/token") && form(call).get("grant_type") === "refresh_token"
        ? Response.json({ access_token: "ya29.rotated-access-token-0123456789", expires_in: 3600 })
        : call.url.endsWith("/token")
          ? tokens.clone()
          : Response.json({ currentTier: { id: "free-tier" }, cloudaicompanionProject: PROJECT }),
    );
    const challenge = await auth.begin(
      "ui",
      "google-gemini-cli",
      binding("google-gemini-cli", "generate-content"),
    );
    const saved = await auth.finish("ui", challenge.loginId, `c#${stateOf(challenge.url)}`);
    advance(3_600_000);
    const renewed = await auth.credential(saved.id);
    const refresh = form(calls.at(-1));
    expect(refresh.get("refresh_token")).toBe("1//0synthetic-refresh-token-0123456789abcdef");
    expect(refresh.get("client_secret")).toMatch(/^GOCSPX-/u);
    expect(renewed.binding.accountId).toBe(PROJECT);
    expect(renewed.secret).toMatchObject({
      accessToken: "ya29.rotated-access-token-0123456789",
      refreshToken: "1//0synthetic-refresh-token-0123456789abcdef",
    });
  });
});

const ok = (data: unknown) => Response.json({ code: 200, success: true, data });

describe("Z.AI coding plan sign-in", () => {
  function host(options: { keys?: unknown[]; tokenCode?: number } = {}) {
    return (call: Call) => {
      if (call.url === "https://zcode.z.ai/api/v1/oauth/token")
        return Response.json({
          code: options.tokenCode ?? 0,
          msg: "ok",
          data: { zai: { access_token: "oauth-token" }, user: { id: "u1" } },
        });
      if (call.url.endsWith("/api/auth/z/login")) return ok({ access_token: "business-token" });
      if (call.url.endsWith("/getCustomerInfo"))
        return ok({
          organizations: [
            {
              organizationId: "org-1",
              isDefault: true,
              projects: [{ projectId: "proj-1", isDefault: true }],
            },
          ],
        });
      if (call.url.endsWith("/api_keys") && call.method === "GET") return ok(options.keys ?? []);
      if (call.url.endsWith("/api_keys")) return ok({ apiKey: "key-id" });
      if (call.url.includes("/copy/")) return ok({ secretKey: "secret-part" });
      return new Response("{}", { status: 404 });
    };
  }
  const start = (auth: ProviderAuth) =>
    auth.begin("ui", "zai-anthropic", binding("zai-anthropic", "messages"));

  it("cannot listen on the app's custom scheme, so the person pastes the address the browser tried", async () => {
    const { auth, calls } = setup(host());
    const challenge = await start(auth);
    const url = new URL(challenge.url);
    expect(challenge.callbackListening).toBe(false);
    expect(url.origin + url.pathname).toBe("https://chat.z.ai/api/oauth/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe("zcode://zai-auth/callback");
    expect(url.searchParams.has("code_challenge")).toBe(false);
    const record = await auth.finish(
      "ui",
      challenge.loginId,
      `zcode://zai-auth/callback?code=C1&state=${stateOf(challenge.url)}`,
    );
    expect(json(calls[0])).toEqual({
      provider: "zai",
      code: "C1",
      redirect_uri: "zcode://zai-auth/callback",
      state: stateOf(challenge.url),
    });
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "POST /api/v1/oauth/token",
      "POST /api/auth/z/login",
      "GET /api/biz/customer/getCustomerInfo",
      "GET /api/biz/v1/organization/org-1/projects/proj-1/api_keys",
      "POST /api/biz/v1/organization/org-1/projects/proj-1/api_keys",
      "GET /api/biz/v1/organization/org-1/projects/proj-1/api_keys/copy/key-id",
    ]);
    expect(calls[2]?.headers.get("authorization")).toBe("Bearer business-token");
    expect(record.secret).toEqual({ type: "api-key", apiKey: "key-id.secret-part" });
  });

  it("reuses the key it created before, and accepts the bare code", async () => {
    const { auth, calls } = setup(host({ keys: [{ name: "sypi", apiKey: "key-id" }] }));
    const challenge = await start(auth);
    const record = await auth.finish("ui", challenge.loginId, "C2");
    expect(
      calls.filter((call) => call.method === "POST" && call.url.endsWith("/api_keys")),
    ).toEqual([]);
    expect(record.secret).toMatchObject({ apiKey: "key-id.secret-part" });
  });

  it("refuses a pasted address with the wrong state before any exchange", async () => {
    const { auth, calls } = setup(host());
    const challenge = await start(auth);
    await expect(auth.finish("ui", challenge.loginId, "C3#forged")).rejects.toThrow("callback");
    expect(calls).toEqual([]);
  });

  it("fails without echoing the host's message when the exchange is refused", async () => {
    const { auth } = setup(host({ tokenCode: 500 }));
    const challenge = await start(auth);
    const failure = await auth
      .finish("ui", challenge.loginId, `C4#${stateOf(challenge.url)}`)
      .catch((error: Error) => error);
    expect((failure as Error).message).toContain("Provider token exchange failed");
    expect(auth.accounts()).toEqual([]);
  });
});

describe("GitLab Duo sign-in", () => {
  it("signs in with PKCE and renews through the refresh grant", async () => {
    const { auth, calls, advance } = setup((call) =>
      Response.json({
        access_token:
          form(call).get("grant_type") === "refresh_token"
            ? "glpat-rotated-token-0123456789"
            : "glpat-first-token-0123456789",
        refresh_token: "gl-refresh",
        expires_in: 7200,
      }),
    );
    const challenge = await auth.begin("ui", "gitlab-duo", binding("gitlab-duo", "messages"));
    const url = new URL(challenge.url);
    expect(url.origin + url.pathname).toBe("https://gitlab.com/oauth/authorize");
    expect(url.searchParams.get("scope")).toBe("api");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:8080/callback");
    const saved = await auth.finish("ui", challenge.loginId, `c1#${stateOf(challenge.url)}`);
    expect(form(calls[0]).get("code_verifier")).toBeTruthy();
    advance(7_200_000);
    const renewed = await auth.credential(saved.id);
    expect(form(calls.at(-1)).get("refresh_token")).toBe("gl-refresh");
    expect(renewed.secret).toMatchObject({ accessToken: "glpat-rotated-token-0123456789" });
  });
});

describe("Devin sign-in", () => {
  it("authorizes without a client id and stores the session token it is given", async () => {
    const { auth, calls } = setup(() => Response.json({ token: jwt(NOW + 86_400_000) }));
    const challenge = await auth.begin("ui", "devin", binding("devin", "chat-completions"));
    const url = new URL(challenge.url);
    expect(url.origin + url.pathname).toBe("https://app.devin.ai/auth/cli/continue");
    expect(url.searchParams.has("client_id")).toBe(false);
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:59653/callback");
    const record = await auth.finish(
      "ui",
      challenge.loginId,
      `http://127.0.0.1:59653/callback?code=dc&state=${stateOf(challenge.url)}`,
    );
    expect(json(calls[0])).toMatchObject({ code: "dc" });
    expect(String(json(calls[0])["code_verifier"]).length).toBeGreaterThan(20);
    expect(record.secret).toMatchObject({ type: "api-key" });
  });
});

describe("Cursor sign-in", () => {
  const grant = (exp: number) =>
    Response.json({ accessToken: jwt(exp), refreshToken: "cursor-refresh" });

  it("polls with backoff until the browser approval lands, then dates the token by its own expiry", async () => {
    const { auth, calls, sleeps } = setup((_, index) =>
      index < 2 ? new Response("", { status: 404 }) : grant(NOW + 7_200_000),
    );
    const challenge = await auth.begin("ui", "cursor", binding("cursor", "chat-completions"));
    const login = new URL(challenge.url);
    expect(login.origin + login.pathname).toBe("https://cursor.com/loginDeepControl");
    expect(login.searchParams.get("redirectTarget")).toBe("cli");
    const record = await auth.finish("ui", challenge.loginId, "");
    const poll = new URL(calls[0]?.url ?? "");
    expect(poll.searchParams.get("uuid")).toBe(login.searchParams.get("uuid"));
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([1000, 1200, 1440]);
    expect(record.secret).toMatchObject({ type: "oauth", refreshToken: "cursor-refresh" });
    // The IDE renews five minutes before the token's own expiry.
    const expiresAt = record.secret.type === "oauth" ? record.secret.expiresAt : 0;
    expect(expiresAt).toBeLessThanOrEqual(NOW + 7_200_000 - 300_000 + 3_000);
    expect(expiresAt).toBeGreaterThan(NOW + 6_000_000);
  });

  it("gives up after repeated transport failures without storing anything", async () => {
    const { auth } = setup(() => {
      throw new Error("offline");
    });
    const challenge = await auth.begin("ui", "cursor", binding("cursor", "chat-completions"));
    await expect(auth.finish("ui", challenge.loginId, "")).rejects.toThrow(
      "Provider token exchange failed (network error)",
    );
    expect(auth.accounts()).toEqual([]);
  });

  it("renews with the stored refresh token and refuses a session the host ended", async () => {
    let ended = false;
    const { auth, calls, advance } = setup((call) =>
      call.url.endsWith("/oauth/token")
        ? Response.json(
            ended
              ? { access_token: "", shouldLogout: true }
              : { access_token: jwt(NOW + 90_000_000) },
          )
        : grant(NOW + 3_600_000),
    );
    const challenge = await auth.begin("ui", "cursor", binding("cursor", "chat-completions"));
    const saved = await auth.finish("ui", challenge.loginId, "");
    advance(3_600_000);
    const renewed = await auth.credential(saved.id);
    expect(json(calls.at(-1))).toEqual({
      grant_type: "refresh_token",
      client_id: "KbZUR41cY7W6zRSdpSUJ7I7mLYBKOCmB",
      refresh_token: "cursor-refresh",
    });
    expect(renewed.secret).toMatchObject({ refreshToken: "cursor-refresh" });
    ended = true;
    advance(90_000_000);
    await expect(auth.credential(saved.id)).rejects.toThrow("Provider token exchange failed");
  });

  it.each([
    [
      "network error",
      () => {
        throw new TypeError("offline");
      },
    ],
    ["HTTP 502 server error", () => new Response("", { status: 502 })],
  ])("keeps the sign-in when a renewal fails with %s", async (reason, fail) => {
    let down = true;
    const { auth, advance } = setup((call) => {
      if (!call.url.endsWith("/oauth/token")) return grant(NOW + 3_600_000);
      return down ? fail() : Response.json({ access_token: jwt(NOW + 90_000_000) });
    });
    const challenge = await auth.begin("ui", "cursor", binding("cursor", "chat-completions"));
    const saved = await auth.finish("ui", challenge.loginId, "");
    advance(3_600_000);
    await expect(auth.credential(saved.id)).rejects.toThrow(
      `Provider token exchange failed (${reason}); try again`,
    );
    expect(auth.store.get(saved.id)).toEqual(saved);
    down = false;
    expect((await auth.credential(saved.id)).revision).not.toBe(saved.revision);
  });
});

describe("Copilot Enterprise sign-in", () => {
  it("runs the device flow against the account's own host with the CLI client", async () => {
    const { auth, calls } = setup((call) =>
      call.url.endsWith("/device/code")
        ? Response.json({
            device_code: "d",
            user_code: "AB-12",
            verification_uri: "https://octo.ghe.com/login/device",
            expires_in: 900,
            interval: 5,
          })
        : Response.json({ access_token: "gho_enterprise-token-0123456789abcdefghij" }),
    );
    const account: CredentialBinding = {
      ...binding("github-copilot-enterprise", "chat-completions"),
      optionsJson: JSON.stringify({ route: { domain: "octo.ghe.com" } }),
    };
    const challenge = await auth.begin("ui", "github-copilot-enterprise", account);
    await auth.finish("ui", challenge.loginId, "");
    expect(calls.map((call) => call.url)).toEqual([
      "https://octo.ghe.com/login/device/code",
      "https://octo.ghe.com/login/oauth/access_token",
    ]);
    expect(form(calls[0]).get("client_id")).toBe("Ov23ctDVkRmgkPke0Mmm");
  });

  it("refuses to start for an account without a valid domain", async () => {
    const { auth } = setup(() => Response.json({}));
    await expect(
      auth.begin(
        "ui",
        "github-copilot-enterprise",
        binding("github-copilot-enterprise", "chat-completions"),
      ),
    ).rejects.toThrow("route.domain");
  });
});
