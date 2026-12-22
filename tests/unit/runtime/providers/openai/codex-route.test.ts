import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import {
  fakeIdToken,
  hangingStream,
  json,
  routeFixture,
  sse,
} from "../../../../helpers/provider-route-fixture.ts";
import { parseProviderLimits } from "../../../../../packages/protocol/src/provider-limits.ts";
import { requestResponses } from "../../../../../packages/runtime/src/providers/_dialects/responses.ts";
import { limitsFromHeaders } from "../../../../../packages/runtime/src/providers/_shared/header-limits.ts";
import { CredentialStore } from "../../../../../packages/runtime/src/providers/_shared/credentials.ts";
import { ProviderAuth } from "../../../../../packages/runtime/src/providers/_shared/provider-auth.ts";
import { parseCodexModels } from "../../../../../packages/runtime/src/providers/openai/models.ts";
import { openaiSubscription } from "../../../../../packages/runtime/src/providers/openai/subscription.ts";
import { parseCodexUsage } from "../../../../../packages/runtime/src/providers/openai/usage.ts";

const NOW = Date.parse("2026-11-22T12:00:00Z");
const bodyText = (init: RequestInit): string => (typeof init.body === "string" ? init.body : "");
const CHATGPT_ACCOUNT = "acct-synthetic-1";
const ACCOUNT = {
  provider: "openai-codex",
  accountId: "ignored",
  model: "gpt-5.3-codex",
  optionsJson: "",
};
const idToken = () =>
  fakeIdToken({
    [openaiSubscription.accountNamespace]: { [openaiSubscription.accountClaim]: CHATGPT_ACCOUNT },
  });

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });
}

function signedIn(
  accounts: ReturnType<typeof routeFixture>["accounts"],
  expiresAt = Date.now() + 3_600_000,
) {
  const binding = { ...accounts.binding(ACCOUNT), accountId: CHATGPT_ACCOUNT };
  return accounts.auth.store.save(binding, {
    type: "oauth",
    accessToken: "access-synthetic-1",
    refreshToken: "refresh-synthetic-1",
    expiresAt,
  });
}

describe("codex subscription: login", () => {
  async function auth(respond: (form: URLSearchParams) => Response) {
    const box = routeFixture(() => new Response(null, { status: 500 }));
    const port = await freePort();
    const seen: URLSearchParams[] = [];
    const fetcher = (async (_url: string, init: RequestInit) => {
      const form = new URLSearchParams(bodyText(init));
      seen.push(form);
      return respond(form);
    }) as unknown as typeof fetch;
    const strategies = {
      anthropic: openaiSubscription.oauth,
      "openai-codex": {
        ...openaiSubscription.oauth,
        redirect: `http://localhost:${port}/auth/callback`,
      },
    };
    return {
      login: new ProviderAuth(
        new CredentialStore(box.state, box.workspace),
        fetcher,
        () => NOW,
        strategies,
      ),
      seen,
      port,
    };
  }
  const binding = { provider: "openai-codex", accountId: "pending", model: "m", kind: "responses" };
  const tokens = () =>
    json({
      access_token: "access-synthetic-1",
      refresh_token: "refresh-synthetic-1",
      id_token: idToken(),
      expires_in: 3600,
    });

  it("completes through the local callback and binds the ChatGPT account from the identity token", async () => {
    const { login, seen, port } = await auth(tokens);
    const challenge = await login.begin("owner", "openai-codex", binding);
    expect(challenge.callbackListening).toBe(true);
    const url = new URL(challenge.url);
    expect(url.searchParams.get("originator")).toBe("sypi");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const state = url.searchParams.get("state");
    const callback = await fetch(
      `http://localhost:${port}/auth/callback?code=code-1&state=${state}`,
    );
    expect(callback.status).toBe(200);
    const record = await login.finish("owner", challenge.loginId, "");
    expect(record.binding.accountId).toBe(CHATGPT_ACCOUNT);
    expect(record.secret).toMatchObject({ type: "oauth", accessToken: "access-synthetic-1" });
    expect(seen[0]?.get("grant_type")).toBe("authorization_code");
    expect(seen[0]?.get("code")).toBe("code-1");
    expect(seen[0]?.get("code_verifier")).toBeTruthy();
  });

  it("accepts a pasted callback URL when the listener is unavailable, and rejects bad state or identity", async () => {
    const { login, port } = await auth(tokens);
    const challenge = await login.begin("owner", "openai-codex", binding);
    const state = new URL(challenge.url).searchParams.get("state");
    const bad = await fetch(`http://localhost:${port}/auth/callback?code=x&state=wrong`);
    expect(bad.status).toBe(400);
    await expect(
      login.finish(
        "owner",
        challenge.loginId,
        `http://localhost:${port}/auth/callback?code=x&state=wrong`,
      ),
    ).rejects.toThrow("Invalid authorization state");
    const record = await login.finish(
      "owner",
      challenge.loginId,
      `http://localhost:${port}/auth/callback?code=c2&state=${state}`,
    );
    expect(record.binding.accountId).toBe(CHATGPT_ACCOUNT);

    const noIdentity = await auth(() =>
      json({ access_token: "a", refresh_token: "r", expires_in: 60 }),
    );
    const second = await noIdentity.login.begin("owner", "openai-codex", binding);
    const secondState = new URL(second.url).searchParams.get("state");
    await expect(
      noIdentity.login.finish(
        "owner",
        second.loginId,
        `http://localhost:${noIdentity.port}/auth/callback?code=c&state=${secondState}`,
      ),
    ).rejects.toThrow("Login did not return a ChatGPT account identity");
    expect(noIdentity.login.accounts()).toEqual([]);
  });

  it("reports a failed exchange without detail and frees the callback port on cancel", async () => {
    const { login, port } = await auth(() =>
      json({ error: "bad", detail: "secret-detail" }, { status: 400 }),
    );
    const challenge = await login.begin("owner", "openai-codex", binding);
    const state = new URL(challenge.url).searchParams.get("state");
    await expect(
      login.finish(
        "owner",
        challenge.loginId,
        `http://localhost:${port}/auth/callback?code=c&state=${state}`,
      ),
    ).rejects.toThrow(/^Provider token exchange failed \(HTTP 400 rejected\); login again$/u);
    const again = await login.begin("owner", "openai-codex", binding);
    login.cancel("owner", again.loginId);
    await expect(login.finish("owner", again.loginId, "")).rejects.toThrow(
      "expired or unavailable",
    );
    await expect(fetch(`http://localhost:${port}/auth/callback?code=x&state=y`)).rejects.toThrow(
      /fetch failed/u,
    );
  });
});

describe("codex subscription: refresh, models, limits", () => {
  it("refreshes an expired token with the form grant before listing models", async () => {
    const box = routeFixture((seen) => {
      if (seen.url.includes("/oauth/token")) {
        return json({
          access_token: "access-synthetic-2",
          refresh_token: "refresh-synthetic-2",
          expires_in: 3600,
        });
      }
      return json({
        models: [
          {
            slug: "gpt-5.3-codex",
            display_name: "GPT-5.3 Codex",
            context_window: 272000,
            supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
            input_modalities: ["text", "image"],
          },
          { slug: "internal", visibility: "hide" },
        ],
      });
    });
    const record = signedIn(box.accounts, 1);
    const models = await box.accounts.models(record.id);
    const form = new URLSearchParams(box.seen[0]?.body);
    expect(box.seen[0]?.url).toContain("/oauth/token");
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe("refresh-synthetic-1");
    expect(box.seen[1]?.url).toContain("/codex/models?client_version=");
    expect(box.seen[1]?.headers.get("authorization")).toBe("Bearer access-synthetic-2");
    expect(box.seen[1]?.headers.get("chatgpt-account-id")).toBe(CHATGPT_ACCOUNT);
    expect(models).toEqual([
      {
        id: "gpt-5.3-codex",
        name: "GPT-5.3 Codex",
        contextWindow: 272000,
        maxOutputTokens: null,
        tools: true,
        vision: true,
        reasoning: { efforts: ["low", "high"], thinking: [] },
        pricing: null,
        source: "provider-list",
      },
    ]);
    expect(parseCodexModels({})).toBeUndefined();
  });

  it("parses primary and secondary windows by length, extra limits, the blocked verdict, and plan", () => {
    const limits = parseCodexUsage(
      {
        plan_type: "plus",
        rate_limit: {
          allowed: false,
          limit_reached: true,
          primary_window: {
            used_percent: 97,
            limit_window_seconds: 18000,
            reset_after_seconds: 1800,
            reset_at: Math.floor(NOW / 1000) + 1800,
          },
          secondary_window: {
            used_percent: 30,
            limit_window_seconds: 604800,
            reset_at: Math.floor(NOW / 1000) + 86400 * 4,
          },
        },
        additional_rate_limits: [
          {
            metered_feature: "codex_spark",
            rate_limit: {
              primary_window: {
                used_percent: 100,
                limit_window_seconds: 18000,
                reset_after_seconds: 600,
              },
            },
          },
        ],
        credits: { has_credits: false, balance: "0" },
      },
      { accountId: CHATGPT_ACCOUNT, now: NOW },
    );
    expect(limits?.plan).toBe("plus");
    expect(limits?.windows.map((window) => [window.id, window.usedPercent, window.status])).toEqual(
      [
        ["5h", 100, "exhausted"],
        ["7d", 30, "ok"],
        ["codex-spark:5h", 100, "exhausted"],
      ],
    );
    expect(limits?.windows[0]).toMatchObject({
      resetsAt: new Date(NOW + 1_800_000).toISOString(),
      windowMinutes: 300,
    });
    expect(limits?.blockedUntil).toBe(new Date(NOW + 1_800_000).toISOString());
    expect(parseProviderLimits(limits)).toEqual(limits);
    expect(parseCodexUsage({ rate_limit: null }, { accountId: "a", now: NOW })).toBeUndefined();
  });

  it("fetches usage with the account header and reads x-codex headers from a response", async () => {
    const box = routeFixture(() =>
      json({
        rate_limit: {
          primary_window: {
            used_percent: 12,
            limit_window_seconds: 18000,
            reset_after_seconds: 60,
          },
        },
      }),
    );
    const record = signedIn(box.accounts);
    const limits = await box.accounts.limits(record.id);
    expect(box.seen[0]?.url).toBe("https://chatgpt.com/backend-api/wham/usage");
    expect(box.seen[0]?.headers.get("chatgpt-account-id")).toBe(CHATGPT_ACCOUNT);
    expect(limits?.windows[0]).toMatchObject({ id: "5h", usedPercent: 12 });
    const fromHeaders = limitsFromHeaders({
      provider: "openai-codex",
      accountId: CHATGPT_ACCOUNT,
      headers: new Headers({
        "x-codex-primary-used-percent": "100",
        "x-codex-primary-window-minutes": "300",
        "x-codex-primary-reset-after-seconds": "900",
        "x-codex-secondary-used-percent": "10",
        "x-codex-secondary-window-minutes": "10080",
        "x-codex-secondary-reset-at": String(Math.floor(NOW / 1000) + 86400),
      }),
      status: 200,
      now: NOW,
    });
    expect(fromHeaders?.windows.map((window) => [window.id, window.status])).toEqual([
      ["5h", "exhausted"],
      ["7d", "ok"],
    ]);
    expect(fromHeaders?.blockedUntil).toBe(new Date(NOW + 900_000).toISOString());
  });
});

const body = () => ({
  input: [{ role: "user", content: [{ type: "input_text", text: "weather?" }] }],
  tools: [{ type: "function", name: "lookup_weather", parameters: { type: "object" } }],
});
const call = {
  id: "fc-1",
  type: "function_call",
  call_id: "call-1",
  name: "lookup_weather",
  arguments: '{"city":"Oslo"}',
};
const toolStream = () =>
  sse(
    [
      [
        "response.output_item.added",
        {
          type: "response.output_item.added",
          response_id: "resp-1",
          output_index: 0,
          item: { ...call, arguments: "" },
        },
      ],
      [
        "response.function_call_arguments.delta",
        {
          type: "response.function_call_arguments.delta",
          response_id: "resp-1",
          item_id: "fc-1",
          output_index: 0,
          delta: call.arguments,
        },
      ],
      [
        "response.function_call_arguments.done",
        {
          type: "response.function_call_arguments.done",
          response_id: "resp-1",
          item_id: "fc-1",
          output_index: 0,
          arguments: call.arguments,
        },
      ],
      [
        "response.output_item.done",
        { type: "response.output_item.done", response_id: "resp-1", output_index: 0, item: call },
      ],
      [
        "response.completed",
        {
          type: "response.completed",
          response_id: "resp-1",
          response: {
            id: "resp-1",
            status: "completed",
            output: [call],
            usage: { input_tokens: 4, output_tokens: 2 },
          },
        },
      ],
    ],
    {
      "x-codex-primary-used-percent": "55",
      "x-codex-primary-window-minutes": "300",
      "x-codex-primary-reset-after-seconds": "3600",
    },
  );

describe("codex subscription: streaming", () => {
  it("routes to the plan endpoint with account headers, completes a tool call, and publishes limits", async () => {
    const box = routeFixture(() => toolStream());
    const events: { limits: { windows: { id: string; usedPercent: number | null }[] } }[] = [];
    box.accounts.onLimits((event) => events.push(event as never));
    signedIn(box.accounts);
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "responses") throw new Error("expected a Responses provider");
    const result = await requestResponses(
      { selection: provider.selection, body: body() },
      provider.fetcher,
    );
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;
    expect(result.toolCalls).toMatchObject([{ callId: "call-1", name: "lookup_weather" }]);
    const sent = box.seen[0];
    expect(sent?.url).toBe(openaiSubscription.inference);
    expect(sent?.headers.get("authorization")).toBe("Bearer access-synthetic-1");
    expect(sent?.headers.get("chatgpt-account-id")).toBe(CHATGPT_ACCOUNT);
    expect(JSON.parse(sent?.body ?? "{}")).toMatchObject({ store: false, instructions: "" });
    expect(events[0]?.limits.windows[0]).toMatchObject({ id: "5h", usedPercent: 55 });
    expect(JSON.stringify(result)).not.toContain("access-synthetic-1");
  });

  it("classifies a usage-limit 429 as a blocked window and cancels an in-flight stream", async () => {
    const limited = routeFixture(
      () => new Response(null, { status: 429, headers: { "retry-after": "300" } }),
    );
    const events: { limits: { blockedUntil: string | null } }[] = [];
    limited.accounts.onLimits((event) => events.push(event));
    signedIn(limited.accounts);
    const throttled = limited.accounts.providers()[0];
    if (throttled?.kind !== "responses") throw new Error("expected a Responses provider");
    const rejected = await requestResponses(
      { selection: throttled.selection, body: body() },
      throttled.fetcher,
    );
    expect(rejected).toMatchObject({
      status: "rejected",
      error: { kind: "rate-limited", status: 429 },
    });
    expect(Date.parse(events[0]?.limits.blockedUntil ?? "")).toBeGreaterThan(Date.now() + 200_000);

    let reached!: () => void;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    const box = routeFixture((seen) => {
      reached();
      return hangingStream("event: ping\r\ndata: {}\r\n\r\n", seen).response;
    });
    signedIn(box.accounts);
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "responses") throw new Error("expected a Responses provider");
    const controller = new AbortController();
    const pending = requestResponses(
      { selection: provider.selection, body: body(), signal: controller.signal },
      provider.fetcher,
    );
    await arrived;
    controller.abort();
    expect(await pending).toMatchObject({ error: { kind: "cancelled" } });
  });
});

const message = { id: "m-1", type: "message", role: "assistant", content: [] };
const replyStream = () =>
  sse([
    [
      "response.output_item.added",
      { type: "response.output_item.added", response_id: "resp-2", output_index: 0, item: message },
    ],
    [
      "response.output_text.delta",
      {
        type: "response.output_text.delta",
        response_id: "resp-2",
        item_id: "m-1",
        output_index: 0,
        content_index: 0,
        delta: "ok",
      },
    ],
    [
      "response.output_item.done",
      {
        type: "response.output_item.done",
        response_id: "resp-2",
        output_index: 0,
        item: { ...message, content: [{ type: "output_text", text: "ok" }] },
      },
    ],
    [
      "response.completed",
      {
        type: "response.completed",
        response_id: "resp-2",
        response: {
          id: "resp-2",
          status: "completed",
          output: [
            {
              id: "m-1",
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "ok" }],
            },
          ],
          usage: { input_tokens: 4, output_tokens: 1 },
        },
      },
    ],
  ]).body;

describe("codex subscription: live backend wire shape", () => {
  it("accepts the stream the plan endpoint sends without a content type", async () => {
    // The live backend answers 200 with the event stream and no content-type header at all.
    const box = routeFixture(() => new Response(replyStream(), { status: 200 }));
    signedIn(box.accounts);
    const provider = box.accounts.providers()[0];
    if (provider?.kind !== "responses") throw new Error("expected a Responses provider");
    const result = await requestResponses(
      {
        selection: provider.selection,
        body: {
          instructions: "You are a helpful assistant.",
          input: [{ role: "user", content: [{ type: "input_text", text: "Reply with: ok" }] }],
        },
      },
      provider.fetcher,
    );
    expect(result).toMatchObject({ status: "completed", text: "ok" });
    const sent = box.seen[0];
    expect(JSON.parse(sent?.body ?? "{}")).toEqual({
      model: provider.selection.model,
      instructions: "You are a helpful assistant.",
      input: [{ role: "user", content: [{ type: "input_text", text: "Reply with: ok" }] }],
      stream: true,
      store: false,
    });
    expect(sent?.headers.get("accept")).toBe("text/event-stream");
    expect(sent?.headers.get("openai-beta")).toBe("responses=experimental");
    expect(sent?.headers.get("originator")).toBe(openaiSubscription.headers.originator);
  });
});
