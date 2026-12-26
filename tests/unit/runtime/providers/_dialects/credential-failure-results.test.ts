import { expect, it } from "vitest";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import { reportedUsage } from "../../../../../packages/runtime/src/usage/reported.ts";
import {
  requestChatCompletions,
  type ChatCompletionsOptions,
} from "../../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";

const selection = {
  accountId: "account",
  apiKey: "synthetic-selected-key",
  model: "qwen/qwen3.8-27b",
};
const body: ControlObject = { messages: [{ role: "user", content: "Read the note." }] };
const usage = { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 };
const prefix = "synthetic-";
const suffix = "selected-key";
function chunk(delta: ControlObject, finish = ""): ControlObject {
  return {
    id: "response",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason: finish === "" ? null : finish }],
    usage,
  };
}
function stream(events: readonly ControlObject[], done = true): Response {
  const bytes = new TextEncoder().encode(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") +
      (done ? "data: [DONE]\n\n" : ""),
  );
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset === bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + 7));
        offset = Math.min(offset + 7, bytes.length);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}
async function request(
  events: readonly ControlObject[],
  options: ChatCompletionsOptions = {},
  done = true,
) {
  let sends = 0;
  const result = await requestChatCompletions({ selection, body, ...options }, async () => {
    sends++;
    return stream(events, done);
  });
  expect(sends).toBe(1);
  return result;
}
function privateFailure(result: Awaited<ReturnType<typeof requestChatCompletions>>) {
  expect(result.status).not.toBe("completed");
  expect(result.events).toEqual([]);
  expect(result.toolCalls).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(selection.apiKey);
  expect(JSON.stringify(result)).not.toContain(JSON.stringify(selection.apiKey).slice(1, -1));
}

it.each([false, true])(
  "Chat failures redact full and fragmented text with fragmented=%s",
  async (fragmented) => {
    const result = await request(
      fragmented
        ? [chunk({ content: prefix }), chunk({ content: suffix })]
        : [chunk({ content: selection.apiKey })],
    );
    privateFailure(result);
    expect(result).toMatchObject({
      status: "unknown",
      text: "",
      error: { kind: "protocol", reason: "credential-reflected-in-response" },
    });
  },
);

it.each([
  { service: "deepseek", thinking: { enabled: true }, field: "reasoning_content" },
  { service: "cerebras", field: "reasoning" },
  { service: "groq", groq: { reasoningFormat: "parsed" }, field: "reasoning" },
] as const)(
  "Chat failures redact $service reasoning without discarding safe text",
  async ({ field, ...options }) => {
    for (const parts of [[selection.apiKey], [prefix, suffix]]) {
      const result = await request(
        parts.map((part, index) =>
          chunk({ [field]: part, ...(index === 0 ? { content: "Safe answer." } : {}) }),
        ),
        options,
      );
      privateFailure(result);
      expect(result).toMatchObject({
        status: "unknown",
        text: "Safe answer.",
        error: { reason: "credential-reflected-in-response" },
      });
      expect(result).not.toHaveProperty("reasoningContent");
    }
  },
);

it.each(["id", "name", "arguments"] as const)(
  "Chat failures detect reflected tool $0 before finalization",
  async (field) => {
    for (const fragmented of [false, true]) {
      const initial = {
        index: 0,
        id: field === "id" ? selection.apiKey : "call",
        type: "function",
        function: {
          name: field === "name" ? (fragmented ? prefix : selection.apiKey) : "read",
          arguments:
            field === "arguments" ? '{"path":"' + (fragmented ? prefix : selection.apiKey) : "{",
        },
      };
      const continuation = {
        index: 0,
        function:
          field === "name"
            ? { name: fragmented ? suffix : "" }
            : field === "arguments"
              ? { arguments: fragmented ? suffix : "" }
              : {},
      };
      const result = await request([
        chunk({ content: "Safe answer.", tool_calls: [initial] }),
        chunk({ tool_calls: [continuation] }, "length"),
      ]);
      privateFailure(result);
      expect(result).toMatchObject({
        status: "unknown",
        text: "Safe answer.",
        usage,
        error: { reason: "credential-reflected-in-response" },
      });
    }
  },
);

it.each([
  {
    ending: "length",
    finish: "length",
    done: true,
    error: { kind: "provider-incomplete", reason: "length" },
    status: "incomplete",
  },
  {
    ending: "EOF",
    finish: "",
    done: false,
    error: { kind: "transport", phase: "stream" },
    status: "unknown",
  },
  {
    ending: "provider error",
    finish: "",
    done: true,
    error: { kind: "provider", code: "context_length_exceeded", message: "Too long" },
    status: "failed",
  },
])(
  "Chat failures minimize tools on $ending and preserve safe partial output",
  async ({ ending, finish, done, error, status }) => {
    for (const reflected of [false, true]) {
      const events = [
        chunk({
          content: "Safe answer.",
          reasoning: "Safe reasoning.",
          tool_calls: [
            {
              index: 0,
              id: "call",
              type: "function",
              function: { name: "read", arguments: '{"path":"' + prefix },
            },
          ],
        }),
        chunk(
          { tool_calls: [{ index: 0, function: { arguments: reflected ? suffix : "note.txt" } }] },
          finish,
        ),
      ];
      if (ending === "provider error")
        events.push({ error: { code: "context_length_exceeded", message: "Too long" } });
      const result = await request(
        events,
        { service: "groq", groq: { reasoningFormat: "parsed" } },
        done,
      );
      privateFailure(result);
      expect(result).toMatchObject({
        text: "Safe answer.",
        reasoningContent: "Safe reasoning.",
        usage,
        accountId: selection.accountId,
        model: selection.model,
        status: reflected ? "unknown" : status,
        error: reflected ? { kind: "protocol", reason: "credential-reflected-in-response" } : error,
      });
    }
  },
);

const brokenCall = (rest: string): Promise<Awaited<ReturnType<typeof request>>> =>
  request([
    chunk({
      content: "Safe answer.",
      tool_calls: [
        {
          index: 0,
          id: "call",
          type: "function",
          function: { name: "read", arguments: '{"path":"' + prefix },
        },
      ],
    }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: rest } }] }, "tool_calls"),
  ]);

it("Chat hands back a call with broken JSON without its text", async () => {
  const result = await brokenCall("note.txt");
  expect(result).toMatchObject({ status: "completed", text: "Safe answer.", events: [] });
  expect(result.toolCalls).toEqual([
    { itemId: "call", callId: "call", name: "read", arguments: "{}", unreadable: true },
  ]);
  expect(JSON.stringify(result)).not.toContain(prefix);
});

it("Chat refuses a call with broken JSON that holds the key", async () => {
  const result = await brokenCall(suffix);
  privateFailure(result);
  expect(result).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
});

it("Chat failures omit rejected unappended tool suffixes and their raw events", async () => {
  const result = await request([
    chunk({
      content: "Safe answer.",
      tool_calls: [
        {
          index: 0,
          id: "call",
          type: "function",
          function: { name: "read", arguments: '{"path":"' + prefix },
        },
      ],
    }),
    chunk(
      { tool_calls: [{ index: 0, function: { arguments: suffix + '"}', unexpected: true } }] },
      "tool_calls",
    ),
  ]);
  privateFailure(result);
  expect(result).toMatchObject({
    status: "unknown",
    text: "Safe answer.",
    usage,
    error: { reason: "unsupported-function-delta-field" },
  });
  expect(JSON.stringify(result)).not.toContain(suffix);
});

it("Chat failures redact provider errors and omit unvalidated usage metadata", async () => {
  const reflected = await request([{ error: { code: "refused", message: selection.apiKey } }]);
  privateFailure(reflected);
  expect(reflected).toMatchObject({
    status: "unknown",
    error: { reason: "credential-reflected-in-response" },
  });
  const result = await request([
    {
      ...chunk({ content: "Safe answer." }, "length"),
      usage: { ...usage, metadata: [prefix, suffix] },
    },
  ]);
  privateFailure(result);
  expect(result).toMatchObject({ status: "incomplete", text: "Safe answer.", usage });
  expect(result.usage).not.toHaveProperty("metadata");
  const malformed = await request([
    {
      ...chunk({ content: "Safe answer." }, "length"),
      usage: { prompt_tokens: prefix, completion_tokens: suffix, total_tokens: 6 },
    },
  ]);
  privateFailure(malformed);
  expect(malformed.usage).toBeNull();
});

it.each([false, true])(
  "Chat failures minimize partial tools on transport failure with abort=%s",
  async (abort) => {
    for (const reflected of [false, true]) {
      const controller = new AbortController();
      let sends = 0;
      let emitted = false;
      let cleaned = false;
      const result = await requestChatCompletions(
        { selection, body, signal: controller.signal },
        async () => {
          sends++;
          return new Response(
            new ReadableStream<Uint8Array>({
              pull(reader) {
                if (emitted) {
                  if (abort) controller.abort();
                  reader.error(new DOMException("Synthetic stream failure", "AbortError"));
                  cleaned = true;
                  return;
                }
                emitted = true;
                reader.enqueue(
                  new TextEncoder().encode(
                    [
                      chunk({
                        content: "Safe answer.",
                        tool_calls: [
                          {
                            index: 0,
                            id: "call",
                            type: "function",
                            function: { name: "read", arguments: prefix },
                          },
                        ],
                      }),
                      chunk({
                        tool_calls: [
                          { index: 0, function: { arguments: reflected ? suffix : "note.txt" } },
                        ],
                      }),
                    ]
                      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
                      .join(""),
                  ),
                );
              },
              cancel() {
                cleaned = true;
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        },
      );
      privateFailure(result);
      expect(result).toMatchObject({
        status: "unknown",
        text: "Safe answer.",
        usage,
        error: reflected
          ? { kind: "protocol", reason: "credential-reflected-in-response" }
          : { kind: abort ? "cancelled" : "transport", phase: "stream" },
      });
      expect(sends).toBe(1);
      expect(cleaned).toBe(true);
    }
  },
);

it("Chat failures redact JSON-escaped selected credentials", async () => {
  const selected = { ...selection, apiKey: 'synthetic-"selected\\key' };
  const escaped = JSON.stringify(selected.apiKey).slice(1, -1);
  let sends = 0;
  const result = await requestChatCompletions({ selection: selected, body }, async () => {
    sends++;
    return stream([chunk({ content: escaped }, "length")]);
  });
  expect(result).toMatchObject({
    status: "unknown",
    text: "",
    events: [],
    toolCalls: [],
    error: { reason: "credential-reflected-in-response" },
  });
  expect(JSON.stringify(result)).not.toContain(selected.apiKey);
  expect(JSON.stringify(result)).not.toContain(JSON.stringify(escaped).slice(1, -1));
  expect(sends).toBe(1);
});

it.each(["code", "message"] as const)(
  "Chat failures redact already escaped provider error $0 and preserve safe errors",
  async (field) => {
    const selected = { ...selection, apiKey: 'synthetic-"selected\\key' };
    const escaped = JSON.stringify(selected.apiKey).slice(1, -1);
    for (const reflected of [false, true]) {
      const error = {
        code: "context_length_exceeded",
        message: "Too long",
        [field]: reflected ? escaped : "safe-provider-error",
      };
      let sends = 0;
      const result = await requestChatCompletions({ selection: selected, body }, async () => {
        sends++;
        return stream([{ error }]);
      });
      expect(result).toMatchObject({
        status: reflected ? "unknown" : "failed",
        events: [],
        toolCalls: [],
        error: reflected
          ? { kind: "protocol", reason: "credential-reflected-in-response" }
          : { kind: "provider", ...error },
      });
      expect(JSON.stringify(result)).not.toContain(JSON.stringify(escaped).slice(1, -1));
      expect(sends).toBe(1);
    }
  },
);

it("Chat incomplete usage preserves reported cache and reasoning counts without arbitrary detail graphs", async () => {
  const result = await request([
    {
      ...chunk({ content: "Safe answer." }, "length"),
      usage: {
        prompt_tokens: 13,
        completion_tokens: 9,
        total_tokens: 22,
        prompt_tokens_details: {
          cached_tokens: 2,
          cache_write_tokens: 3,
          metadata: [prefix, suffix],
        },
        completion_tokens_details: { reasoning_tokens: 4, metadata: { prefix, suffix } },
      },
    },
  ]);
  privateFailure(result);
  expect(result.status).toBe("incomplete");
  expect(result.usage).toEqual({
    prompt_tokens: 13,
    completion_tokens: 9,
    total_tokens: 22,
    prompt_tokens_details: { cached_tokens: 2, cache_write_tokens: 3 },
    completion_tokens_details: { reasoning_tokens: 4 },
  });
  expect(reportedUsage("chat-completions", 1, result)).toEqual({
    request: 1,
    provider: "chat-completions",
    promptTokens: 13,
    completionTokens: 9,
    totalTokens: 22,
    cachedPromptTokens: 2,
    reasoningTokens: 4,
    cacheWritePromptTokens: 3,
  });
});

it("Chat incomplete usage omits invalid nested counts without inventing reported zeroes", async () => {
  const result = await request([
    {
      ...chunk({ content: "Safe answer." }, "length"),
      usage: {
        prompt_tokens: 13,
        completion_tokens: 9,
        total_tokens: 22,
        prompt_tokens_details: { cached_tokens: prefix, cache_write_tokens: -1 },
        completion_tokens_details: { reasoning_tokens: 10, metadata: suffix },
      },
    },
  ]);
  privateFailure(result);
  expect(result.status).toBe("incomplete");
  expect(result.usage).toEqual({ prompt_tokens: 13, completion_tokens: 9, total_tokens: 22 });
  expect(reportedUsage("chat-completions", 1, result)).toEqual({
    request: 1,
    provider: "chat-completions",
    promptTokens: 13,
    completionTokens: 9,
    totalTokens: 22,
    cachedPromptTokens: null,
    reasoningTokens: null,
  });
});

it("Chat anonymous local failures preserve safe output without treating the empty key as reflection", async () => {
  let sends = 0;
  const result = await requestChatCompletions(
    {
      selection: { ...selection, apiKey: "" },
      body,
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:1234/v1/chat/completions",
        capabilities: "functions",
        responseMode: "sse",
      },
    },
    async () => {
      sends++;
      return stream([chunk({ content: "Safe answer." }, "length")]);
    },
  );
  expect(result).toMatchObject({
    status: "incomplete",
    text: "Safe answer.",
    usage,
    events: [],
    toolCalls: [],
    error: { kind: "provider-incomplete", reason: "length" },
  });
  expect(sends).toBe(1);
});

it("Chat permitted completed and safe partial reasoning retain their original outcomes", async () => {
  const options = { service: "deepseek", thinking: { enabled: true } } as const;
  const completed = await request(
    [chunk({ content: "Safe answer.", reasoning_content: "Safe reasoning." }, "stop")],
    options,
  );
  expect(completed).toMatchObject({
    status: "completed",
    text: "Safe answer.",
    reasoningContent: "Safe reasoning.",
    usage,
  });
  expect(completed.events.length).toBeGreaterThan(0);
  const partial = await request(
    [chunk({ content: "Safe answer.", reasoning_content: "Safe reasoning." })],
    options,
    false,
  );
  privateFailure(partial);
  expect(partial).toMatchObject({
    status: "unknown",
    text: "Safe answer.",
    reasoningContent: "Safe reasoning.",
    usage,
    error: { kind: "transport", phase: "stream" },
  });
});
