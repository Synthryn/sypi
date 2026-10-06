import { expect, it } from "vitest";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { requestChatCompletions } from "./chat-completions.ts";

const selection = {
  accountId: "chat-account-17",
  apiKey: "private-chat-key",
  model: "chosen-chat-model",
} as const;

const requestBody = {
  messages: [{ role: "user", content: "Read the note." }],
  tools: [
    {
      type: "function",
      function: {
        name: "read",
        description: "Read one admitted workspace file.",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    },
  ],
} satisfies ControlObject;

function event(value: ControlObject): string {
  return `data: ${JSON.stringify(value)}\r\n\r\n`;
}

function chunk(choice: ControlObject, id = "chatcmpl-17"): ControlObject {
  return {
    id,
    object: "chat.completion.chunk",
    created: 1_800_000_000,
    model: "provider-reported-alias",
    choices: [choice],
  };
}

function streamResponse(value: string, chunkBytes = 3): Response {
  const bytes = new TextEncoder().encode(value);
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset === bytes.byteLength) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + chunkBytes));
        offset += chunkBytes;
      },
    }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } },
  );
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("expected an object");
  }
  return value as Record<string, unknown>;
}

function requestCapture(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): { readonly url: string; readonly headers: Headers; readonly body: Record<string, unknown> } {
  if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    headers: new Headers(init.headers),
    body: object(JSON.parse(init.body)),
  };
}

it("fragmented chat completions preserve selected identity and finalized tools", async () => {
  const frames = [
    event(
      chunk({
        index: 0,
        delta: { role: "assistant", content: "I will read " },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "call-read-17",
              type: "function",
              function: { name: "re", arguments: '{"path":"allowed/notes.' },
            },
          ],
        },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              function: { name: "ad", arguments: 'txt"}' },
            },
          ],
        },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: {},
        finish_reason: "tool_calls",
      }),
    ),
    event({
      id: "chatcmpl-17",
      object: "chat.completion.chunk",
      created: 1_800_000_000,
      model: "provider-reported-alias",
      choices: [],
      usage: {
        prompt_tokens: 13,
        completion_tokens: 5,
        total_tokens: 18,
        prompt_tokens_details: { cached_tokens: 2 },
      },
    }),
    "data: [DONE]\r\n\r\n",
  ];
  const requests: ReturnType<typeof requestCapture>[] = [];
  const response = await requestChatCompletions(
    { selection, body: requestBody },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return streamResponse(frames.join(""));
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "openai-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: "I will read ",
    toolCalls: [
      {
        itemId: "call-read-17",
        callId: "call-read-17",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
    ],
    usage: {
      prompt_tokens: 13,
      completion_tokens: 5,
      total_tokens: 18,
      prompt_tokens_details: { cached_tokens: 2 },
    },
  });
  expect(response.events.map(({ raw }) => raw)).toEqual(frames);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.body).toMatchObject({
    model: selection.model,
    stream: true,
    stream_options: { include_usage: true },
    messages: requestBody.messages,
    tools: requestBody.tools,
  });

  const missingUsage = await requestChatCompletions({ selection, body: requestBody }, async () =>
    streamResponse(
      [
        event(
          chunk({ index: 0, delta: { content: "Plain text control." }, finish_reason: "stop" }),
        ),
        "data: [DONE]\n\n",
      ].join(""),
    ),
  );
  expect(missingUsage).toMatchObject({
    status: "completed",
    text: "Plain text control.",
    usage: null,
  });

  const partialTool = await requestChatCompletions({ selection, body: requestBody }, async () =>
    streamResponse(
      [
        event(
          chunk({
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "partial-call",
                  type: "function",
                  function: { name: "read", arguments: '{"path":' },
                },
              ],
            },
            finish_reason: null,
          }),
        ),
        "data: [DONE]\n\n",
      ].join(""),
    ),
  );
  expect(partialTool).toMatchObject({ status: "unknown", toolCalls: [], usage: null });
});

it("deepseek service preserves fragmented thinking and selected origin", async () => {
  const deepseekBody = {
    ...requestBody,
    tools: [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read one admitted workspace file.",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
            additionalProperties: false,
          },
          strict: true,
        },
      },
    ],
  } satisfies ControlObject;
  const chunks = [
    event(
      chunk({
        index: 0,
        delta: { role: "assistant", reasoning_content: "Plan ", content: "Checking " },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: {
          reasoning_content: "the file.",
          content: "the note.",
          tool_calls: [
            {
              index: 0,
              id: "ds-read-1",
              type: "function",
              function: { name: "read", arguments: '{"path":"' },
            },
          ],
        },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: { tool_calls: [{ index: 0, function: { arguments: 'allowed/notes.txt"}' } }] },
        finish_reason: null,
      }),
    ),
    event(chunk({ index: 0, delta: {}, finish_reason: "tool_calls" })),
    event({
      id: "chatcmpl-17",
      object: "chat.completion.chunk",
      created: 1_800_000_000,
      model: "provider-reported-alias",
      choices: [],
      usage: {
        prompt_tokens: 13,
        completion_tokens: 9,
        total_tokens: 22,
        completion_tokens_details: { reasoning_tokens: 4 },
      },
    }),
    "data: [DONE]\r\n\r\n",
  ];
  const requests: ReturnType<typeof requestCapture>[] = [];
  const progress: string[] = [];
  const response = await requestChatCompletions(
    {
      selection,
      body: deepseekBody,
      service: "deepseek",
      thinking: { enabled: true, effort: "max" },
      onProgress: (value) => progress.push(value),
    },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return streamResponse(chunks.join(""));
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "deepseek-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: "Checking the note.",
    reasoningContent: "Plan the file.",
    toolCalls: [
      {
        itemId: "ds-read-1",
        callId: "ds-read-1",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
    ],
    usage: {
      prompt_tokens: 13,
      completion_tokens: 9,
      total_tokens: 22,
      completion_tokens_details: { reasoning_tokens: 4 },
    },
  });
  expect(progress).toEqual(["Checking ", "Checking the note."]);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.deepseek.com/chat/completions");
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.body).toMatchObject({
    model: selection.model,
    stream: true,
    stream_options: { include_usage: true },
    thinking: { type: "enabled" },
    reasoning_effort: "max",
    messages: requestBody.messages,
  });
  expect(requests[0]?.body["tools"]).toEqual([
    {
      type: "function",
      function: {
        name: "read",
        description: "Read one admitted workspace file.",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
          additionalProperties: false,
        },
      },
    },
  ]);

  const openaiRequests: ReturnType<typeof requestCapture>[] = [];
  const openai = await requestChatCompletions(
    { selection, body: deepseekBody },
    async (input, init) => {
      openaiRequests.push(requestCapture(input, init));
      return streamResponse(
        [
          event(chunk({ index: 0, delta: { content: "OpenAI control." }, finish_reason: "stop" })),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );
  expect(openai).toMatchObject({ status: "completed", provider: "openai-chat-completions" });
  expect(openaiRequests[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
  expect(openaiRequests[0]?.body).not.toHaveProperty("thinking");
  expect(openaiRequests[0]?.body).not.toHaveProperty("reasoning_effort");
  expect(openaiRequests[0]?.body["tools"]).toMatchObject([{ function: { strict: true } }]);

  const defaultRequests: ReturnType<typeof requestCapture>[] = [];
  const defaultThinking = await requestChatCompletions(
    { selection, body: requestBody, service: "deepseek" },
    async (input, init) => {
      defaultRequests.push(requestCapture(input, init));
      return streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: { reasoning_content: "Default reasoning.", content: "Default answer." },
              finish_reason: "stop",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );
  expect(defaultThinking).toMatchObject({
    status: "completed",
    reasoningContent: "Default reasoning.",
  });
  expect(defaultRequests[0]?.body).toMatchObject({
    thinking: { type: "enabled" },
    reasoning_effort: "high",
  });
});

it("cerebras service preserves parsed reasoning and selected origin", async () => {
  const cerebrasBody = {
    ...requestBody,
    tools: [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read one admitted workspace file.",
          parameters: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
            additionalProperties: false,
          },
          strict: true,
        },
      },
    ],
  } satisfies ControlObject;
  const chunks = [
    event(
      chunk({
        index: 0,
        delta: {
          role: null,
          reasoning: "Plan ",
          content: "Checking ",
          tool_calls: [
            {
              index: 0,
              id: null,
              type: "function",
              function: { name: null, arguments: null },
            },
          ],
        },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: {
          reasoning: "the file.",
          content: "the note.",
          tool_calls: [
            {
              index: 0,
              id: "cb-read-1",
              function: { name: "read", arguments: '{"path":"' },
            },
          ],
        },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: null,
              function: { name: null, arguments: 'allowed/notes.txt"}' },
            },
          ],
        },
        finish_reason: null,
      }),
    ),
    event(chunk({ index: 0, delta: null, finish_reason: "tool_calls" })),
    event({
      id: "chatcmpl-17",
      object: "chat.completion.chunk",
      created: 1_800_000_000,
      model: "qwen-3.8-27b",
      choices: null,
      usage: {
        prompt_tokens: 13,
        completion_tokens: 9,
        total_tokens: 22,
        completion_tokens_details: { reasoning_tokens: 4 },
      },
    }),
    "data: [DONE]\r\n\r\n",
  ];
  const requests: ReturnType<typeof requestCapture>[] = [];
  const progress: string[] = [];
  const cerebrasSelection = { ...selection, model: "qwen-3.8-27b" };
  const response = await requestChatCompletions(
    {
      selection: cerebrasSelection,
      body: cerebrasBody,
      service: "cerebras",
      cerebras: { reasoningEffort: "low", clearThinking: true },
      onProgress: (value) => progress.push(value),
    },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return streamResponse(chunks.join(""));
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "cerebras-chat-completions",
    accountId: selection.accountId,
    model: "qwen-3.8-27b",
    text: "Checking the note.",
    reasoningContent: "Plan the file.",
    toolCalls: [
      {
        itemId: "cb-read-1",
        callId: "cb-read-1",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
    ],
    usage: {
      prompt_tokens: 13,
      completion_tokens: 9,
      total_tokens: 22,
      completion_tokens_details: { reasoning_tokens: 4 },
    },
  });
  expect(progress).toEqual(["Checking ", "Checking the note."]);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.cerebras.ai/v1/chat/completions");
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.body).toMatchObject({
    model: "qwen-3.8-27b",
    stream: true,
    reasoning_format: "parsed",
    reasoning_effort: "low",
    clear_thinking: true,
    messages: requestBody.messages,
    tools: cerebrasBody.tools,
  });
  expect(requests[0]?.body).not.toHaveProperty("stream_options");

  let unsupportedSends = 0;
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "gpt-oss-120b" },
        body: requestBody,
        service: "cerebras",
        cerebras: { reasoningEffort: "none" },
      },
      async () => {
        unsupportedSends++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Cerebras gpt-oss-120b does not support disabling reasoning");
  expect(unsupportedSends).toBe(0);

  const missingUsage = await requestChatCompletions(
    {
      selection: cerebrasSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "cerebras",
      cerebras: { reasoningEffort: "low" },
    },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: { reasoning: "Ready is the answer.", content: "Ready." },
              finish_reason: "stop",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(missingUsage).toMatchObject({ status: "completed", text: "Ready.", usage: null });

  const malformedToolFragment = await requestChatCompletions(
    {
      selection: cerebrasSelection,
      body: cerebrasBody,
      service: "cerebras",
      cerebras: { reasoningEffort: "low" },
    },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: {
                reasoning: "The tool is read-only.",
                tool_calls: [
                  {
                    index: 0,
                    id: 17,
                    type: "function",
                    function: { name: null, arguments: null },
                  },
                ],
              },
              finish_reason: "tool_calls",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(malformedToolFragment).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "malformed-tool-call-id" },
  });

  const incompleteNullTool = await requestChatCompletions(
    {
      selection: cerebrasSelection,
      body: cerebrasBody,
      service: "cerebras",
      cerebras: { reasoningEffort: "low" },
    },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: {
                reasoning: "The tool is read-only.",
                tool_calls: [
                  {
                    index: 0,
                    id: null,
                    type: "function",
                    function: { name: null, arguments: null },
                  },
                ],
              },
              finish_reason: "tool_calls",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(incompleteNullTool).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "incomplete-tool-call" },
  });

  const choicesBeforeFinish = await requestChatCompletions(
    {
      selection: cerebrasSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "cerebras",
      cerebras: { reasoningEffort: "low" },
    },
    async () =>
      streamResponse(
        [
          event({
            id: "chatcmpl-17",
            object: "chat.completion.chunk",
            created: 1_800_000_000,
            model: "qwen-3.8-27b",
            choices: null,
          }),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(choicesBeforeFinish).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "empty-choices-before-finish" },
  });
});
