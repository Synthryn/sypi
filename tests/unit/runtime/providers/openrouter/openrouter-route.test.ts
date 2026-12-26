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
import { completionAsStream } from "../../../../helpers/completion-stream.ts";

// Synthetic fixtures in the documented response shapes.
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
  completionAsStream({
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
      /\/models(\/user)?$/u.test(req.url)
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
    // The account's own list, asked with its key; the router's full list goes without one.
    const account = seen.find((req) => req.url === "https://openrouter.ai/api/v1/models/user");
    expect(account?.headers.get("authorization")).toBe("Bearer or-key-synthetic-1");
    const everything = seen.find((req) => req.url === "https://openrouter.ai/api/v1/models");
    expect(everything?.headers.get("authorization")).toBeNull();
    expect(accounts.routerListings.narrowing(id)).toBeUndefined();
    expect(models).toEqual([
      {
        id: "anthropic/claude-test",
        name: "Claude Test",
        contextWindow: 200000,
        maxOutputTokens: 64000,
        tools: true,
        vision: true,
        reasoning: { efforts: ["minimal", "low", "medium", "high"], thinking: [] },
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

  it("offers effort for models that list only include_reasoning or reasoning_effort", () => {
    const models = parseOpenRouterModels({
      data: [
        { id: "z-ai/glm-test", supported_parameters: ["include_reasoning", "tools"] },
        { id: "openai/gpt-test", supported_parameters: ["reasoning_effort"] },
      ],
    });
    expect(models?.map((model) => model.reasoning?.efforts)).toEqual([
      ["minimal", "low", "medium", "high"],
      ["minimal", "low", "medium", "high"],
    ]);
  });

  it("reads a listing larger than a megabyte, then serves it from cache", async () => {
    const filler = "x".repeat(2000);
    const data = Array.from({ length: 700 }, (_, index) => ({
      id: `vendor/model-${index}`,
      name: `Model ${index}`,
      description: filler,
    }));
    data.push({ id: "anthropic/claude-big", name: "Claude Big", description: "" });
    const { accounts, seen } = chatRoute(() => json({ data }));
    const id = accounts.auth.store.records()[0]?.id ?? "";
    const first = await accounts.models(id);
    expect(JSON.stringify({ data }).length).toBeGreaterThan(1_048_576);
    expect(first).toHaveLength(701);
    expect(first.some((model) => model.id === "anthropic/claude-big")).toBe(true);
    expect(await accounts.models(id)).toEqual(first);
    expect(seen.filter((req) => req.url.endsWith("/models/user"))).toHaveLength(1);
    expect(seen.filter((req) => req.url.endsWith("/models"))).toHaveLength(1);
  });

  it("says how many models the account allows when its provider settings leave some out", async () => {
    const all = ["anthropic/claude-test", "z-ai/glm-test", "deepseek/deepseek-test"];
    const { accounts } = chatRoute((req) =>
      json({
        data: (req.url.endsWith("/models/user") ? all.slice(2) : all).map((id) => ({ id })),
      }),
    );
    const id = accounts.auth.store.records()[0]?.id ?? "";
    expect((await accounts.models(id)).map((model) => model.id)).toEqual([
      "deepseek/deepseek-test",
    ]);
    expect(accounts.routerListings.narrowing(id)).toEqual({
      notice:
        "Showing the 1 models your OpenRouter account allows. Change providers at openrouter.ai/settings/privacy",
      models: ["anthropic/claude-test", "z-ai/glm-test"],
    });
  });

  it("lists the account's models without a note when the router's full list cannot be read", async () => {
    const { accounts } = chatRoute((req) =>
      req.url.endsWith("/models/user")
        ? json({ data: [{ id: "deepseek/deepseek-test" }] })
        : new Response("upstream down", { status: 503 }),
    );
    const id = accounts.auth.store.records()[0]?.id ?? "";
    expect((await accounts.models(id)).map((model) => model.id)).toEqual([
      "deepseek/deepseek-test",
    ]);
    expect(accounts.routerListings.narrowing(id)).toBeUndefined();
  });

  it("falls back to the default model alone when the listing cannot be read", async () => {
    const { accounts } = chatRoute(() => new Response("upstream down", { status: 503 }));
    const id = accounts.auth.store.records()[0]?.id ?? "";
    const models = await accounts.models(id);
    expect(models).toHaveLength(1);
    expect(models[0]?.source).toBe("built-in");
  });

  it("still reports a rejected key instead of hiding it behind the bundled list", async () => {
    const { accounts } = chatRoute(() =>
      json({ error: { message: "User not found" } }, { status: 401 }),
    );
    const id = accounts.auth.store.records()[0]?.id ?? "";
    await expect(accounts.models(id)).rejects.toThrow(/./u);
  });
});

/** The router refusing a reply longer than the key's credit covers. */
const refusal = () =>
  new Response(
    JSON.stringify({
      error: {
        code: 402,
        message:
          "This request requires more credits, or fewer max_tokens. You requested up to 32768 tokens, but can only afford 12509. To increase, visit https://openrouter.ai/settings/keys",
      },
    }),
    { status: 402, headers: { "content-type": "application/json" } },
  );
const routed = (message: Record<string, unknown>, finish = "stop") =>
  completionAsStream({
    id: "gen-2",
    provider: "DeepInfra",
    model: "deepseek/deepseek-v4.1-flash",
    object: "chat.completion",
    created: 1_800_000_000,
    choices: [
      {
        index: 0,
        logprobs: null,
        finish_reason: finish,
        native_finish_reason: finish,
        message: { role: "assistant", refusal: null, ...message },
      },
    ],
    usage: {
      prompt_tokens: 9,
      completion_tokens: 5,
      total_tokens: 14,
      cost: 0.00001,
      is_byok: false,
    },
  });

describe("openrouter completions as the router sends them", () => {
  it("completes a plain reply and shows the router's reasoning text", async () => {
    const { provider } = chatRoute(() =>
      routed({
        content: "pong",
        reasoning: "The user wants pong.",
        reasoning_details: [{ type: "reasoning.text", text: "The user wants pong.", index: 0 }],
        annotations: [],
      }),
    );
    const result = await requestChatCompletions(request(provider), provider.fetcher);
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;
    expect(result.text).toBe("pong");
    expect(result.reasoningContent).toBe("The user wants pong.");
  });

  it("assembles tool calls that carry their index, keeping reasoning out of the reply", async () => {
    const said = "I'll look up the weather.";
    const { provider } = chatRoute(() =>
      routed(
        {
          // DeepSeek through the router repeats its short reply as reasoning.
          content: said,
          reasoning: said,
          tool_calls: [
            {
              index: 0,
              id: "call-9",
              type: "function",
              function: { name: "lookup_weather", arguments: '{"city":"Oslo"}' },
            },
          ],
        },
        "tool_calls",
      ),
    );
    const result = await requestChatCompletions(request(provider), provider.fetcher);
    expect(result.status).toBe("completed");
    if (result.status !== "completed") return;
    expect(result.toolCalls.map((call) => [call.callId, call.name, call.arguments])).toEqual([
      ["call-9", "lookup_weather", '{"city":"Oslo"}'],
    ]);
    expect(result.text).toBe(said);
    expect(result.reasoningContent).toBe(said);
  });

  it("refuses a tool call whose index disagrees with its position", async () => {
    const { provider } = chatRoute(() =>
      routed(
        {
          content: null,
          tool_calls: [
            {
              index: 3,
              id: "call-9",
              type: "function",
              function: { name: "lookup_weather", arguments: "{}" },
            },
          ],
        },
        "tool_calls",
      ),
    );
    const result = await requestChatCompletions(request(provider), provider.fetcher);
    expect(result.status).not.toBe("completed");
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
    const sent = Date.now();
    expect(
      await requestChatCompletions(request(limited.provider), limited.provider.fetcher),
    ).toMatchObject({ status: "rejected", error: { kind: "rate-limited" } });
    expect(events[0]?.limits.windows[0]?.id).toBe("retry");
    expect(Date.parse(events[0]?.limits.blockedUntil ?? "")).toBeGreaterThanOrEqual(sent + 45_000);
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

  it("asks for a bounded reply, and for what the credit covers when the router refuses more", async () => {
    const { provider, seen } = chatRoute((_seen, index) =>
      index === 0 ? refusal() : routed({ content: "pong" }),
    );
    const result = await requestChatCompletions(request(provider), provider.fetcher);
    expect(result).toMatchObject({ status: "completed", text: "pong" });
    const asked = seen.map((entry) => JSON.parse(entry.body ?? "{}").max_tokens);
    expect(asked).toEqual([32_768, 12_509]);

    // Asked once more only: a second refusal is the turn's answer.
    const broke = chatRoute(() => refusal());
    expect(
      await requestChatCompletions(request(broke.provider), broke.provider.fetcher),
    ).toMatchObject({ status: "rejected", error: { kind: "http", status: 402 } });
    expect(broke.seen).toHaveLength(2);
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
