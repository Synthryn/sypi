import { describe, expect, it } from "vitest";
import {
  hangingStream,
  json,
  routeFixture,
  sse,
} from "../../../../helpers/provider-route-fixture.ts";
import { requestMessages } from "../../../../../packages/runtime/src/providers/_dialects/messages.ts";
import { ProviderAuth } from "../../../../../packages/runtime/src/providers/_shared/provider-auth.ts";
import { CredentialStore } from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import { ProviderProbeError } from "../../../../../packages/runtime/src/providers/_shared/probe.ts";
import { limitsFromHeaders } from "../../../../../packages/runtime/src/providers/_shared/header-limits.ts";
import { parseProviderLimits } from "../../../../../packages/protocol/src/provider-limits.ts";
import { anthropicSubscription } from "../../../../../packages/runtime/src/providers/anthropic/subscription.ts";
import {
  FILES_BETA,
  FILES_ENDPOINT,
  imageDelivery,
} from "../../../../../packages/runtime/src/providers/anthropic/image-files.ts";
import { imageBlock } from "../../../../../packages/runtime/src/sessions/image-parts.ts";
import { parseAnthropicModels } from "../../../../../packages/runtime/src/providers/anthropic/models.ts";
import { parseAnthropicUsage } from "../../../../../packages/runtime/src/providers/anthropic/usage.ts";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const bodyText = (init: RequestInit): string => (typeof init.body === "string" ? init.body : "");
const ACCOUNT = {
  provider: "anthropic",
  accountId: "work",
  model: "claude-sonnet-4-6",
  optionsJson: "",
};

function signedIn(
  accounts: ReturnType<typeof routeFixture>["accounts"],
  expiresAt = Date.now() + 3_600_000,
) {
  const binding = accounts.binding(ACCOUNT);
  return accounts.auth.store.save(binding, {
    type: "oauth",
    accessToken: "access-synthetic-1",
    refreshToken: "refresh-synthetic-1",
    expiresAt,
  });
}

describe("anthropic subscription: login", () => {
  function auth(respond: (body: Record<string, string>) => Response) {
    const box = routeFixture(() => new Response(null, { status: 500 }));
    const seen: { url: string; body: Record<string, string>; json: boolean }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const body = JSON.parse(bodyText(init)) as Record<string, string>;
      seen.push({ url, body, json: headers.get("content-type") === "application/json" });
      return respond(body);
    }) as unknown as typeof fetch;
    return {
      login: new ProviderAuth(new CredentialStore(box.state, box.workspace), fetcher, () => NOW),
      seen,
      box,
    };
  }
  const binding = { provider: "anthropic", accountId: "work", model: "m", kind: "messages" };

  it("builds a PKCE URL, accepts a pasted code#state, and stores a subscription credential", async () => {
    const { login, seen } = auth(() =>
      json({
        access_token: "access-synthetic-1",
        refresh_token: "refresh-synthetic-1",
        expires_in: 3600,
      }),
    );
    const challenge = await login.begin("owner", "anthropic", binding);
    const url = new URL(challenge.url);
    expect(url.origin + url.pathname).toBe(anthropicSubscription.oauth.authorize);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe(anthropicSubscription.oauth.scopes);
    expect(url.searchParams.get("code")).toBe("true");
    expect(challenge.callbackListening).toBe(false);
    const state = url.searchParams.get("state");
    const record = await login.finish("owner", challenge.loginId, `auth-code-1#${state}`);
    expect(record.secret).toMatchObject({ type: "oauth", accessToken: "access-synthetic-1" });
    expect(login.accounts()).toEqual([
      {
        id: record.id,
        provider: "anthropic",
        accountId: "work",
        model: "m",
        billing: "subscription",
      },
    ]);
    expect(seen[0]).toMatchObject({
      url: anthropicSubscription.oauth.token,
      json: true,
      body: { grant_type: "authorization_code", code: "auth-code-1", state },
    });
    expect(seen[0]?.body["code_verifier"]).toBeTruthy();
  });

  it("rejects a wrong state, a rejected exchange, and a replayed code without leaking detail", async () => {
    const wrong = auth(() => json({}));
    const challenge = await wrong.login.begin("owner", "anthropic", binding);
    await expect(
      wrong.login.finish("owner", challenge.loginId, "code#other-state"),
    ).rejects.toThrow("Paste the complete code#state");
    const failing = auth(() =>
      json({ error: "invalid_grant", detail: "secret-detail" }, { status: 400 }),
    );
    const second = await failing.login.begin("owner", "anthropic", binding);
    const state = new URL(second.url).searchParams.get("state");
    await expect(failing.login.finish("owner", second.loginId, `code#${state}`)).rejects.toThrow(
      /^Provider token exchange failed \(HTTP 400 rejected\); login again$/u,
    );
    await expect(failing.login.finish("owner", second.loginId, `code#${state}`)).rejects.toThrow(
      "Login expired or unavailable; start sign-in again",
    );
    expect(failing.login.accounts()).toEqual([]);
  });

  it("cancels a pending login so it cannot be finished", async () => {
    const { login, seen } = auth(() => json({}));
    const challenge = await login.begin("owner", "anthropic", binding);
    login.cancel("owner", challenge.loginId);
    await expect(login.finish("owner", challenge.loginId, "x#y")).rejects.toThrow(
      "expired or unavailable",
    );
    expect(seen).toEqual([]);
  });
});

describe("anthropic subscription: refresh", () => {
  it("refreshes an expired token once for concurrent requests and rotates the stored credential", async () => {
    let refreshes = 0;
    const box = routeFixture(() => new Response(null, { status: 500 }));
    const login = new ProviderAuth(
      new CredentialStore(box.state, box.workspace),
      (async (_url: string, init: RequestInit) => {
        refreshes++;
        expect(JSON.parse(bodyText(init))).toMatchObject({
          grant_type: "refresh_token",
          refresh_token: "refresh-synthetic-1",
        });
        return json({ access_token: "access-synthetic-2", expires_in: 3600 });
      }) as unknown as typeof fetch,
      () => NOW,
    );
    const record = login.store.save(
      { provider: "anthropic", accountId: "work", model: "m", kind: "messages" },
      {
        type: "oauth",
        accessToken: "access-synthetic-1",
        refreshToken: "refresh-synthetic-1",
        expiresAt: NOW - 1,
      },
    );
    const [first, second] = await Promise.all([
      login.credential(record.id),
      login.credential(record.id),
    ]);
    expect(refreshes).toBe(1);
    expect(first.secret).toMatchObject({
      accessToken: "access-synthetic-2",
      refreshToken: "refresh-synthetic-1",
    });
    expect(second.revision).toBe(first.revision);
    expect(login.store.get(record.id).secret).toMatchObject({ accessToken: "access-synthetic-2" });
  });
});

describe("anthropic subscription: a refresh that got no answer", () => {
  it.each([
    ["network error", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "network error",
      () => Promise.reject(new DOMException("The operation timed out", "TimeoutError")),
    ],
    ["HTTP 503 server error", () => Promise.resolve(new Response("", { status: 503 }))],
  ])("keeps the sign-in and says to try again after %s", async (reason, fail) => {
    let down = true;
    const box = routeFixture(() => new Response(null, { status: 500 }));
    const login = new ProviderAuth(
      new CredentialStore(box.state, box.workspace),
      (() =>
        down
          ? fail()
          : Promise.resolve(
              json({ access_token: "access-synthetic-2", expires_in: 3600 }),
            )) as unknown as typeof fetch,
      () => NOW,
    );
    const saved = login.store.save(
      { provider: "anthropic", accountId: "work", model: "m", kind: "messages" },
      {
        type: "oauth",
        accessToken: "access-synthetic-1",
        refreshToken: "refresh-synthetic-1",
        expiresAt: NOW - 1,
      },
    );
    await expect(login.credential(saved.id)).rejects.toThrow(
      `Provider token exchange failed (${reason}); try again`,
    );
    expect(login.store.get(saved.id)).toEqual(saved);
    down = false;
    expect((await login.credential(saved.id)).secret).toMatchObject({
      accessToken: "access-synthetic-2",
    });
  });
});

describe("anthropic subscription: models and limits", () => {
  it("lists entitled models with effort and thinking levels and flags the built-in fallback", async () => {
    const box = routeFixture((seen) =>
      seen.url.includes("/v1/models")
        ? json({
            data: [
              {
                id: "claude-opus-4-6",
                display_name: "Claude Opus 4.6",
                type: "model",
                max_input_tokens: 200000,
                created_at: "2026-02-05T00:00:00Z",
                lifecycle: "active",
                capabilities: {
                  image_input: { supported: true },
                  effort: {
                    supported: true,
                    low: { supported: true },
                    medium: { supported: true },
                    high: { supported: true },
                    xhigh: null,
                    max: { supported: true },
                  },
                  thinking: {
                    supported: true,
                    types: { adaptive: { supported: true }, disabled: { supported: true } },
                  },
                },
              },
              {
                id: "claude-3-haiku",
                display_name: "Claude 3 Haiku",
                type: "model",
                created_at: "1970-01-01T00:00:00Z",
                lifecycle: "deprecated",
                capabilities: {
                  effort: { supported: false, max: { supported: true } },
                  thinking: { supported: false, types: { disabled: { supported: true } } },
                },
              },
              { id: "bad id" },
            ],
          })
        : new Response(null, { status: 500 }),
    );
    const record = signedIn(box.accounts);
    const models = await box.accounts.models(record.id);
    expect(models.map((model) => model.id)).toEqual(["claude-opus-4-6", "claude-3-haiku"]);
    expect(models[0]).toMatchObject({
      contextWindow: 200000,
      vision: true,
      tools: true,
      source: "provider-list",
      reasoning: { efforts: ["low", "medium", "high", "max"], thinking: ["on", "off"] },
    });
    expect(models[0]?.releaseDate).toBe("2026-02-05");
    expect(models[0]?.deprecated).toBeUndefined();
    expect(models[1]?.reasoning).toBeNull();
    expect(models[1]).toMatchObject({ deprecated: true });
    expect(models[1]?.releaseDate).toBeUndefined();
    const request = box.seen[0];
    expect(request?.headers.get("authorization")).toBe("Bearer access-synthetic-1");
    expect(request?.headers.get("anthropic-beta")).toContain("oauth-2025-04-20");
    expect(parseAnthropicModels({ data: "nope" })).toBeUndefined();
    const down = routeFixture(() => new Response(null, { status: 503 }));
    const fallback = await down.accounts.models(signedIn(down.accounts).id);
    expect(fallback.length).toBeGreaterThan(0);
    expect(fallback.every((model) => model.source === "built-in")).toBe(true);
  });

  it("parses 5h, 7d, per-model weekly, and monthly extra-usage windows with reset times", () => {
    const limits = parseAnthropicUsage(
      {
        five_hour: { utilization: 25, resets_at: "2026-11-22T15:00:00Z" },
        seven_day: { utilization: 100, resets_at: "2026-11-27T09:00:00Z" },
        seven_day_opus: null,
        limits: [
          {
            kind: "weekly_scoped",
            percent: 100,
            resets_at: "2026-11-24T00:00:00Z",
            scope: { model: { display_name: "Opus 4" } },
          },
          { kind: "session", percent: 99, resets_at: "2026-11-22T16:00:00Z" },
        ],
        extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 1250, currency: "USD" },
      },
      { accountId: "work", now: NOW },
    );
    expect(limits?.windows.map((window) => [window.id, window.usedPercent, window.status])).toEqual(
      [
        ["5h", 25, "ok"],
        ["7d", 100, "exhausted"],
        ["7d:opus-4", 100, "exhausted"],
        ["monthly", 25, "ok"],
      ],
    );
    expect(limits?.windows[1]).toMatchObject({
      resetsAt: "2026-11-27T09:00:00.000Z",
      windowMinutes: 10080,
    });
    expect(limits?.spend).toEqual({ used: 12.5, limit: 50, unit: "USD" });
    // Only the account-wide exhausted window blocks; the model-scoped one does not extend it.
    expect(limits?.blockedUntil).toBe("2026-11-27T09:00:00.000Z");
    expect(parseProviderLimits(limits)).toEqual(limits);
    expect(
      parseAnthropicUsage({ five_hour: null }, { accountId: "work", now: NOW }),
    ).toBeUndefined();
  });

  it("fetches usage through the account, publishes one event per change, and refreshes after a 401", async () => {
    let usageCalls = 0;
    const box = routeFixture((seen) => {
      if (seen.url.includes("oauth/token"))
        return json({
          access_token: "access-synthetic-2",
          refresh_token: "refresh-synthetic-2",
          expires_in: 3600,
        });
      usageCalls++;
      return seen.headers.get("authorization") === "Bearer access-synthetic-1"
        ? new Response(null, { status: 401 })
        : json({ five_hour: { utilization: 40, resets_at: "2026-11-22T15:00:00Z" } });
    });
    const events: unknown[] = [];
    box.accounts.onLimits((event) => events.push(event));
    const record = signedIn(box.accounts);
    const limits = await box.accounts.limits(record.id);
    expect(usageCalls).toBe(2);
    expect(limits?.windows[0]).toMatchObject({
      id: "5h",
      usedPercent: 40,
      resetsAt: "2026-11-22T15:00:00.000Z",
    });
    await box.accounts.limits(record.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "provider.limits",
      limits: { provider: "anthropic", billing: "subscription" },
    });
  });

  it("reads response headers and a 429 retry-after into blocked windows", () => {
    const headers = new Headers({
      "anthropic-ratelimit-unified-5h-utilization": "1",
      "anthropic-ratelimit-unified-5h-reset": String(Math.floor(NOW / 1000) + 7200),
      "anthropic-ratelimit-unified-7d-utilization": "0.4",
      "anthropic-ratelimit-unified-7d-reset": String(Math.floor(NOW / 1000) + 86400 * 3),
    });
    const limits = limitsFromHeaders({
      provider: "anthropic",
      accountId: "work",
      headers,
      status: 429,
      now: NOW,
    });
    expect(limits?.source).toBe("rate-limit-error");
    expect(limits?.windows.map((window) => [window.id, window.status])).toEqual([
      ["5h", "exhausted"],
      ["7d", "ok"],
    ]);
    expect(limits?.blockedUntil).toBe(new Date(NOW + 7200_000).toISOString());
    const bare = limitsFromHeaders({
      provider: "anthropic",
      accountId: "work",
      headers: new Headers({ "retry-after": "90" }),
      status: 429,
      now: NOW,
    });
    expect(bare?.windows[0]).toMatchObject({
      id: "retry",
      status: "exhausted",
      resetsAt: new Date(NOW + 90_000).toISOString(),
    });
    expect(
      limitsFromHeaders({
        provider: "anthropic",
        accountId: "work",
        headers: new Headers(),
        status: 200,
        now: NOW,
      }),
    ).toBeUndefined();
  });
});

const body = () => ({
  max_tokens: 256,
  messages: [{ role: "user", content: [{ type: "text", text: "weather?" }] }],
  tools: [{ name: "lookup_weather", description: "weather", input_schema: { type: "object" } }],
});
const toolStream = () =>
  sse(
    [
      [
        "message_start",
        {
          type: "message_start",
          message: {
            id: "msg-1",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 5, output_tokens: 0 },
          },
        },
      ],
      [
        "content_block_start",
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "toolu-1", name: "lookup_weather", input: {} },
        },
      ],
      [
        "content_block_delta",
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: '{"city":"Oslo"}' },
        },
      ],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      [
        "message_delta",
        {
          type: "message_delta",
          delta: { stop_reason: "tool_use", stop_sequence: null },
          usage: { output_tokens: 7 },
        },
      ],
      ["message_stop", { type: "message_stop" }],
    ],
    {
      "anthropic-ratelimit-unified-5h-utilization": "0.5",
      "anthropic-ratelimit-unified-5h-reset": String(Math.floor(Date.now() / 1000) + 3600),
    },
  );

describe("anthropic subscription: streaming", () => {
  it("sends subscription auth and identity, completes a tool call, and publishes limits from headers", async () => {
    const box = routeFixture(() => toolStream());
    const events: { limits: { windows: { id: string; usedPercent: number | null }[] } }[] = [];
    box.accounts.onLimits((event) => events.push(event as never));
    signedIn(box.accounts);
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "messages") throw new Error("expected a Messages provider");
    const result = await requestMessages(
      { selection: provider.selection, body: body() },
      provider.fetcher,
    );
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;
    expect(result.toolCalls).toEqual([
      { index: 0, id: "toolu-1", name: "lookup_weather", input: { city: "Oslo" } },
    ]);
    const sent = box.seen[0];
    expect(sent?.url).toBe(anthropicSubscription.inference);
    expect(sent?.headers.get("authorization")).toBe("Bearer access-synthetic-1");
    expect(sent?.headers.has("x-api-key")).toBe(false);
    expect(sent?.headers.get("anthropic-beta")).toBe(
      anthropicSubscription.headers["anthropic-beta"],
    );
    const system = (JSON.parse(sent?.body ?? "{}") as { system: { text: string }[] }).system;
    expect(system[0]?.text).toBe(anthropicSubscription.preamble);
    expect(events[0]?.limits.windows[0]).toMatchObject({ id: "5h", usedPercent: 50 });
    expect(provider.subscriptionUsage?.()?.windows[0]?.name).toBe("five-hour");
    expect(JSON.stringify(result)).not.toContain("access-synthetic-1");
  });

  it("an image upload and a message citing the file both carry the Files beta beside the plan's own", async () => {
    const box = routeFixture((seen) =>
      seen.url === FILES_ENDPOINT ? json({ id: "file_synthetic1" }) : toolStream(),
    );
    signedIn(box.accounts);
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "messages") throw new Error("expected a Messages provider");
    const text = imageBlock({ name: "a.png", mimeType: "image/png", data: "iVBORw0KGgo=" });
    const delivery = await imageDelivery("provider-files", [text], {
      provider: "messages",
      fetcher: provider.fetcher,
      apiKey: provider.selection.apiKey,
      signal: undefined,
    });
    expect([...(delivery?.files?.values() ?? [])]).toEqual(["file_synthetic1"]);
    const upload = box.seen[0];
    expect(upload?.url).toBe(FILES_ENDPOINT);
    expect(upload?.headers.get("authorization")).toBe("Bearer access-synthetic-1");
    expect(upload?.headers.get("anthropic-beta")).toBe(
      `${anthropicSubscription.headers["anthropic-beta"]},${FILES_BETA}`,
    );
    const cited = {
      ...body(),
      messages: [
        {
          role: "user",
          content: [{ type: "image", source: { type: "file", file_id: "file_synthetic1" } }],
        },
      ],
    };
    await requestMessages({ selection: provider.selection, body: cited }, provider.fetcher);
    const sent = box.seen[1];
    expect(sent?.url).toBe(anthropicSubscription.inference);
    expect(sent?.headers.get("anthropic-beta")).toBe(
      `${anthropicSubscription.headers["anthropic-beta"]},${FILES_BETA}`,
    );
  });

  it("retries once after a 401 with a refreshed token, and classifies terminal errors", async () => {
    const box = routeFixture((seen) => {
      if (seen.url.includes("oauth/token"))
        return json({
          access_token: "access-synthetic-2",
          refresh_token: "refresh-synthetic-2",
          expires_in: 3600,
        });
      return seen.headers.get("authorization") === "Bearer access-synthetic-2"
        ? toolStream()
        : new Response(null, { status: 401 });
    });
    signedIn(box.accounts);
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "messages") throw new Error("expected a Messages provider");
    const ok = await requestMessages(
      { selection: provider.selection, body: body() },
      provider.fetcher,
    );
    expect(ok.status).toBe("completed");

    const limited = routeFixture(
      () => new Response(null, { status: 429, headers: { "retry-after": "120" } }),
    );
    const events: { limits: { blockedUntil: string | null; source: string } }[] = [];
    limited.accounts.onLimits((event) => events.push(event));
    signedIn(limited.accounts);
    const throttled = limited.accounts.providers()[0];
    if (throttled?.kind !== "messages") throw new Error("expected a Messages provider");
    const rejected = await requestMessages(
      { selection: throttled.selection, body: body() },
      throttled.fetcher,
    );
    expect(rejected).toMatchObject({
      status: "rejected",
      error: { kind: "rate-limited", status: 429 },
    });
    expect(events[0]?.limits).toMatchObject({ source: "rate-limit-error" });
    expect(Date.parse(events[0]?.limits.blockedUntil ?? "")).toBeGreaterThan(Date.now() + 100_000);
  });

  it("cancels an in-flight stream", async () => {
    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    const box = routeFixture((seen) => {
      reached();
      return hangingStream('event: ping\r\ndata: {"type":"ping"}\r\n\r\n', seen).response;
    });
    signedIn(box.accounts);
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "messages") throw new Error("expected a Messages provider");
    const controller = new AbortController();
    const pending = requestMessages(
      { selection: provider.selection, body: body(), signal: controller.signal },
      provider.fetcher,
    );
    await arrived;
    controller.abort();
    const result = await pending;
    expect(result).toMatchObject({ status: "unknown", error: { kind: "cancelled" } });
  });
});

describe("probe classification", () => {
  it("names the failure kind without echoing the body", async () => {
    const statuses = [
      [403, "forbidden"],
      [402, "payment"],
      [429, "rate-limit"],
      [503, "server"],
      [400, "rejected"],
    ] as const;
    for (const [status, kind] of statuses) {
      const box = routeFixture(() => new Response("token-in-body access-synthetic-1", { status }));
      const record = signedIn(box.accounts);
      const failure = await box.accounts.limits(record.id).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(failure).toBeInstanceOf(ProviderProbeError);
      expect(failure).toMatchObject({ kind, status });
      expect((failure as Error).message).not.toContain("access-synthetic-1");
    }
    // A 401 refreshes once; the refresh endpoint here refuses too, so the login must be redone.
    const refused = routeFixture(() => new Response(null, { status: 401 }));
    await expect(refused.accounts.limits(signedIn(refused.accounts).id)).rejects.toThrow(
      "Provider token exchange failed",
    );
  });
});
