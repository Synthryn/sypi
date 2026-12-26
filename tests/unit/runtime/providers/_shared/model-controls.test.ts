import { expect, test } from "vitest";
import { uploadScopes } from "../../../../../packages/runtime/src/providers/anthropic/image-files.ts";
import {
  chosenContextWindow,
  contextWindowNotice,
  withModelControls,
  withRequestTuning,
} from "../../../../../packages/runtime/src/providers/_shared/model-controls.ts";
import {
  dialectReasoning,
  validateModelControls,
  type ModelControls,
  type ModelReasoning,
} from "../../../../../packages/protocol/src/model-controls.ts";
import { TRAILING_CONTEXT_MARK } from "../../../../../packages/runtime/src/context/trailing-context.ts";
import type { PrivateRuntimeProvider } from "../../../../../packages/runtime/src/service/application/types.ts";
import { OPENAI_COMPACT_ENDPOINT } from "../../../../../packages/runtime/src/providers/_dialects/responses.ts";
import { captureChatCompletionsOptions } from "../../../../../packages/runtime/src/providers/_dialects/chat-completions-options.ts";
import { serializeChatCompletionsRequestBody } from "../../../../../packages/runtime/src/providers/_dialects/chat-completions-body.ts";
import { OPENROUTER_ROUTING_DEFAULTS } from "../../../../../packages/runtime/src/providers/openrouter/routing.ts";

const cases: readonly [string, string, ModelControls, string, unknown][] = [
  ["responses", "gpt-5", { effort: "high" }, "reasoning", { effort: "high" }],
  [
    "messages",
    "claude-sonnet-4-20250514",
    { thinking: "on", budget: 2048 },
    "thinking",
    { type: "enabled", budget_tokens: 2048 },
  ],
  ["responses", "gpt-5.2", { effort: "xhigh" }, "reasoning", { effort: "xhigh" }],
  ["messages", "claude-opus-4-6", { effort: "max" }, "thinking", { type: "adaptive" }],
  [
    "fireworks",
    "accounts/fireworks/models/gpt-oss-120b",
    { effort: "high" },
    "reasoning_effort",
    "high",
  ],
  [
    "bedrock-converse",
    "anthropic.claude-sonnet-4-20250514-v1:0",
    { thinking: "on", budget: 2048 },
    "additionalModelRequestFields",
    { thinking: { type: "enabled", budget_tokens: 2048 } },
  ],
  [
    "generate-content",
    "gemini-2.5-pro",
    { budget: 256 },
    "generationConfig",
    { thinkingConfig: { thinkingBudget: 256 } },
  ],
  ["deepseek", "deepseek-reasoner", { effort: "max" }, "reasoning_effort", "max"],
  ["cerebras", "gpt-oss-120b", { effort: "low" }, "reasoning_effort", "low"],
  ["groq", "openai/gpt-oss-20b", { effort: "medium" }, "reasoning_effort", "medium"],
  ["moonshot", "kimi-k2.6", { thinking: "off" }, "thinking", { type: "disabled", keep: null }],
  ["meta-responses", "Muse-Spark", { effort: "xhigh" }, "reasoning", { effort: "xhigh" }],
  ["openrouter", "deepseek/deepseek-v4.1-flash", { effort: "low" }, "reasoning", { effort: "low" }],
  ["openrouter", "z-ai/glm-5.4", { effort: "high" }, "reasoning", { effort: "high" }],
];
// What a catalog may claim; each dialect keeps only the part it can phrase.
const OFFERED: ModelReasoning = {
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  thinking: ["on", "off"],
  budget: { min: 128, max: 200000 },
};
function fixture(
  family: string,
  model: string,
  fetcher: typeof fetch,
  reasoning?: ModelReasoning,
): PrivateRuntimeProvider {
  return {
    ...(reasoning ? { modelReasoning: () => reasoning } : {}),
    kind: ["deepseek", "cerebras", "groq", "moonshot", "fireworks", "local", "openrouter"].includes(
      family,
    )
      ? "chat-completions"
      : family,
    service: family,
    selection: { model, accountId: "fixture", apiKey: "fixture-key" },
    credentialReference: "fixture-credential",
    modelReference: "fixture-model",
    label: "Fixture",
    fetcher,
    ...(family === "openrouter" ? { openrouter: OPENROUTER_ROUTING_DEFAULTS } : {}),
    ...(family === "moonshot"
      ? {
          moonshot: {
            thinking: { type: "enabled", keep: "all" },
            maxCompletionTokens: 4096,
            responseMode: "sse",
            cacheWriteTtl: "5m",
          },
        }
      : {}),
  } as PrivateRuntimeProvider;
}
for (const [family, model, controls, field, expected] of cases) {
  test(`${family} ${model} admits supported controls and rejects forced values before transport`, async () => {
    const requests: Record<string, unknown>[] = [];
    const provider = fixture(
      family,
      model,
      async (_input, init) => {
        if (typeof init?.body !== "string") throw new Error("Expected JSON fixture body");
        requests.push(JSON.parse(init.body) as Record<string, unknown>);
        return new Response("ok");
      },
      OFFERED,
    );
    const selected = withModelControls(provider, controls);
    const body =
      selected.kind === "chat-completions"
        ? serializeChatCompletionsRequestBody(
            { messages: [{ role: "user", content: "fixture" }] },
            model,
            captureChatCompletionsOptions(
              {
                service: selected.service ?? "openai",
                ...(selected.thinking ? { thinking: selected.thinking } : {}),
                ...(selected.cerebras ? { cerebras: selected.cerebras } : {}),
                ...(selected.groq ? { groq: selected.groq } : {}),
                ...(selected.fireworks ? { fireworks: selected.fireworks } : {}),
                ...(selected.moonshot ? { moonshot: selected.moonshot } : {}),
                ...(selected.openrouter ? { openrouter: selected.openrouter } : {}),
              },
              model,
            ),
          )
        : JSON.stringify({ max_tokens: 4096, inferenceConfig: { maxTokens: 4096 } });
    await selected.fetcher("https://fixture.invalid/inference", { body });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.[field]).toEqual(expected);
    expect(() => withModelControls(provider, { effort: "forced-unsupported" })).toThrow(
      /Unsupported/,
    );
    expect(requests).toHaveLength(1);
    expect(() =>
      withModelControls(fixture(family, "unknown-model", provider.fetcher), controls),
    ).toThrow(/Unsupported/);
  });
}
test("unknown and unsupported provider families retain defaults but refuse forced thinking", async () => {
  let sends = 0;
  for (const family of [
    "local",
    "xai-responses",
    "azure-responses",
    "bedrock-converse",
    "fireworks",
    "mistral",
    "openrouter",
  ]) {
    const provider = fixture(family, "unknown", async () => {
      sends++;
      return new Response("ok");
    });
    expect(() => withModelControls(provider, { thinking: "on" })).toThrow(/Unsupported/);
    await withModelControls(provider, {}).fetcher("https://fixture.invalid");
  }
  expect(sends).toBe(7);
});
test("thinking budget cannot exceed output or survive explicit off", async () => {
  let sends = 0;
  const provider = fixture(
    "messages",
    "claude-sonnet-4-20250514",
    async () => {
      sends++;
      return new Response("ok");
    },
    { efforts: [], thinking: ["on", "off"], budget: { min: 1024, max: 64000 } },
  );
  expect(() => withModelControls(provider, { thinking: "off", budget: 2048 })).toThrow(
    /Unsupported/,
  );
  expect(() => withModelControls(provider, { budget: 1023 })).toThrow(/Unsupported/);
  expect(() =>
    withModelControls(provider, { budget: 2048 }).fetcher("https://fixture.invalid", {
      body: '{"max_tokens":1024}',
    }),
  ).toThrow(/smaller/);
  expect(sends).toBe(0);
});

test("a catalog's max is neither offered nor accepted on a responses model; a valid effort is", () => {
  const catalog: ModelReasoning = { efforts: ["low", "high", "max"], thinking: [] };
  expect(dialectReasoning("responses", catalog)?.efforts).toEqual(["low", "high"]);
  expect(validateModelControls("responses", "gpt-5", { effort: "high" }, catalog)).toEqual({
    effort: "high",
  });
  expect(() => validateModelControls("responses", "gpt-5", { effort: "max" }, catalog)).toThrow(
    /Unsupported/,
  );
  // The messages dialect can phrase it.
  expect(validateModelControls("messages", "claude-opus-4-6", { effort: "max" }, catalog)).toEqual({
    effort: "max",
  });
});

test("a model without data accepts no controls but the empty set", () => {
  for (const reasoning of [undefined, null, { efforts: [], thinking: [] }]) {
    expect(validateModelControls("responses", "m", {}, reasoning)).toEqual({});
    expect(() => validateModelControls("responses", "m", { effort: "low" }, reasoning)).toThrow(
      /Unsupported/,
    );
    expect(() => validateModelControls("messages", "m", { thinking: "on" }, reasoning)).toThrow(
      /Unsupported/,
    );
  }
});

test("a thinking budget is clamped to what the dialect can send", () => {
  const huge: ModelReasoning = { efforts: [], thinking: ["on"], budget: { min: 1024, max: 1e6 } };
  expect(dialectReasoning("messages", huge)?.budget).toEqual({ min: 1024, max: 128000 });
  expect(dialectReasoning("responses", huge)).toBeNull();
});

/** The body one request leaves with once `tuning` is laid over a provider of this family. */
async function tuned(
  family: string,
  kind: string | undefined,
  tuning: Parameters<typeof withRequestTuning>[1],
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  let sent: Record<string, unknown> = {};
  const fetcher = async (_input: unknown, init?: { body?: unknown }) => {
    sent = JSON.parse(init?.body as string) as Record<string, unknown>;
    return new Response("ok");
  };
  if (family === "anthropic") uploadScopes.set(fetcher, "account@1");
  const provider = {
    ...(kind === undefined ? {} : { kind }),
    service: family,
    selection: { model: String(body["model"]) },
    // The merged listing says these two reason; gpt-4.1 has no data.
    modelReasoning: (model: string) =>
      model === "gpt-6-sol" || model === "gpt-5"
        ? { efforts: ["low", "high"], thinking: [] }
        : null,
    fetcher,
  } as unknown as PrivateRuntimeProvider;
  await withRequestTuning(provider, tuning).fetcher("https://fixture.invalid", {
    body: JSON.stringify(body),
  });
  return sent;
}
const everything = {
  sampling: {
    temperature: 0.5,
    topP: 0.9,
    topK: 40,
    minP: 0.05,
    presencePenalty: 0.2,
    repetitionPenalty: 1.1,
    textVerbosity: "low",
  },
} as const;

test("sampling goes only to the fields each dialect takes", async () => {
  expect(await tuned("anthropic", "messages", everything, { model: "m" })).toEqual({
    model: "m",
    temperature: 0.5,
    top_p: 0.9,
    top_k: 40,
  });
  expect(
    await tuned("google", "generate-content", everything, {
      generationConfig: { maxOutputTokens: 9 },
    }),
  ).toEqual({ generationConfig: { maxOutputTokens: 9, temperature: 0.5, topP: 0.9, topK: 40 } });
  expect(
    await tuned("bedrock", "bedrock-converse", everything, { inferenceConfig: { maxTokens: 9 } }),
  ).toEqual({ inferenceConfig: { maxTokens: 9, temperature: 0.5, topP: 0.9 } });
  expect(await tuned("openai", "chat-completions", everything, { model: "m" })).toEqual({
    model: "m",
    temperature: 0.5,
    top_p: 0.9,
    presence_penalty: 0.2,
  });
  expect(await tuned("fireworks", "chat-completions", everything, { model: "m" })).toEqual({
    model: "m",
    temperature: 0.5,
    top_p: 0.9,
    top_k: 40,
    min_p: 0.05,
    presence_penalty: 0.2,
    repetition_penalty: 1.1,
  });
  // OpenAI's Responses take the answer length alone.
  expect(await tuned("openai", undefined, everything, { model: "m" })).toEqual({
    model: "m",
    text: { verbosity: "low" },
  });
});

test("nothing is sent where a dialect takes none of it, and nothing is wrapped when nothing is set", async () => {
  for (const [family, kind] of [
    ["xai", "xai-responses"],
    ["azure", "azure-responses"],
    ["meta", "meta-responses"],
  ] as const)
    expect(await tuned(family, kind, everything, { model: "m" })).toEqual({ model: "m" });
  const provider = {
    kind: "messages",
    selection: { model: "m" },
    fetcher: async () => new Response("ok"),
  } as never;
  expect(withRequestTuning(provider, undefined)).toBe(provider);
  expect(withRequestTuning(provider, { sampling: {} })).toBe(provider);
});

test("a thinking Messages request keeps its own sampling, but takes the tier", async () => {
  const request = { model: "m", thinking: { type: "enabled", budget_tokens: 2048 } };
  expect(
    await tuned(
      "anthropic",
      "messages",
      { ...everything, anthropicTier: "standard_only" },
      request,
    ),
  ).toEqual({ ...request, service_tier: "standard_only" });
});

test("tiers and the routing variant reach only the service they belong to", async () => {
  const tuning = { openaiTier: "flex", anthropicTier: "auto", openrouterVariant: "nitro" };
  expect(await tuned("openai", "chat-completions", tuning, { model: "gpt-5" })).toEqual({
    model: "gpt-5",
    service_tier: "flex",
  });
  expect(await tuned("openrouter", "chat-completions", tuning, { model: "vendor/m" })).toEqual({
    model: "vendor/m:nitro",
  });
  // An id that already names a variant keeps it.
  expect(await tuned("openrouter", "chat-completions", tuning, { model: "vendor/m:free" })).toEqual(
    {
      model: "vendor/m:free",
    },
  );
  expect(await tuned("groq", "chat-completions", tuning, { model: "m" })).toEqual({ model: "m" });
});

test("a tier goes to a model that takes it and is left out for one that does not", async () => {
  const flex = { openaiTier: "flex" };
  for (const kind of ["chat-completions", undefined] as const) {
    expect(await tuned("openai", kind, flex, { model: "gpt-5" })).toMatchObject({
      service_tier: "flex",
    });
    // gpt-4o has no flex tier; a provider-wide choice is not forced on it.
    expect(await tuned("openai", kind, flex, { model: "gpt-4o" })).not.toHaveProperty(
      "service_tier",
    );
    expect(await tuned("openai", kind, { openaiTier: "auto" }, { model: "gpt-4o" })).toMatchObject({
      service_tier: "auto",
    });
  }
  // The model's own choice wins over the provider-wide one, and is checked against that model.
  const own = {
    openaiTier: "default",
    modelTiers: { "gpt-4o": "priority", "gpt-5-nano": "priority" },
  };
  expect(await tuned("openai", undefined, own, { model: "gpt-4o" })).toMatchObject({
    service_tier: "priority",
  });
  expect(await tuned("openai", undefined, own, { model: "gpt-5-nano" })).not.toHaveProperty(
    "service_tier",
  );
  expect(await tuned("openai", undefined, own, { model: "gpt-5" })).toMatchObject({
    service_tier: "default",
  });
  // Another service's Responses endpoint never gets it.
  expect(await tuned("azure", "azure-responses", flex, { model: "gpt-5" })).not.toHaveProperty(
    "service_tier",
  );
});

test("Anthropic fast mode is sent as speed to a model that has it, and only to Anthropic's own account", async () => {
  const fast = { modelTiers: { "claude-opus-5-5": "fast", "claude-sonnet-4-5": "fast" } };
  expect(await tuned("anthropic", "messages", fast, { model: "claude-opus-5-5" })).toEqual({
    model: "claude-opus-5-5",
    speed: "fast",
  });
  expect(await tuned("anthropic", "messages", fast, { model: "claude-sonnet-4-5" })).toEqual({
    model: "claude-sonnet-4-5",
  });
  expect(await tuned("minimax-anthropic", "messages", fast, { model: "claude-opus-5-5" })).toEqual({
    model: "claude-opus-5-5",
  });
});

test("a provider-wide Anthropic fast tier sends speed to a model that has it and nothing to one that does not", async () => {
  const wide = { anthropicTier: "fast" } as const;
  expect(await tuned("anthropic", "messages", wide, { model: "claude-opus-5-5" })).toEqual({
    model: "claude-opus-5-5",
    speed: "fast",
  });
  expect(await tuned("anthropic", "messages", wide, { model: "claude-sonnet-4-5" })).toEqual({
    model: "claude-sonnet-4-5",
  });
});

async function sentWith(
  family: string,
  kind: string | undefined,
  tuning: Parameters<typeof withRequestTuning>[1],
  model: string,
  providerId?: string,
): Promise<{ body: Record<string, unknown>; beta: string | null }> {
  let seen: { body: Record<string, unknown>; beta: string | null } = { body: {}, beta: null };
  const fetcher = async (_input: unknown, init?: RequestInit) => {
    seen = {
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
      beta: new Headers(init?.headers).get("anthropic-beta"),
    };
    return new Response("ok");
  };
  if (family === "anthropic") uploadScopes.set(fetcher, "account@1");
  const provider = {
    ...(kind === undefined ? {} : { kind }),
    ...(providerId === undefined ? {} : { providerId }),
    selection: { model },
    fetcher,
  } as unknown as PrivateRuntimeProvider;
  await withRequestTuning(provider, tuning).fetcher("https://fixture.invalid", {
    body: JSON.stringify({ model }),
    headers: { "anthropic-beta": "files-api-2025-04-14" },
  });
  return seen;
}

test("Opus 5 fast mode sends the speed field with its beta header; models that need none, or another tier, get neither", async () => {
  const fast = {
    modelTiers: { "claude-opus-5": "fast", "claude-opus-5-5": "fast", "claude-sonnet-4-5": "fast" },
  };
  expect(await sentWith("anthropic", "messages", fast, "claude-opus-5")).toEqual({
    body: { model: "claude-opus-5", speed: "fast" },
    beta: "files-api-2025-04-14,fast-mode-2026-02-01",
  });
  // Opus 5.5 takes the field with no beta; a model without fast mode takes neither.
  expect(await sentWith("anthropic", "messages", fast, "claude-opus-5-5")).toEqual({
    body: { model: "claude-opus-5-5", speed: "fast" },
    beta: "files-api-2025-04-14",
  });
  expect(await sentWith("anthropic", "messages", fast, "claude-sonnet-4-5")).toEqual({
    body: { model: "claude-sonnet-4-5" },
    beta: "files-api-2025-04-14",
  });
  const standard = { modelTiers: { "claude-opus-5": "standard_only" } };
  expect(await sentWith("anthropic", "messages", standard, "claude-opus-5")).toEqual({
    body: { model: "claude-opus-5", service_tier: "standard_only" },
    beta: "files-api-2025-04-14",
  });
  // A gateway that is not Anthropic's account gets neither.
  expect(await sentWith("gateway", "messages", fast, "claude-opus-5")).toEqual({
    body: { model: "claude-opus-5" },
    beta: "files-api-2025-04-14",
  });
});

test("only OpenAI's own Responses accounts get the tier and the verbosity; a custom Responses endpoint gets neither", async () => {
  const tuning = { openaiTier: "flex", sampling: { textVerbosity: "low" as const } };
  for (const id of ["openai", "openai-codex", undefined])
    expect((await sentWith("openai", "responses", tuning, "gpt-5", id)).body).toEqual({
      model: "gpt-5",
      service_tier: "flex",
      text: { verbosity: "low" },
    });
  expect((await sentWith("custom", "responses", tuning, "gpt-5", "my-lab")).body).toEqual({
    model: "gpt-5",
  });
  expect((await sentWith("custom", undefined, tuning, "gpt-5", "my-lab")).body).toEqual({
    model: "gpt-5",
  });
});

test("a Messages gateway that is not Anthropic's gets neither the tier nor top_k", async () => {
  expect(
    await tuned(
      "minimax-anthropic",
      "messages",
      { ...everything, anthropicTier: "auto" },
      { model: "m" },
    ),
  ).toEqual({ model: "m", temperature: 0.5, top_p: 0.9 });
});

test("OpenAI reasoning models get no sampling but keep the tier; other chat models keep both", async () => {
  const tuning = { ...everything, openaiTier: "flex" };
  expect(await tuned("openai", "chat-completions", tuning, { model: "gpt-6-sol" })).toEqual({
    model: "gpt-6-sol",
    service_tier: "flex",
  });
  expect(await tuned("openai", "chat-completions", tuning, { model: "gpt-5" })).toEqual({
    model: "gpt-5",
    service_tier: "flex",
  });
  expect(await tuned("openai", "chat-completions", tuning, { model: "gpt-4.1" })).toMatchObject({
    temperature: 0.5,
  });
});

test("tuning keeps the account's upload scope and passes an upload body through untouched", async () => {
  const seen: unknown[] = [];
  const fetcher = async (_input: unknown, init?: { body?: unknown }) => {
    seen.push(init?.body);
    return new Response("ok");
  };
  uploadScopes.set(fetcher, "account@1");
  const provider = {
    kind: "messages",
    selection: { model: "m" },
    fetcher,
  } as unknown as PrivateRuntimeProvider;
  const tunedProvider = withRequestTuning(provider, everything);
  expect(uploadScopes.get(tunedProvider.fetcher)).toBe("account@1");
  const form = new FormData();
  await tunedProvider.fetcher("https://fixture.invalid", { method: "POST", body: form });
  expect(seen).toEqual([form]);
});

/** One inference request through the tuned provider: what reached the network, headers included. */
async function sentThrough(
  family: string,
  kind: string | undefined,
  tuning: Parameters<typeof withRequestTuning>[1],
  body: Record<string, unknown>,
  supported?: number,
  cacheMarkers?: true,
): Promise<{ body: Record<string, unknown>; headers: Headers }> {
  let seen: { body: Record<string, unknown>; headers: Headers } | undefined;
  const fetcher = async (
    _input: unknown,
    init?: { body?: unknown; headers?: ConstructorParameters<typeof Headers>[0] },
  ) => {
    seen = {
      body: JSON.parse(init?.body as string) as Record<string, unknown>,
      headers: new Headers(init?.headers),
    };
    return new Response("ok");
  };
  if (family === "anthropic") uploadScopes.set(fetcher, "account@1");
  const provider = {
    ...(cacheMarkers ? { cacheMarkers } : {}),
    ...(kind === undefined ? {} : { kind }),
    service: family,
    selection: {
      model: String(body["model"]),
      ...(family === "xai" ? { service: "xai" } : {}),
    },
    fetcher,
  } as unknown as PrivateRuntimeProvider;
  await withRequestTuning(provider, tuning, () => supported).fetcher("https://fixture.invalid", {
    body: JSON.stringify(body),
    headers: { "anthropic-beta": "files-api-2025-04-14" },
  });
  return seen as NonNullable<typeof seen>;
}

const conversation = {
  model: "claude",
  system: "be brief",
  tools: [{ name: "a" }, { name: "b" }],
  messages: [
    { role: "user", content: "first" },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
    { role: "user", content: [{ type: "text", text: "second" }] },
  ],
};

test("Anthropic requests cache the system prompt, the tools and the newest message", async () => {
  const short = (
    await sentThrough("anthropic", "messages", { cacheRetention: "short" }, conversation)
  ).body as typeof conversation;
  const mark = { type: "ephemeral", ttl: "5m" };
  expect(short.system).toEqual([{ type: "text", text: "be brief", cache_control: mark }]);
  expect(short.tools).toEqual([{ name: "a" }, { name: "b", cache_control: mark }]);
  expect(short.messages[0]).toEqual(conversation.messages[0]);
  expect(short.messages[2]?.content).toEqual([
    { type: "text", text: "second", cache_control: mark },
  ]);

  const long = (
    await sentThrough("anthropic", "messages", { cacheRetention: "long" }, conversation)
  ).body as typeof conversation;
  expect(JSON.stringify(long)).toContain('"ttl":"1h"');
  expect(JSON.stringify(long)).not.toContain('"ttl":"5m"');
});

test("a string turn becomes a text block that can carry the breakpoint", async () => {
  const sent = (
    await sentThrough(
      "anthropic",
      "messages",
      { cacheRetention: "short" },
      {
        model: "claude",
        messages: [{ role: "user", content: "hello" }],
      },
    )
  ).body as { messages: { content: unknown }[] };
  expect(sent.messages[0]?.content).toEqual([
    { type: "text", text: "hello", cache_control: { type: "ephemeral", ttl: "5m" } },
  ]);
});

test("never more than four breakpoints, counting those already in the request", async () => {
  const marked = { type: "text", text: "x", cache_control: { type: "ephemeral" } };
  const sent = (
    await sentThrough(
      "anthropic",
      "messages",
      { cacheRetention: "short" },
      {
        ...conversation,
        system: [marked, marked, marked],
      },
    )
  ).body;
  expect(JSON.stringify(sent).split('"cache_control"').length - 1).toBe(4);
});

test("no retention setting, or a gateway that is not Anthropic's, sends no cache_control", async () => {
  expect(
    JSON.stringify((await sentThrough("anthropic", "messages", {}, conversation)).body),
  ).not.toContain("cache_control");
  expect(
    JSON.stringify(
      (await sentThrough("minimax-anthropic", "messages", { cacheRetention: "long" }, conversation))
        .body,
    ),
  ).not.toContain("cache_control");
});

test("OpenAI Responses takes the retention and a cache key shared by one set of instructions", async () => {
  const request = { model: "gpt-5", instructions: "rules", input: [] };
  const short = (await sentThrough("openai", undefined, { cacheRetention: "short" }, request)).body;
  const long = (await sentThrough("openai", undefined, { cacheRetention: "long" }, request)).body;
  expect(short["prompt_cache_retention"]).toBe("in_memory");
  expect(long["prompt_cache_retention"]).toBe("24h");
  expect(short["prompt_cache_key"]).toBe(long["prompt_cache_key"]);
  const other = (
    await sentThrough(
      "openai",
      undefined,
      { cacheRetention: "short" },
      { ...request, instructions: "other" },
    )
  ).body;
  expect(other["prompt_cache_key"]).not.toBe(short["prompt_cache_key"]);
  // Another service speaking Responses may reject the fields, so it gets none.
  expect((await sentThrough("xai", undefined, { cacheRetention: "long" }, request)).body).toEqual(
    request,
  );
  // Chat completions have no such field.
  expect(
    (await sentThrough("openai", "chat-completions", { cacheRetention: "long" }, { model: "m" }))
      .body,
  ).toEqual({ model: "m" });
});

test("each OpenAI model is asked for the cache lifetime in the field it takes", async () => {
  const lifetime = async (model: string, cacheRetention: "short" | "long") => {
    const { body } = await sentThrough(
      "openai",
      undefined,
      { cacheRetention },
      { model, instructions: "rules", input: [] },
    );
    return [body["prompt_cache_options"], body["prompt_cache_retention"]];
  };
  for (const model of ["gpt-6.2-sol", "gpt-6-luna", "gpt-5.6-terra"]) {
    expect(await lifetime(model, "short"), model).toEqual([{ ttl: "30m" }, undefined]);
    expect(await lifetime(model, "long"), model).toEqual([{ ttl: "12h" }, undefined]);
  }
  // GPT-5.5 refuses in_memory.
  expect(await lifetime("gpt-5.5", "short")).toEqual([undefined, "24h"]);
  for (const model of ["gpt-5.4", "gpt-5.1-codex", "gpt-4.1", "gpt-4.1-2025-04-14"]) {
    expect(await lifetime(model, "short"), model).toEqual([undefined, "in_memory"]);
    expect(await lifetime(model, "long"), model).toEqual([undefined, "24h"]);
  }
  for (const model of ["gpt-4o", "gpt-5.4-mini", "some-compatible-model"])
    expect(await lifetime(model, "long"), model).toEqual([undefined, "in_memory"]);
});

test("a model that bills top-level instructions uncached gets them as its first message", async () => {
  const input = [{ role: "user", content: "hi" }];
  const send = async (model: string, providerId?: string, url = "https://fixture.invalid") => {
    let sent: Record<string, unknown> = {};
    const provider = {
      ...(providerId === undefined ? {} : { providerId }),
      selection: { model },
      fetcher: async (_input: unknown, init?: { body?: unknown }) => {
        sent = JSON.parse(init?.body as string) as Record<string, unknown>;
        return new Response("ok");
      },
    } as unknown as PrivateRuntimeProvider;
    await withRequestTuning(provider, undefined).fetcher(url, {
      body: JSON.stringify({ model, instructions: "rules", input }),
    });
    return [sent["instructions"], sent["input"]];
  };
  const first = [undefined, [{ role: "developer", content: "rules" }, ...input]];
  const kept = ["rules", input];
  expect(await send("gpt-6.2-sol")).toEqual(first);
  expect(await send("gpt-6.2-sol", "openai")).toEqual(first);
  expect(await send("gpt-6-sol", "openai")).toEqual(kept);
  // The ChatGPT plan, a custom endpoint and the compact request need the field where it was.
  expect(await send("gpt-6.2-sol", "openai-codex")).toEqual(kept);
  expect(await send("gpt-6.2-sol", "responses-compatible")).toEqual(kept);
  expect(await send("gpt-6.2-sol", "openai", OPENAI_COMPACT_ENDPOINT)).toEqual(kept);
});

test("moved instructions still choose the cache route", async () => {
  const route = async (instructions: string) =>
    (
      await sentThrough(
        "openai",
        undefined,
        { cacheRetention: "short" },
        { model: "gpt-6.2-sol", instructions, input: [] },
      )
    ).body["prompt_cache_key"];
  expect(await route("rules")).toMatch(/^[a-f0-9]{32}$/u);
  expect(await route("rules")).not.toBe(await route("other"));
});

test("Claude 4.6 and later take their whole window without the long-context beta", async () => {
  for (const model of ["claude-opus-4-6", "claude-opus-5-6", "claude-sonnet-4-6-20260217"]) {
    const { headers } = await sentThrough(
      "anthropic",
      "messages",
      { contextWindows: { [model]: 1_000_000 } },
      { ...conversation, model },
      1_000_000,
    );
    expect(headers.get("anthropic-beta"), model).toBe("files-api-2025-04-14");
  }
});

const beta = (headers: Headers) => headers.get("anthropic-beta");

const FILES = "files-api-2025-04-14";
const LONG = `${FILES},context-1m-2025-08-07`;
const betaFor = async (family: string, window: number | undefined, supported: number | undefined) =>
  beta(
    (
      await sentThrough(
        family,
        "messages",
        window === undefined ? {} : { contextWindows: { claude: window } },
        conversation,
        supported,
      )
    ).headers,
  );

test("on Anthropic's own account any window above 200k up to the maximum turns the beta on; nothing chosen or a smaller one does not", async () => {
  expect(await betaFor("anthropic", 1_000_000, 1_000_000)).toBe(LONG);
  expect(await betaFor("anthropic", 400_000, 1_000_000)).toBe(LONG);
  expect(await betaFor("anthropic", undefined, 1_000_000)).toBe(FILES);
  expect(await betaFor("anthropic", 200_000, 1_000_000)).toBe(FILES);
  expect(await betaFor("anthropic", 128_000, 1_000_000)).toBe(FILES);
});

test("a window above the maximum, or above 200k with no reported maximum, never turns the beta on", async () => {
  expect(await betaFor("anthropic", 1_000_000, 200_000)).toBe(FILES);
  expect(await betaFor("anthropic", 2_000_000, 1_000_000)).toBe(FILES);
  expect(await betaFor("anthropic", 1_000_000, undefined)).toBe(FILES);
});

const bedrock = (fetcher: PrivateRuntimeProvider["fetcher"]) =>
  ({ kind: "messages", service: "bedrock", selection: { model: "claude" }, fetcher }) as never;
const ownFetcher = async () => new Response("ok");
const supported = () => 1_000_000;
const supportedLess = () => 200_000;

test("a route without the beta (Bedrock, Vertex) refuses a window above what it reports instead of ignoring it", async () => {
  uploadScopes.set(ownFetcher, "account@1");
  const own = bedrock(ownFetcher);
  const routed = bedrock(async () => new Response("ok"));
  const tuning = { contextWindows: { claude: 1_000_000 } };
  // Where the route reports 1M, 1M is its standard window and is taken without a beta.
  expect(chosenContextWindow(routed, tuning, supported).window).toBe(1_000_000);
  expect(contextWindowNotice(routed, tuning, { supportedWindow: supported })).toBe("");
  // The own account takes the same choice as an extended window.
  expect(contextWindowNotice(own, tuning, { supportedWindow: supported })).toBe("");
  // Above what the route reports it is refused, visibly.
  expect(chosenContextWindow(routed, tuning, supportedLess).window).toBeUndefined();
  expect(contextWindowNotice(routed, tuning, { supportedWindow: supportedLess })).toMatch(
    /Context window not applied for claude: 1000000 tokens is more than the 200000 this model supports/u,
  );
  // With no reported maximum the own account has no larger window to turn on.
  expect(contextWindowNotice(own, tuning, { supportedWindow: () => undefined })).toMatch(
    /no larger window to turn on/u,
  );
  // A window up to the standard one is taken, and says nothing.
  const smaller = { contextWindows: { claude: 128_000 } };
  expect(chosenContextWindow(routed, smaller, supportedLess).window).toBe(128_000);
  expect(contextWindowNotice(routed, smaller, { supportedWindow: supportedLess })).toBe("");
});

test("with no reported maximum a non-Anthropic choice cannot be checked and is refused visibly; no choice says nothing", () => {
  const routed = {
    kind: "chat-completions",
    selection: { model: "claude" },
    fetcher: async () => new Response("ok"),
  } as never;
  const tuning = { contextWindows: { claude: 50_000 } };
  expect(contextWindowNotice(routed, tuning, { supportedWindow: () => undefined })).toMatch(
    /did not report/u,
  );
  expect(contextWindowNotice(routed, undefined, { supportedWindow: () => undefined })).toBe("");
  expect(contextWindowNotice(routed, tuning, { supportedWindow: () => 128_000 })).toBe("");
});

test("the cache breakpoint goes before the context that differs in every request", async () => {
  const tail = { type: "text", text: `${TRAILING_CONTEXT_MARK}\ntime 12:00` };
  const result = { type: "tool_result", tool_use_id: "t", content: "ok" };
  const mark = { type: "ephemeral", ttl: "5m" };
  for (const messages of [
    [{ role: "user", content: [result, tail] }],
    [
      { role: "user", content: [result] },
      { role: "user", content: [tail] },
    ],
  ]) {
    const { body } = await sentThrough(
      "anthropic",
      "messages",
      { cacheRetention: "short" },
      { model: "claude", messages },
    );
    const blocks = (body as { messages: { content: object[] }[] }).messages.flatMap(
      (message) => message.content,
    );
    expect(blocks).toEqual([{ ...result, cache_control: mark }, tail]);
  }
});

test("a marked gateway gets cache markers for Claude models and for no other", async () => {
  const marked = async (model: string, cacheMarkers?: true) => {
    const { body } = await sentThrough(
      "gateway",
      "messages",
      { cacheRetention: "short" },
      { model, messages: [{ role: "user", content: "hi" }] },
      undefined,
      cacheMarkers,
    );
    return JSON.stringify(body).includes("cache_control");
  };
  expect([
    await marked("anthropic/claude-sonnet", true),
    await marked("some-other-model", true),
    await marked("anthropic/claude-sonnet"),
  ]).toEqual([true, false, false]);
});
