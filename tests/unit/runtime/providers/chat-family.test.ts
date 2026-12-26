import { describe, expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  requestChatCompletions,
  type ChatCompletionsRequest,
} from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import {
  reasoningFieldsFor,
  type ChatCompletionsOptions,
} from "../../../../packages/runtime/src/providers/_dialects/chat-completions-request.ts";
import {
  listChatProviderModels,
  modelsRequest,
  type ChatProviderDescriptor,
} from "../../../../packages/runtime/src/providers/_shared/chat-provider.ts";
import { parseOpenAiCompatibleModels } from "../../../../packages/runtime/src/providers/_shared/openai-models.ts";
import { ProviderProbeError } from "../../../../packages/runtime/src/providers/_shared/probe.ts";
import {
  CHAT_PROVIDERS,
  chatProvider,
} from "../../../../packages/runtime/src/providers/registry.ts";

const EXPECTED_IDS = [
  "xai",
  "xai-oauth",
  "deepseek",
  "groq",
  "cerebras",
  "fireworks",
  "together",
  "mistral",
  "nvidia",
  "novita",
  "moonshot",
  "siliconflow",
  "siliconflow-cn",
  "venice",
  "baseten",
  "huggingface",
  "minimax",
  "qianfan",
  "aimlapi",
  "nanogpt",
  "coreweave",
  "aiand",
  "wafer-serverless",
  "ollama",
  "ollama-cloud",
  "lm-studio",
  "vllm",
  "chutes",
  "inception",
  "zenmux",
  "xiaomi",
  "zhipu-coding-plan",
  "synthetic",
  "sambanova",
  "hyperbolic",
  "nebius",
  "parasail",
  "cloudflare-workers-ai",
  "snowflake-cortex",
  "modal",
  "bedrock-mantle",
  "llama-cpp",
  "kilo",
  "opencode-zen",
  "opencode-go",
  "litellm",
  "custom-endpoint",
  "github-copilot",
  "kimi-code",
  "github-copilot-enterprise",
  "devin",
  "cursor",
  "gitlab-duo-agent",
  "kiro",
  "qwen-portal",
  "alibaba-coding-plan",
  "alibaba-coding-plan-cn",
  "scaleway",
  "minimax-cn",
  "kimi-code-global",
  "xiaomi-token-plan-sgp",
  "xiaomi-token-plan-ams",
  "xiaomi-token-plan-cn",
  "alibaba-token-plan",
  "liquid",
  "modular",
  "umans",
  "verda",
  "cline-pass",
];
/** Settings an account has to provide because the descriptor cannot default them. */
const SUPPLIED: Record<string, ChatCompletionsOptions> = {
  coreweave: { service: "coreweave", coreweave: { team: "acme", project: "agents" } },
};

function optionsOf(descriptor: ChatProviderDescriptor): ChatCompletionsOptions {
  const options = descriptor.options ?? SUPPLIED[descriptor.id];
  if (options === undefined) throw new Error(`no options for ${descriptor.id}`);
  return options;
}
const keyOf = (descriptor: ChatProviderDescriptor) =>
  descriptor.auth.key !== "required" ? "" : `synthetic-${descriptor.id}-key-0123`;
const modelOf = (descriptor: ChatProviderDescriptor) => descriptor.defaultModel;
function bodyOf(descriptor: ChatProviderDescriptor): ControlObject {
  return {
    messages: [{ role: "user", content: "Read the note." }],
    ...(descriptor.tools
      ? {
          tools: [
            {
              type: "function",
              function: {
                name: "read",
                parameters: { type: "object", properties: { path: { type: "string" } } },
              },
            },
          ],
        }
      : {}),
  };
}
function requestOf(
  descriptor: ChatProviderDescriptor,
  extra: Partial<ChatCompletionsRequest> = {},
): ChatCompletionsRequest {
  return {
    selection: { accountId: "acct", apiKey: keyOf(descriptor), model: modelOf(descriptor) },
    body: bodyOf(descriptor),
    ...optionsOf(descriptor),
    ...extra,
  };
}

interface Seen {
  url: string;
  init: RequestInit;
}
const byId = (id: string) => chatProvider(id) as ChatProviderDescriptor;

function recorder(respond: (seen: Seen, index: number) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const entry = { url, init: init ?? {} };
    seen.push(entry);
    return respond(entry, seen.length - 1);
  };
  return { seen, fetcher };
}
const headersOf = (seen: Seen) => new Headers(seen.init.headers);

const USAGE = { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 };
function chunk(delta: ControlObject, finish: string | null = null): ControlObject {
  return {
    id: "cmpl-1",
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "reported",
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}
function sseResponse(events: readonly ControlObject[]): Response {
  const text = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(`${text}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}
const toolCallDeltas = (): ControlObject[] => [
  {
    tool_calls: [
      { index: 0, id: "call-1", type: "function", function: { name: "re", arguments: '{"path":' } },
    ],
  },
  { tool_calls: [{ index: 0, function: { name: "ad", arguments: '"note.txt"}' } }] },
];
function streamFor(descriptor: ChatProviderDescriptor, field?: string): Response {
  const reasoning = field === undefined ? [] : [chunk({ [field]: "Thinking." })];
  const calls = descriptor.tools ? toolCallDeltas().map((delta) => chunk(delta)) : [];
  return sseResponse([
    chunk({ role: "assistant" }),
    ...reasoning,
    chunk({ content: "Hello " }),
    chunk({ content: "world" }),
    ...calls,
    chunk({}, descriptor.tools ? "tool_calls" : "stop"),
    {
      id: "cmpl-1",
      object: "chat.completion.chunk",
      created: 1_800_000_000,
      model: "reported",
      choices: [],
      usage: USAGE,
    },
  ]);
}
function jsonCompletion(descriptor: ChatProviderDescriptor): Response {
  const message = {
    role: "assistant",
    content: "Hello world",
    ...(descriptor.tools
      ? {
          tool_calls: [
            {
              id: "call-1",
              type: "function",
              function: { name: "read", arguments: '{"path":"note.txt"}' },
            },
          ],
        }
      : {}),
  };
  return new Response(
    JSON.stringify({
      id: "cmpl-1",
      object: "chat.completion",
      created: 1_800_000_000,
      model: "reported",
      choices: [{ index: 0, message, finish_reason: descriptor.tools ? "tool_calls" : "stop" }],
      usage: USAGE,
    }),
    { headers: { "content-type": "application/json" } },
  );
}
function answerFor(descriptor: ChatProviderDescriptor): Response {
  if (descriptor.transport === "json") return jsonCompletion(descriptor);
  return streamFor(descriptor, reasoningFieldsFor(optionsOf(descriptor).service ?? "openai")[0]);
}
const serviceOf = (descriptor: ChatProviderDescriptor) => optionsOf(descriptor).service ?? "openai";

const timedOut: typeof fetch = () =>
  Promise.reject(new DOMException("The operation timed out", "TimeoutError"));

describe("chat provider registry", () => {
  it("lists every provider once, each labelled offline-tested", () => {
    expect(CHAT_PROVIDERS.map((provider) => provider.id)).toEqual(EXPECTED_IDS);
    expect(new Set(CHAT_PROVIDERS.map((provider) => provider.label)).size).toBe(
      EXPECTED_IDS.length,
    );
    expect(CHAT_PROVIDERS.every((provider) => provider.status === "offline-tested")).toBe(true);
    expect(chatProvider("xai")?.endpoint).toBe("https://api.x.ai/v1/chat/completions");
    expect(chatProvider("xai-oauth")).toMatchObject({
      endpoint: "https://api.x.ai/v1/chat/completions",
      login: "device-code",
      auth: { envKeys: ["XAI_OAUTH_TOKEN"], key: "required" },
    });
    expect(chatProvider("nope")).toBeUndefined();
  });

  it("names a credential variable for every keyed provider and none for keyless ones", () => {
    const keyed = CHAT_PROVIDERS.filter((entry) => entry.auth.key === "required");
    expect(keyed).toHaveLength(63);
    for (const provider of keyed) {
      expect(provider.auth.envKeys.length).toBeGreaterThan(0);
      expect(
        provider.auth.envKeys.every(
          (name) =>
            /^[A-Z][A-Z0-9_]*_(KEY|TOKEN)$/u.test(name) || name === "AWS_BEARER_TOKEN_BEDROCK",
        ),
      ).toBe(true);
    }
    const keyless = CHAT_PROVIDERS.filter((entry) => entry.auth.key === "none");
    expect(keyless.length).toBeGreaterThan(0);
    for (const provider of keyless) expect(provider.auth.envKeys).toEqual([]);
  });
});

describe.each(CHAT_PROVIDERS)("$id chat route", (descriptor) => {
  it("posts the documented request and parses text, tool calls, reasoning and usage", async () => {
    const { seen, fetcher } = recorder(() => answerFor(descriptor));
    const result = await requestChatCompletions(requestOf(descriptor), fetcher);
    expect(seen).toHaveLength(1);
    const [call] = seen;
    expect(call?.url).toBe(descriptor.endpoint);
    expect(call?.init.method).toBe("POST");
    expect(call?.init.redirect).toBe("manual");
    expect(headersOf(call as Seen).get("authorization")).toBe(
      keyOf(descriptor) === "" ? null : `Bearer ${keyOf(descriptor)}`,
    );
    expect(headersOf(call as Seen).get("accept")).toBe(
      descriptor.transport === "json" ? "application/json" : "text/event-stream",
    );
    const body = JSON.parse(call?.init.body as string) as ControlObject;
    expect(body["model"]).toBe(modelOf(descriptor));
    expect(body["stream"]).toBe(descriptor.transport === "sse");
    expect(body["messages"]).toEqual(bodyOf(descriptor)["messages"]);
    expect(JSON.stringify(body)).not.toContain('"strict"');
    expect(result).toMatchObject({
      status: "completed",
      provider: `${serviceOf(descriptor)}-chat-completions`,
      text: "Hello world",
      usage: USAGE,
    });
  });

  it("returns tool calls with reassembled arguments only where the host takes tools", async () => {
    const { fetcher } = recorder(() => answerFor(descriptor));
    const result = await requestChatCompletions(requestOf(descriptor), fetcher);
    expect(result).toMatchObject({
      toolCalls: descriptor.tools
        ? [{ callId: "call-1", name: "read", arguments: '{"path":"note.txt"}' }]
        : [],
    });
  });

  it("maps HTTP failures to classes without retrying", async () => {
    const statuses: [number, string, string][] = [
      [401, "rejected", "unauthorized"],
      [403, "rejected", "unauthorized"],
      [429, "rejected", "rate-limited"],
      [400, "rejected", "http"],
      [503, "unknown", "http"],
    ];
    for (const [status, outcome, kind] of statuses) {
      const { seen, fetcher } = recorder(() => new Response("{}", { status }));
      const result = await requestChatCompletions(requestOf(descriptor), fetcher);
      expect(result).toMatchObject({ status: outcome, error: { kind, status } });
      expect(seen).toHaveLength(1);
    }
  });

  it("never follows a redirect with the credential", async () => {
    const { seen, fetcher } = recorder(
      () =>
        new Response(null, { status: 307, headers: { location: "https://elsewhere.invalid/" } }),
    );
    const result = await requestChatCompletions(requestOf(descriptor), fetcher);
    expect(result).toMatchObject({ status: "rejected", error: { kind: "redirect", status: 307 } });
    expect(seen).toHaveLength(1);
  });

  it("does not send when already cancelled and reports it", async () => {
    const { seen, fetcher } = recorder(() => answerFor(descriptor));
    const result = await requestChatCompletions(
      requestOf(descriptor, { signal: AbortSignal.abort() }),
      fetcher,
    );
    expect(result).toMatchObject({ status: "cancelled", error: { kind: "cancelled-before-send" } });
    expect(seen).toHaveLength(0);
  });

  it("reports a transport abort as cancellation", async () => {
    const controller = new AbortController();
    const { fetcher } = recorder(
      () =>
        new Promise<Response>((_, reject) =>
          controller.signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    );
    const pending = requestChatCompletions(
      requestOf(descriptor, { signal: controller.signal }),
      fetcher,
    );
    controller.abort();
    expect(await pending).toMatchObject({ status: "unknown", error: { kind: "cancelled" } });
  });
});

describe.each(CHAT_PROVIDERS.filter((provider) => provider.auth.key === "required"))(
  "$id credential safety",
  (descriptor) => {
    it("refuses a reply that reflects the credential", async () => {
      const { fetcher } = recorder(() =>
        descriptor.transport === "json"
          ? new Response(
              JSON.stringify({
                id: "c",
                object: "chat.completion",
                created: 1,
                model: "m",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: keyOf(descriptor) },
                    finish_reason: "stop",
                  },
                ],
              }),
              { headers: { "content-type": "application/json" } },
            )
          : sseResponse([chunk({ content: keyOf(descriptor) }, "stop")]),
      );
      const result = await requestChatCompletions(
        { ...requestOf(descriptor), body: { messages: [{ role: "user", content: "hi" }] } },
        fetcher,
      );
      expect(result.status).not.toBe("completed");
      expect(JSON.stringify(result)).not.toContain(keyOf(descriptor));
    });
  },
);

const STREAMED = CHAT_PROVIDERS.filter((provider) => provider.transport === "sse");
const WITH_REASONING = STREAMED.filter(
  (provider) => reasoningFieldsFor(serviceOf(provider)).length > 0,
);
const WITHOUT_REASONING = STREAMED.filter(
  (provider) => reasoningFieldsFor(serviceOf(provider)).length === 0,
);

describe.each(WITH_REASONING)("$id reasoning field", (descriptor) => {
  it("reassembles every field the host may stream reasoning in", async () => {
    const fields = reasoningFieldsFor(serviceOf(descriptor));
    expect(fields).not.toHaveLength(0);
    for (const field of fields) {
      const { fetcher } = recorder(() => streamFor(descriptor, field));
      const result = await requestChatCompletions(requestOf(descriptor), fetcher);
      expect(result).toMatchObject({ status: "completed", reasoningContent: "Thinking." });
    }
  });
});

describe.each(
  WITH_REASONING.filter((provider) => reasoningFieldsFor(serviceOf(provider)).length === 1),
)("$id single reasoning field", (descriptor) => {
  it("refuses the field it does not use", async () => {
    const fields = reasoningFieldsFor(serviceOf(descriptor));
    const stranger = ["reasoning", "reasoning_content"].find((field) => !fields.includes(field));
    const { fetcher } = recorder(() => streamFor(descriptor, stranger));
    const result = await requestChatCompletions(requestOf(descriptor), fetcher);
    expect(result).toMatchObject({ status: "unknown", error: { kind: "protocol" } });
  });
});

// Self-hosted servers and gateways add these for thinking models, whatever the descriptor says.
const SELF_HOSTED = ["ollama", "lm-studio", "vllm", "llama-cpp", "litellm", "custom-endpoint"];

describe.each(WITHOUT_REASONING.filter(({ id }) => SELF_HOSTED.includes(id)))(
  "$id self-hosted",
  (descriptor) => {
    it("reads the reasoning the server streams", async () => {
      for (const field of ["reasoning", "reasoning_content"]) {
        const { fetcher } = recorder(() => streamFor(descriptor, field));
        const result = await requestChatCompletions(requestOf(descriptor), fetcher);
        expect(result).toMatchObject({ status: "completed", reasoningContent: "Thinking." });
      }
    });
  },
);

describe.each(WITHOUT_REASONING.filter(({ id }) => !SELF_HOSTED.includes(id)))(
  "$id without a reasoning field",
  (descriptor) => {
    it("fails closed on a reasoning delta instead of guessing", async () => {
      for (const field of ["reasoning", "reasoning_content"]) {
        const { fetcher } = recorder(() => streamFor(descriptor, field));
        const result = await requestChatCompletions(requestOf(descriptor), fetcher);
        expect(result).toMatchObject({ status: "unknown", error: { kind: "protocol" } });
      }
    });
  },
);

describe("model listings", () => {
  function listingFor(descriptor: ChatProviderDescriptor): unknown {
    const id = modelOf(descriptor);
    if (descriptor.id === "fireworks")
      return {
        models: [{ name: id, displayName: "Listed", contextLength: 8192, supportsTools: true }],
      };
    if (descriptor.id === "together")
      return [
        { id, type: "chat", context_length: 8192, pricing: { input: 1, output: 2 } },
        { id: "image-model", type: "image" },
      ];
    return { object: "list", data: [{ id, context_length: 8192 }] };
  }

  it.each(CHAT_PROVIDERS.filter((provider) => provider.modelsUrl !== null))(
    "$id lists live models with the documented request",
    async (descriptor) => {
      const { seen, fetcher } = recorder(() => Response.json(listingFor(descriptor)));
      const models = await listChatProviderModels(descriptor, keyOf(descriptor), fetcher);
      expect(seen[0]?.url).toBe(descriptor.modelsUrl);
      expect(headersOf(seen[0] as Seen).get("authorization")).toBe(
        keyOf(descriptor) === "" ? null : `Bearer ${keyOf(descriptor)}`,
      );
      expect(models).toHaveLength(1);
      expect(models?.[0]).toMatchObject({
        id: modelOf(descriptor),
        contextWindow: 8192,
        source: "provider-list",
      });
    },
  );

  it.each(CHAT_PROVIDERS)("$id reports no listing when it fails", async (descriptor) => {
    for (const response of [
      () => new Response("x", { status: 503 }),
      () => Response.json({ nope: 1 }),
    ]) {
      const { fetcher } = recorder(response);
      const models = await listChatProviderModels(descriptor, keyOf(descriptor), fetcher);
      expect(models).toBeUndefined();
    }
  });

  it("does not hide a rejected credential behind the default model", async () => {
    const descriptor = byId("groq");
    const { fetcher } = recorder(() => new Response("{}", { status: 401 }));
    await expect(listChatProviderModels(descriptor, "k", fetcher)).rejects.toBeInstanceOf(
      ProviderProbeError,
    );
  });

  it("says a listing timed out instead of hiding it behind the default model", async () => {
    await expect(listChatProviderModels(byId("groq"), "k", timedOut)).rejects.toThrow(
      "Request timed out",
    );
  });

  it("reads capabilities only where the host states them", () => {
    const models = parseOpenAiCompatibleModels({
      data: [
        {
          id: "stated",
          name: "Stated",
          context_length: 65536,
          architecture: { input_modalities: ["text", "image"] },
          supported_parameters: ["tools", "reasoning"],
          top_provider: { max_completion_tokens: 8192 },
          pricing: { prompt: "0.000002", completion: "0.000004" },
        },
        { id: "silent" },
        { id: "embedder", type: "embedding" },
        { id: "bad id" },
      ],
    });
    expect(models).toEqual([
      expect.objectContaining({
        id: "stated",
        contextWindow: 65536,
        maxOutputTokens: 8192,
        tools: true,
        vision: true,
        reasoning: { efforts: [], thinking: [] },
        pricing: { input: 2, output: 4 },
      }),
      expect.objectContaining({
        id: "silent",
        contextWindow: null,
        tools: null,
        vision: null,
        reasoning: null,
        pricing: null,
      }),
    ]);
    expect(parseOpenAiCompatibleModels({ data: "no" })).toBeUndefined();
  });

  it("reads Hugging Face per-upstream context, tools and prices", () => {
    const [model] =
      parseOpenAiCompatibleModels({
        data: [
          {
            id: "org/model",
            providers: [
              {
                provider: "a",
                context_length: 32768,
                supports_tools: true,
                pricing: { input: 0.5, output: 1.5 },
              },
            ],
          },
        ],
      }) ?? [];
    expect(model).toMatchObject({
      contextWindow: 32768,
      tools: true,
      pricing: { input: 0.5, output: 1.5 },
    });
  });

  it("reads Wafer's context from its envelope and vLLM's max_model_len", () => {
    const models = parseOpenAiCompatibleModels({
      data: [
        { id: "GLM-5.1", wafer: { context_length: 200000 } },
        { id: "served", max_model_len: 16384 },
      ],
    });
    expect(models?.map((model) => model.contextWindow)).toEqual([200000, 16384]);
  });

  it("carries CoreWeave's project header on the listing request", () => {
    const descriptor = byId("coreweave");
    expect(
      modelsRequest(descriptor, "k", { "OpenAI-Project": "acme/agents" })?.headers,
    ).toMatchObject({
      authorization: "Bearer k",
      "OpenAI-Project": "acme/agents",
    });
  });
});

describe("host-specific request quirks", () => {
  it("coreweave needs a team and project and sends them as the project header", async () => {
    const coreweave = byId("coreweave");
    expect(coreweave.options).toBeNull();
    expect(coreweave.requires).toEqual(["team", "project"]);
    const { seen, fetcher } = recorder(() => answerFor(coreweave));
    await requestChatCompletions(requestOf(coreweave), fetcher);
    expect(headersOf(seen[0] as Seen).get("openai-project")).toBe("acme/agents");
    await expect(
      requestChatCompletions({ ...requestOf(coreweave), coreweave: undefined } as never, fetcher),
    ).rejects.toThrow(/team and project/u);
  });

  it("novita is text-only and always sends an output cap", async () => {
    const novita = byId("novita");
    const { seen, fetcher } = recorder(() => answerFor(novita));
    await requestChatCompletions(requestOf(novita), fetcher);
    expect(JSON.parse(seen[0]?.init.body as string).max_tokens).toBe(8192);
    await expect(
      requestChatCompletions(requestOf(novita, { body: { ...bodyOf(byId("xai")) } }), fetcher),
    ).rejects.toThrow(/text-only/u);
  });

  it("venice switches its web features off and refuses suffixed models", async () => {
    const venice = byId("venice");
    const { seen, fetcher } = recorder(() => answerFor(venice));
    await requestChatCompletions(requestOf(venice), fetcher);
    expect(JSON.parse(seen[0]?.init.body as string).venice_parameters).toMatchObject({
      enable_web_search: "off",
      enable_web_scraping: false,
      include_venice_system_prompt: false,
    });
    await expect(
      requestChatCompletions(
        requestOf(venice, {
          selection: { accountId: "a", apiKey: keyOf(venice), model: "llama:web" },
        }),
        fetcher,
      ),
    ).rejects.toThrow(/explicit model/u);
  });

  it("deepseek states thinking and effort in the request", async () => {
    const deepseek = byId("deepseek");
    const { seen, fetcher } = recorder(() => answerFor(deepseek));
    await requestChatCompletions(requestOf(deepseek), fetcher);
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });
  });

  it("moonshot sends a bounded completion cap and a cache TTL", async () => {
    const moonshot = byId("moonshot");
    const { seen, fetcher } = recorder(() => answerFor(moonshot));
    await requestChatCompletions(requestOf(moonshot), fetcher);
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({
      max_completion_tokens: 32768,
      thinking: { type: "enabled", keep: "all" },
      prompt_cache_options: { mode: "implicit", ttl: "5m" },
    });
  });

  it("the simple hosts request the final usage chunk and strip strict tool mode", async () => {
    for (const id of ["xai", "siliconflow", "baseten", "huggingface", "wafer-serverless"]) {
      const host = byId(id);
      const tools = [
        {
          type: "function",
          function: { name: "read", strict: true, parameters: { type: "object" } },
        },
      ];
      const { seen, fetcher } = recorder(() => answerFor(host));
      await requestChatCompletions(
        requestOf(host, { body: { messages: [{ role: "user", content: "hi" }], tools } }),
        fetcher,
      );
      const body = JSON.parse(seen[0]?.init.body as string) as ControlObject;
      expect(body["stream_options"]).toEqual({ include_usage: true });
      expect(JSON.stringify(body["tools"])).not.toContain("strict");
    }
  });

  it("vllm sends a bearer key only when one is set, and still omits browser credentials", async () => {
    const vllm = byId("vllm");
    const { seen, fetcher } = recorder(() => answerFor(vllm));
    await requestChatCompletions(
      requestOf(vllm, { selection: { accountId: "a", apiKey: "vllm-secret-key", model: "m" } }),
      fetcher,
    );
    expect(headersOf(seen[0] as Seen).get("authorization")).toBe("Bearer vllm-secret-key");
    expect(seen[0]?.init.credentials).toBe("omit");
    await requestChatCompletions(requestOf(vllm), fetcher);
    expect(headersOf(seen[1] as Seen).has("authorization")).toBe(false);
  });

  it.each(["ollama", "lm-studio", "vllm"])("%s asks for the final usage chunk", async (id) => {
    const local = byId(id);
    const { seen, fetcher } = recorder(() => answerFor(local));
    await requestChatCompletions(requestOf(local), fetcher);
    expect(JSON.parse(seen[0]?.init.body as string)["stream_options"]).toEqual({
      include_usage: true,
    });
  });

  it.each(["ollama", "lm-studio"])("%s is loopback-only and sends no credential", async (id) => {
    const local = byId(id);
    const { seen, fetcher } = recorder(() => answerFor(local));
    const result = await requestChatCompletions(requestOf(local), fetcher);
    expect(result.status).toBe("completed");
    expect(headersOf(seen[0] as Seen).has("authorization")).toBe(false);
    expect(seen[0]?.init.credentials).toBe("omit");
    expect(new URL(seen[0]?.url ?? "").hostname).toBe("127.0.0.1");
    await expect(
      requestChatCompletions(
        requestOf(local, { selection: { accountId: "a", apiKey: "secret-key", model: "m" } }),
        fetcher,
      ),
    ).rejects.toThrow(/must not use an API key/u);
    await expect(
      requestChatCompletions(
        requestOf(local, {
          local: {
            endpoint: "http://example.com:11434/v1/chat/completions",
            capabilities: "functions",
          },
        }),
        fetcher,
      ),
    ).rejects.toThrow(/loopback/u);
  });
});

describe("regional and plan providers", () => {
  it("each Xiaomi Token Plan region posts only to its own cluster and lists there", async () => {
    for (const region of ["sgp", "ams", "cn"]) {
      const host = byId(`xiaomi-token-plan-${region}`);
      const { seen, fetcher } = recorder(() => answerFor(host));
      await requestChatCompletions(requestOf(host), fetcher);
      expect(seen[0]?.url).toBe(`https://token-plan-${region}.xiaomimimo.com/v1/chat/completions`);
      expect(host.modelsUrl).toBe(`https://token-plan-${region}.xiaomimimo.com/v1/models`);
      expect(host.auth.envKeys).toEqual([`XIAOMI_TOKEN_PLAN_${region.toUpperCase()}_API_KEY`]);
    }
  });

  it("the overseas Kimi Code host keeps its own key and sends the install identity", async () => {
    const global = byId("kimi-code-global");
    const china = byId("kimi-code");
    expect(global.auth.envKeys).not.toEqual(china.auth.envKeys);
    expect(global.login).toBeUndefined();
    const { seen, fetcher } = recorder(() => answerFor(global));
    await requestChatCompletions(requestOf(global), fetcher);
    expect(seen[0]?.url).toBe("https://api.kimi.ai/coding/v1/chat/completions");
    expect(global.headers?.("acct")["x-msh-device-id"]).toBe(
      china.headers?.("acct")["x-msh-device-id"],
    );
  });

  it("ClinePass asks for the OpenAI answer shape and keeps the host's prefixed model ids", () => {
    const cline = byId("cline-pass");
    expect(cline.headers?.("acct")).toEqual({ "x-response-format": "openai" });
    expect(cline.defaultModel.startsWith("cline-pass/")).toBe(true);
    expect(cline.modelsUrl).toBeNull();
  });
});
