import { describe, expect, it } from "vitest";
import { json, routeFixture } from "../../../../helpers/provider-route-fixture.ts";
import { parseProviderLimits } from "../../../../../packages/protocol/src/provider-limits.ts";
import { requestChatCompletions } from "../../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { limitsFromHeaders } from "../../../../../packages/runtime/src/providers/_shared/header-limits.ts";
import { parseOpenRouterModels } from "../../../../../packages/runtime/src/providers/openrouter/models.ts";
import {
  OPENROUTER_ROUTING_DEFAULTS,
  openrouterOptionsJson,
} from "../../../../../packages/runtime/src/providers/openrouter/routing.ts";
import { parseOpenRouterKey } from "../../../../../packages/runtime/src/providers/openrouter/usage.ts";

// Synthetic fixtures in the documented response shapes. Route label: offline-tested.
const NOW = Date.parse("2026-11-22T12:00:00Z"); // a Sunday
const ACCOUNT = {
  provider: "openrouter",
  accountId: "main",
  model: "anthropic/claude-test",
  optionsJson: "",
};

function chatRoute(respond: Parameters<typeof routeFixture>[0], optionsJson = "") {
  const box = routeFixture(respond);
  box.accounts.saveCredential({ ...ACCOUNT, optionsJson }, "or-key-synthetic-1");
  const provider = box.accounts.providers()[0];
  if (provider?.kind !== "chat-completions")
    throw new Error("expected a chat-completions provider");
  return { ...box, provider };
}
const request = (
  provider: Awaited<ReturnType<typeof chatRoute>>["provider"],
  signal?: AbortSignal,
) => ({
  selection: provider.selection,
  service: "openrouter" as const,
  ...(provider.openrouter === undefined ? {} : { openrouter: provider.openrouter }),
  ...(signal === undefined ? {} : { signal }),
  body: {
    messages: [{ role: "user", content: "weather?" }],
    tools: [
      {
        type: "function",
        function: { name: "lookup_weather", description: "w", parameters: { type: "object" } },
      },
    ],
  },
});
const toolCompletion = () =>
  json({
    id: "gen-1",
    object: "chat.completion",
    created: 1_800_000_000,
    model: "anthropic/claude-test",
    system_fingerprint: null,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call-1",
              type: "function",
              function: { name: "lookup_weather", arguments: '{"city":"Oslo"}' },
            },
          ],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
  });

describe("openrouter routing defaults", () => {
  it("fills privacy, fallback, and tool-parameter defaults so no provider-options JSON is hand-written", async () => {
    const { provider, seen } = chatRoute(() => toolCompletion());
    expect(provider.openrouter).toEqual(OPENROUTER_ROUTING_DEFAULTS);
    const result = await requestChatCompletions(request(provider), provider.fetcher);
    expect(result.status).toBe("completed");
    expect(JSON.parse(seen[0]?.body ?? "{}").provider).toEqual({
      data_collection: "deny",
      allow_fallbacks: true,
      require_parameters: true,
    });
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer or-key-synthetic-1");
  });

  it("lets a user override any one choice with a bare routing object, and still validates it", async () => {
    const { provider, seen } = chatRoute(
      () => toolCompletion(),
      '{"only":["anthropic"],"sort":"throughput","dataCollection":"allow","requireParameters":false}',
    );
    expect(provider.openrouter).toEqual({
      only: ["anthropic"],
      sort: "throughput",
      dataCollection: "allow",
      allowFallbacks: true,
      requireParameters: false,
    });
    await requestChatCompletions(request(provider), provider.fetcher);
    expect(JSON.parse(seen[0]?.body ?? "{}").provider).toEqual({
      only: ["anthropic"],
      sort: "throughput",
      data_collection: "allow",
      allow_fallbacks: true,
      require_parameters: false,
    });
    expect(() => chatRoute(() => toolCompletion(), '{"sort":"cheapest"}')).toThrow(/./u);
    expect(() => chatRoute(() => toolCompletion(), '{"only":[]}')).toThrow(/./u);
    expect(() => chatRoute(() => toolCompletion(), "not json")).toThrow(
      "Invalid OpenRouter routing options",
    );
  });

  it("accepts the full namespaced form and completes it", () => {
    const full = JSON.parse(
      openrouterOptionsJson(
        '{"chat-completions":{"service":"openrouter","openrouter":{"allowFallbacks":false}}}',
      ),
    );
    expect(full["chat-completions"].openrouter).toEqual({
      ...OPENROUTER_ROUTING_DEFAULTS,
      allowFallbacks: false,
    });
  });
});

describe("openrouter catalog", () => {
  it("lists models with tools, vision, reasoning, context, and per-million prices", async () => {
    const { accounts, seen } = chatRoute((req) =>
      req.url.endsWith("/models")
        ? json({
            data: [
              {
                id: "anthropic/claude-test",
                name: "Claude Test",
                context_length: 200000,
                top_provider: { max_completion_tokens: 64000 },
                architecture: { input_modalities: ["text", "image"] },
                pricing: { prompt: "0.000003", completion: "0.000015" },
                supported_parameters: ["tools", "reasoning", "temperature"],
              },
              {
                id: "vendor/plain",
                name: "Plain",
                context_length: 8000,
                architecture: { input_modalities: ["text"] },
                supported_parameters: ["temperature"],
              },
              { id: "openrouter/auto", name: "Auto" },
              { id: "vendor/plain:online" },
            ],
          })
        : new Response(null, { status: 500 }),
    );
    const id = accounts.auth.store.records()[0]?.id ?? "";
    const models = await accounts.models(id);
    expect(seen[0]?.url).toBe("https://openrouter.ai/api/v1/models");
    expect(models).toEqual([
      {
        id: "anthropic/claude-test",
        name: "Claude Test",
        contextWindow: 200000,
        maxOutputTokens: 64000,
        tools: true,
        vision: true,
        reasoning: { efforts: [], thinking: [] },
        pricing: { input: 3, output: 15 },
        source: "provider-list",
      },
      {
        id: "vendor/plain",
        name: "Plain",
        contextWindow: 8000,
        maxOutputTokens: null,
        tools: false,
        vision: false,
        reasoning: null,
        pricing: null,
        source: "provider-list",
      },
    ]);
    expect(parseOpenRouterModels({})).toBeUndefined();
  });
});

describe("openrouter limits and errors", () => {
  it("reports the key credit limit as a cycle window with its next UTC reset, and spend", async () => {
    const { accounts } = chatRoute(() =>
      json({
        data: {
          label: "synthetic",
          usage: 30,
          limit: 50,
          limit_remaining: 20,
          limit_reset: "weekly",
          is_free_tier: false,
        },
      }),
    );
    const events: unknown[] = [];
    accounts.onLimits((event) => events.push(event));
    const limits = await accounts.limits(accounts.auth.store.records()[0]?.id ?? "");
    expect(limits).toMatchObject({
      provider: "openrouter",
      billing: "API billing",
      source: "key-endpoint",
      spend: { used: 30, limit: 50, unit: "USD" },
    });
    expect(events).toHaveLength(1);
    const key = parseOpenRouterKey(
      { data: { usage: 10, limit: 10, limit_remaining: 0, limit_reset: "monthly" } },
      { accountId: "main", now: NOW },
    );
    expect(key?.windows[0]).toMatchObject({
      id: "monthly",
      usedPercent: 100,
      status: "exhausted",
      resetsAt: "2026-12-01T00:00:00.000Z",
    });
    expect(key?.blockedUntil).toBe("2026-12-01T00:00:00.000Z");
    const weekly = parseOpenRouterKey(
      { data: { usage: 1, limit: 10, limit_remaining: 9, limit_reset: "weekly" } },
      { accountId: "main", now: NOW },
    );
    expect(weekly?.windows[0]?.resetsAt).toBe("2026-11-23T00:00:00.000Z");
    const unlimited = parseOpenRouterKey(
      { data: { usage: 5, limit: null } },
      { accountId: "main", now: NOW },
    );
    expect(unlimited?.windows).toEqual([]);
    expect(parseProviderLimits(key)).toEqual(key);
    expect(
      parseOpenRouterKey({ data: { limit: 5 } }, { accountId: "main", now: NOW }),
    ).toBeUndefined();
  });

  it("classifies 401 and 429 from a completion and turns retry-after into a pause window", async () => {
    const unauthorized = chatRoute(() => new Response(null, { status: 401 }));
    expect(
      await requestChatCompletions(request(unauthorized.provider), unauthorized.provider.fetcher),
    ).toMatchObject({ status: "rejected", error: { kind: "unauthorized" } });
    const limited = chatRoute(
      () => new Response(null, { status: 429, headers: { "retry-after": "45" } }),
    );
    const events: { limits: { windows: { id: string }[]; blockedUntil: string | null } }[] = [];
    limited.accounts.onLimits((event) => events.push(event as never));
    expect(
      await requestChatCompletions(request(limited.provider), limited.provider.fetcher),
    ).toMatchObject({ status: "rejected", error: { kind: "rate-limited" } });
    expect(events[0]?.limits.windows[0]?.id).toBe("retry");
    expect(Date.parse(events[0]?.limits.blockedUntil ?? "")).toBeGreaterThan(Date.now() + 30_000);
    expect(
      limitsFromHeaders({
        provider: "openrouter",
        accountId: "main",
        headers: new Headers(),
        status: 200,
        now: NOW,
      }),
    ).toBeUndefined();
  });

  it("cancels before send", async () => {
    const { provider, seen } = chatRoute(() => toolCompletion());
    const controller = new AbortController();
    controller.abort();
    const result = await requestChatCompletions(
      request(provider, controller.signal),
      provider.fetcher,
    );
    expect(result.status).toBe("cancelled");
    expect(seen).toEqual([]);
  });
});
