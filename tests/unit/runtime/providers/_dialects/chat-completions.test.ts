import { expect, it, vi } from "vitest";
import {
  MAX_CONTROL_FRAME_BYTES,
  type ControlObject,
} from "../../../../../packages/protocol/src/session-contract.ts";
import {
  captureChatCompletionsOptions,
  requestChatCompletions,
  type FireworksChatCompletionsSettings,
  type GroqChatCompletionsSettings,
} from "../../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";

const selection = {
  accountId: "chat-account-17",
  apiKey: "private-chat-key",
  model: "chosen-chat-model",
} as const;
const novita = { maxOutputTokens: 128 } as const;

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

function strictReadRequest() {
  const body = structuredClone(requestBody);
  const tool = body.tools[0];
  if (!tool) throw new Error("read tool fixture is missing");
  return {
    ...body,
    tools: [
      {
        ...tool,
        function: {
          ...tool.function,
          parameters: {
            ...tool.function.parameters,
            required: ["path"],
            additionalProperties: false,
          },
          strict: true,
        },
      },
    ],
  } satisfies ControlObject;
}

function localTurn(events: readonly string[]) {
  return requestChatCompletions(
    {
      selection: { ...selection, apiKey: "" },
      body: { messages: requestBody.messages },
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:4000/v1/chat/completions",
        capabilities: "functions",
        responseMode: "sse",
      },
    },
    async () => streamResponse(events.join(""), 64),
  );
}

function novitaCompletion(message: ControlObject): Response {
  return new Response(
    JSON.stringify({
      id: "novita-validation-completion",
      object: "chat.completion",
      created: 1_800_000_019,
      model: selection.model,
      choices: [{ index: 0, message, finish_reason: "stop" }],
    }),
    { headers: { "content-type": "application/json" } },
  );
}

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
): {
  readonly url: string;
  readonly method: string | undefined;
  readonly redirect: RequestInit["redirect"];
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
} {
  if (typeof init?.body !== "string") throw new Error("provider body was not serialized");
  return {
    url: typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    method: init.method,
    redirect: init.redirect,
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
              function: { arguments: "txt" },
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
          tool_calls: [{ index: 0, function: { name: "ad", arguments: '"}' } }],
        },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: {
          tool_calls: [{ index: 0, id: null, type: null, function: { name: null } }],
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

  const openaiToolStream = (toolCalls: readonly ControlObject[]) =>
    requestChatCompletions({ selection, body: requestBody, service: "openai" }, async () =>
      streamResponse(
        [
          ...toolCalls.map((toolCall, position) =>
            event(
              chunk({
                index: 0,
                delta: { tool_calls: [toolCall] },
                finish_reason: position === toolCalls.length - 1 ? "tool_calls" : null,
              }),
            ),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
    );

  const initialNullTool = await openaiToolStream([
    {
      index: 0,
      id: null,
      type: "function",
      function: { name: "read", arguments: "{}" },
    },
  ]);
  expect(initialNullTool).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "malformed-tool-call-id" },
  });

  const malformedContinuation = await openaiToolStream([
    {
      index: 0,
      id: "openai-call-17",
      type: "function",
      function: { name: "read", arguments: "{}" },
    },
    { index: 0, id: 17 },
  ]);
  expect(malformedContinuation).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "malformed-tool-call-id" },
  });
});

it("SiliconFlow CN completion preserves JSON identity and fixed origin", async () => {
  const toolArguments = '{"path":"allowed/notes.txt"}';
  const raw = JSON.stringify(
    {
      id: "cn-completion-17",
      object: "chat.completion",
      created: 1_800_000_017,
      model: selection.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "I will read the note.",
            tool_calls: [
              {
                id: "cn-read-call-17",
                type: "function",
                function: { name: "read", arguments: toolArguments },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
      system_fingerprint: "",
    },
    null,
    2,
  );
  const requests: ReturnType<typeof requestCapture>[] = [];
  const progress: string[] = [];
  const response = await requestChatCompletions(
    {
      selection,
      body: requestBody,
      service: "siliconflow-cn",
      onProgress: (value) => progress.push(value),
    },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return new Response(raw, {
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "siliconflow-cn-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: "I will read the note.",
    toolCalls: [
      {
        itemId: "cn-read-call-17",
        callId: "cn-read-call-17",
        name: "read",
        arguments: toolArguments,
      },
    ],
    usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
  });
  expect(response.events).toMatchObject([
    {
      type: "completion-json",
      sseEvent: null,
      id: null,
      data: raw,
      raw,
      payload: {
        id: "cn-completion-17",
        object: "chat.completion",
        choices: [{ message: { tool_calls: [{ id: "cn-read-call-17" }] } }],
      },
    },
  ]);
  expect(progress).toEqual(["I will read the note."]);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.siliconflow.cn/v1/chat/completions");
  expect(requests[0]?.redirect).toBe("manual");
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.headers.get("accept")).toBe("application/json");
  expect(requests[0]?.headers.get("content-type")).toBe("application/json");
  expect(requests[0]?.body).toMatchObject({
    model: selection.model,
    stream: false,
    messages: requestBody.messages,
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
  });
  expect(requests[0]?.body).not.toHaveProperty("stream_options");

  const invalid = [
    {
      raw: raw.slice(0, -1),
      reason: "malformed-completion-json",
    },
    {
      raw: raw.replace('"id": "cn-completion-17"', '"id": "cn-first",\n  "id": "cn-second"'),
      reason: "malformed-completion-json",
    },
    {
      raw: JSON.stringify({
        ...JSON.parse(raw),
        choices: [
          {
            ...JSON.parse(raw).choices[0],
            message: {
              ...JSON.parse(raw).choices[0].message,
              tool_calls: [
                JSON.parse(raw).choices[0].message.tool_calls[0],
                JSON.parse(raw).choices[0].message.tool_calls[0],
              ],
            },
          },
        ],
      }),
      reason: "incomplete-tool-call",
    },
    {
      raw: JSON.stringify({
        ...JSON.parse(raw),
        choices: [
          {
            ...JSON.parse(raw).choices[0],
            message: {
              ...JSON.parse(raw).choices[0].message,
              tool_calls: [
                {
                  type: "function",
                  function: JSON.parse(raw).choices[0].message.tool_calls[0].function,
                },
              ],
            },
          },
        ],
      }),
      reason: "malformed-tool-call",
    },
    {
      raw: JSON.stringify({
        ...JSON.parse(raw),
        choices: [
          {
            ...JSON.parse(raw).choices[0],
            message: { ...JSON.parse(raw).choices[0].message, reasoning_content: null },
          },
        ],
      }),
      reason: "unsupported-completion-message",
    },
  ];
  for (const candidate of invalid) {
    const rejected = await requestChatCompletions(
      { selection, body: requestBody, service: "siliconflow-cn" },
      async () => new Response(candidate.raw, { headers: { "content-type": "application/json" } }),
    );
    const actual =
      rejected.status === "unknown"
        ? `${rejected.status}/${rejected.error.kind}/${rejected.error.kind === "protocol" ? rejected.error.reason : "no-protocol-reason"}`
        : `${rejected.status}/no-protocol-reason`;
    expect(
      rejected,
      `expected unknown/protocol/${candidate.reason}; received ${actual}`,
    ).toMatchObject({
      status: "unknown",
      toolCalls: [],
      error: { kind: "protocol", reason: candidate.reason },
    });
  }

  const oversized = await requestChatCompletions(
    { selection, body: requestBody, service: "siliconflow-cn" },
    async () =>
      new Response(" ".repeat(MAX_CONTROL_FRAME_BYTES), {
        headers: { "content-type": "application/json" },
      }),
  );
  expect(oversized).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "completion-json-limit-exceeded" },
  });

  const streamed = await requestChatCompletions(
    { selection, body: requestBody, service: "siliconflow-cn" },
    async () =>
      streamResponse(
        `${event(chunk({ index: 0, delta: { content: "not streamed" }, finish_reason: "stop" }))}data: [DONE]\n\n`,
      ),
  );
  expect(streamed).toMatchObject({
    status: "unknown",
    events: [],
    error: { kind: "protocol", reason: "unexpected-content-type" },
  });

  let sentUnsupportedControl = false;
  await expect(
    requestChatCompletions(
      {
        selection,
        body: requestBody,
        service: "siliconflow-cn",
        thinking: { enabled: false },
      },
      async () => {
        sentUnsupportedControl = true;
        return new Response(raw, { headers: { "content-type": "application/json" } });
      },
    ),
  ).rejects.toThrow("SiliconFlow CN reasoning controls are unsupported");
  expect(sentUnsupportedControl).toBe(false);
});

it("deepinfra service preserves selected identity and bounded tool output", async () => {
  const deepinfraSelection = { ...selection, model: "tencent/Hy4-preview" };
  const deepinfraBody = {
    ...requestBody,
    tools: [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read an admitted workspace file.",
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
  const selectedRequest = {
    selection: deepinfraSelection,
    body: deepinfraBody,
    service: "deepinfra" as const,
  };
  const frames = [
    event(
      chunk({
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "deepinfra-read-0",
              type: "function",
              function: { name: "rea", arguments: '{"path":"allowed/notes.' },
            },
            {
              index: 1,
              id: "deepinfra-read-1",
              type: "function",
              function: {
                name: "se",
                arguments: '{"path":"allowed/notes.txt","query":"before","range":{"offset":0,',
              },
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
              index: 1,
              id: null,
              type: null,
              function: { name: null, arguments: '"length":64},' },
            },
            {
              index: 0,
              id: null,
              type: null,
              function: { name: null, arguments: 'txt"}' },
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
            { index: 1, function: { name: "arch", arguments: '"maxResults":2}' } },
            { index: 0, function: { name: "d" } },
          ],
        },
        finish_reason: null,
      }),
    ),
    event(chunk({ index: 0, delta: {}, finish_reason: "tool_calls" })),
    "data: [DONE]\r\n\r\n",
  ];
  let captured: ReturnType<typeof requestCapture> | undefined;
  const response = await requestChatCompletions(selectedRequest, async (input, init) => {
    captured = requestCapture(input, init);
    Reflect.set(deepinfraSelection, "accountId", "mutated-account");
    Reflect.set(deepinfraSelection, "apiKey", "mutated-key");
    Reflect.set(deepinfraSelection, "model", "mutated-model");
    Reflect.set(selectedRequest, "service", "openai");
    return streamResponse(frames.join(""));
  });

  expect(response).toMatchObject({
    status: "completed",
    provider: "deepinfra-chat-completions",
    accountId: selection.accountId,
    model: "tencent/Hy4-preview",
    toolCalls: [
      {
        callId: "deepinfra-read-0",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
      {
        callId: "deepinfra-read-1",
        name: "search",
        arguments:
          '{"path":"allowed/notes.txt","query":"before","range":{"offset":0,"length":64},"maxResults":2}',
      },
    ],
    usage: null,
  });
  expect(captured?.url).toBe("https://api.deepinfra.com/v1/openai/chat/completions");
  expect(captured?.method).toBe("POST");
  expect(captured?.redirect).toBe("manual");
  expect(captured?.body).toMatchObject({
    model: "tencent/Hy4-preview",
    stream: true,
    messages: requestBody.messages,
  });
  expect(captured?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(captured?.body).not.toHaveProperty("stream_options");
  const sentTools = captured?.body["tools"];
  if (!Array.isArray(sentTools)) throw new Error("DeepInfra request omitted its local tool");
  expect(object(sentTools[0])["function"]).not.toHaveProperty("strict");

  let unsupportedCalls = 0;
  await expect(
    requestChatCompletions(
      { selection, body: requestBody, service: "deepinfra", thinking: { enabled: false } },
      async () => {
        unsupportedCalls++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("DeepInfra reasoning controls are unsupported");
  expect(unsupportedCalls).toBe(0);

  const unsupportedReasoning = await requestChatCompletions(
    { selection, body: requestBody, service: "deepinfra" },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: { reasoning_content: "not part of this contract" },
              finish_reason: "stop",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(unsupportedReasoning).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-choice-delta-field" },
  });

  const overLimit = await requestChatCompletions(
    { selection, body: requestBody, service: "deepinfra" },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: {
                tool_calls: Array.from({ length: 129 }, (_, index) => ({
                  index,
                  id: `bounded-${index}`,
                  type: "function",
                  function: { name: "read", arguments: "{}" },
                })),
              },
              finish_reason: "tool_calls",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(overLimit).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "malformed-tool-call-deltas" },
  });

  const malformedNonNull = await requestChatCompletions(
    { selection, body: requestBody, service: "deepinfra" },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "malformed-name-call",
                    type: "function",
                    function: { name: 42, arguments: "{}" },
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
  expect(malformedNonNull).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "malformed-tool-name-delta" },
  });

  const initialNull = await requestChatCompletions(
    { selection, body: requestBody, service: "deepinfra" },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: null,
                    type: null,
                    function: { name: null, arguments: "{}" },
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
  expect(initialNull).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "malformed-tool-call-id" },
  });

  const openaiNullContinuation = await requestChatCompletions(
    { selection, body: requestBody, service: "openai" },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "openai-null-call",
                    type: "function",
                    function: { name: "read", arguments: "{}" },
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
                tool_calls: [{ index: 0, id: null, type: null, function: { name: null } }],
              },
              finish_reason: "tool_calls",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(openaiNullContinuation).toMatchObject({
    status: "completed",
    provider: "openai-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    toolCalls: [
      {
        itemId: "openai-null-call",
        callId: "openai-null-call",
        name: "read",
        arguments: "{}",
      },
    ],
    usage: null,
  });
});

it("deepseek service preserves fragmented thinking and selected origin", async () => {
  const deepseekBody = strictReadRequest();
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
    max_tokens: 65_536,
  });
});

it("deepseek with thinking off sends no reasoning effort", async () => {
  const sent: ReturnType<typeof requestCapture>[] = [];
  await requestChatCompletions(
    { selection, body: requestBody, service: "deepseek", thinking: { enabled: false } },
    async (input, init) => {
      sent.push(requestCapture(input, init));
      return streamResponse(
        [
          event(chunk({ index: 0, delta: { content: "ok" }, finish_reason: "stop" })),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );
  expect(sent[0]?.body).toMatchObject({ thinking: { type: "disabled" } });
  expect(sent[0]?.body).not.toHaveProperty("reasoning_effort");
});

it("deepseek running out of capacity mid-reply is reported as incomplete with its reason", async () => {
  const response = await requestChatCompletions(
    { selection, body: requestBody, service: "deepseek" },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: { content: "half" },
              finish_reason: "insufficient_system_resource",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(response).toMatchObject({
    status: "incomplete",
    error: { kind: "provider-incomplete", reason: "insufficient_system_resource" },
  });
});

it("cerebras service preserves parsed reasoning and selected origin", async () => {
  const cerebrasBody = strictReadRequest();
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

it("groq service preserves selected reasoning and fragmented tool identity", async () => {
  const groqBody = strictReadRequest();
  const groqSelection = { ...selection, model: "qwen/qwen3.8-27b" };
  const frames = [
    event(
      chunk({
        index: 0,
        delta: {
          role: "assistant",
          reasoning: "Inspect ",
          content: "Checking ",
          tool_calls: [
            {
              index: 0,
              id: "groq-read-1",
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
          reasoning: "the note.",
          content: "the note.",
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
    event(chunk({ index: 0, delta: {}, finish_reason: "tool_calls" })),
    event({
      id: "chatcmpl-17",
      object: "chat.completion.chunk",
      created: 1_800_000_000,
      model: groqSelection.model,
      choices: [],
      x_groq: { id: "req_fixture_17" },
    }),
    "data: [DONE]\r\n\r\n",
  ];
  const requests: ReturnType<typeof requestCapture>[] = [];
  const response = await requestChatCompletions(
    {
      selection: groqSelection,
      body: groqBody,
      service: "groq",
      groq: { reasoningFormat: "parsed", reasoningEffort: "low" },
    },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return streamResponse(frames.join(""));
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "groq-chat-completions",
    accountId: selection.accountId,
    model: groqSelection.model,
    text: "Checking the note.",
    reasoningContent: "Inspect the note.",
    toolCalls: [
      {
        itemId: "groq-read-1",
        callId: "groq-read-1",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
    ],
    usage: null,
  });
  expect(response.events.map(({ raw }) => raw)).toEqual(frames);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.groq.com/openai/v1/chat/completions");
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.body).toMatchObject({
    model: groqSelection.model,
    stream: true,
    reasoning_format: "parsed",
    reasoning_effort: "low",
    messages: requestBody.messages,
  });
  expect(requests[0]?.body).not.toHaveProperty("stream_options");
  const tools = requests[0]?.body["tools"];
  if (!Array.isArray(tools) || tools[0] === undefined) {
    throw new Error("Groq request omitted its local function schema");
  }
  const originalTool = groqBody.tools[0];
  if (originalTool === undefined) throw new Error("Groq fixture omitted its source tool");
  const groqFunction = object(object(tools[0])["function"]);
  expect(groqFunction).not.toHaveProperty("strict");
  expect(groqFunction["parameters"]).toEqual(originalTool.function.parameters);

  const defaultQwenRequests: ReturnType<typeof requestCapture>[] = [];
  await requestChatCompletions(
    {
      selection: groqSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "groq",
    },
    async (input, init) => {
      defaultQwenRequests.push(requestCapture(input, init));
      return streamResponse(
        [
          event(chunk({ index: 0, delta: { content: "Ready." }, finish_reason: "stop" })),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );
  expect(defaultQwenRequests[0]?.body).toMatchObject({ reasoning_format: "parsed" });
  expect(defaultQwenRequests[0]?.body).not.toHaveProperty("reasoning_effort");

  const groqUsage = { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 };
  const reorderedGroqUsage = { total_tokens: 10, completion_tokens: 3, prompt_tokens: 7 };
  const nestedUsage = await requestChatCompletions(
    {
      selection: groqSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "groq",
    },
    async () =>
      streamResponse(
        [
          event({
            ...chunk({ index: 0, delta: { content: "Ready." }, finish_reason: "stop" }),
            usage: groqUsage,
            x_groq: { usage: reorderedGroqUsage },
          }),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(nestedUsage).toMatchObject({ status: "completed", usage: groqUsage });

  const inconsistentUsage = await requestChatCompletions(
    {
      selection: groqSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "groq",
    },
    async () =>
      streamResponse(
        [
          event({
            ...chunk({ index: 0, delta: { content: "Ready." }, finish_reason: "stop" }),
            usage: groqUsage,
            x_groq: { usage: { ...groqUsage, total_tokens: 11 } },
          }),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(inconsistentUsage).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "usage-mismatch" },
  });

  const stoppedAfterTool = await requestChatCompletions(
    {
      selection: groqSelection,
      body: groqBody,
      service: "groq",
    },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "groq-stopped-call",
                    type: "function",
                    function: { name: "read", arguments: '{"path":"allowed/notes.txt"}' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            }),
          ),
          event({
            id: "chatcmpl-17",
            object: "chat.completion.chunk",
            created: 1_800_000_000,
            model: groqSelection.model,
            choices: [],
            x_groq: { error: "stream stopped early" },
          }),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(stoppedAfterTool).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "groq-stream-stopped-early" },
  });

  const hiddenRequests: ReturnType<typeof requestCapture>[] = [];
  const hidden = await requestChatCompletions(
    {
      selection: groqSelection,
      body: groqBody,
      service: "groq",
      groq: { reasoningFormat: "hidden" },
    },
    async (input, init) => {
      hiddenRequests.push(requestCapture(input, init));
      return streamResponse(
        [
          event(
            chunk({ index: 0, delta: { content: "Hidden format answer." }, finish_reason: "stop" }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );
  expect(hidden).toMatchObject({
    status: "completed",
    text: "Hidden format answer.",
    provider: "groq-chat-completions",
  });
  expect(hidden).not.toHaveProperty("reasoningContent");
  expect(hiddenRequests[0]?.body).toMatchObject({ reasoning_format: "hidden" });
  const unexpectedHiddenReasoning = await requestChatCompletions(
    {
      selection: groqSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "groq",
      groq: { reasoningFormat: "hidden" },
    },
    async () =>
      streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: { reasoning: "Must stay hidden.", content: "Ready." },
              finish_reason: "stop",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(unexpectedHiddenReasoning).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unexpected-reasoning-content" },
  });

  const gptOssRequests: ReturnType<typeof requestCapture>[] = [];
  const gptOss = await requestChatCompletions(
    {
      selection: { ...selection, model: "openai/gpt-oss-20b" },
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "groq",
      groq: { reasoningEffort: "medium", includeReasoning: false },
    },
    async (input, init) => {
      gptOssRequests.push(requestCapture(input, init));
      return streamResponse(
        [
          event(chunk({ index: 0, delta: { content: "Ready." }, finish_reason: "stop" })),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );
  expect(gptOss).toMatchObject({ status: "completed", provider: "groq-chat-completions" });
  expect(gptOssRequests[0]?.body).toMatchObject({
    model: "openai/gpt-oss-20b",
    reasoning_effort: "medium",
    include_reasoning: false,
  });
  expect(gptOssRequests[0]?.body).not.toHaveProperty("reasoning_format");
  expect(gptOssRequests[0]?.body).not.toHaveProperty("stream_options");

  let unsupportedSends = 0;
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "openai/gpt-oss-20b" },
        body: { messages: [{ role: "user", content: "Say ready." }] },
        service: "groq",
        groq: { reasoningFormat: "parsed" },
      },
      async () => {
        unsupportedSends++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Groq reasoningFormat is supported only by qwen/qwen3.8-27b");
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "openai/gpt-oss-120b" },
        body: { messages: [{ role: "user", content: "Say ready." }] },
        service: "groq",
        groq: { reasoningEffort: "none" },
      },
      async () => {
        unsupportedSends++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Groq GPT-OSS reasoning effort must be low, medium, or high");
  await expect(
    requestChatCompletions(
      {
        selection: groqSelection,
        body: groqBody,
        service: "groq",
        groq: { reasoningFormat: "raw" } as unknown as GroqChatCompletionsSettings,
      },
      async () => {
        unsupportedSends++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Groq reasoning format must be parsed or hidden");
  await expect(
    requestChatCompletions(
      {
        selection: groqSelection,
        body: groqBody,
        service: "groq",
        groq: { reasoningFormat: null } as unknown as GroqChatCompletionsSettings,
      },
      async () => {
        unsupportedSends++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Groq reasoning format must be parsed or hidden");
  await expect(
    requestChatCompletions(
      {
        selection: groqSelection,
        body: groqBody,
        service: "groq",
        groq: { includeReasoning: false },
      },
      async () => {
        unsupportedSends++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Groq includeReasoning is supported only by GPT-OSS models");
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "undocumented-model" },
        body: { messages: [{ role: "user", content: "Say ready." }] },
        service: "groq",
      },
      async () => {
        unsupportedSends++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Groq model is unsupported by the documented reasoning contract");
  expect(unsupportedSends).toBe(0);
});

it("fireworks service preserves selected reasoning and fragmented tool identity", async () => {
  const fireworksSelection = {
    ...selection,
    accountId: "fireworks-account-17",
    model: "selected-fireworks-model",
  };
  const fireworksBody = {
    messages: [{ role: "user", content: "Read the note and find its title." }],
    tools: [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read one admitted workspace file.",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      },
      {
        type: "function",
        function: {
          name: "search",
          description: "Search an admitted workspace file.",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      },
    ],
  } satisfies ControlObject;
  const settings = { reasoningEffort: 2048, reasoningHistory: "preserved" } as const;
  const usage = { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23 };
  const frames = [
    event(
      chunk({
        index: 0,
        delta: {
          role: "assistant",
          reasoning_content: "Inspect the note, ",
          content: "Reading the note. ",
        },
        finish_reason: null,
      }),
    ),
    event(
      chunk({
        index: 0,
        delta: {
          reasoning_content: "then find the title.",
          content: "I will search it.",
          tool_calls: [
            {
              index: 0,
              id: "fireworks-read-17",
              type: "function",
              function: { name: "re", arguments: '{"path":"allowed/' },
            },
            {
              index: 1,
              id: "fireworks-search-17",
              type: "function",
              function: {
                name: "se",
                arguments: '{"path":"allowed/notes.txt","query":"ti',
              },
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
              function: { name: "ad", arguments: 'notes.txt"}' },
            },
            {
              index: 1,
              function: {
                name: "arch",
                arguments: 'tle","range":{"offset":0,"length":64},"maxResults":3}',
              },
            },
          ],
        },
        finish_reason: null,
      }),
    ),
    event(chunk({ index: 0, delta: {}, finish_reason: "tool_calls" })),
    event({
      id: "chatcmpl-17",
      object: "chat.completion.chunk",
      created: 1_800_000_000,
      model: fireworksSelection.model,
      choices: [],
      usage,
    }),
    "data: [DONE]\r\n\r\n",
  ];
  const requests: ReturnType<typeof requestCapture>[] = [];
  const response = await requestChatCompletions(
    {
      selection: fireworksSelection,
      body: fireworksBody,
      service: "fireworks",
      fireworks: settings,
    },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      Reflect.set(settings, "reasoningEffort", "max");
      return streamResponse(frames.join(""));
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "fireworks-chat-completions",
    accountId: "fireworks-account-17",
    model: "selected-fireworks-model",
    text: "Reading the note. I will search it.",
    reasoningContent: "Inspect the note, then find the title.",
    toolCalls: [
      {
        itemId: "fireworks-read-17",
        callId: "fireworks-read-17",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
      {
        itemId: "fireworks-search-17",
        callId: "fireworks-search-17",
        name: "search",
        arguments:
          '{"path":"allowed/notes.txt","query":"title","range":{"offset":0,"length":64},"maxResults":3}',
      },
    ],
    usage,
  });
  expect(response.events.map(({ raw }) => raw)).toEqual(frames);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.fireworks.ai/inference/v1/chat/completions");
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.body).toMatchObject({
    model: fireworksSelection.model,
    stream: true,
    stream_options: { include_usage: true },
    reasoning_effort: 2048,
    reasoning_history: "preserved",
    messages: fireworksBody.messages,
  });

  let defaultBody: Record<string, unknown> | undefined;
  const defaultResult = await requestChatCompletions(
    {
      selection: fireworksSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "fireworks",
    },
    async (input, init) => {
      defaultBody = requestCapture(input, init).body;
      return streamResponse(
        [
          event(chunk({ index: 0, delta: { content: "Ready." }, finish_reason: "stop" })),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );
  expect(defaultResult).toMatchObject({ status: "completed", text: "Ready.", usage: null });
  expect(defaultBody).not.toHaveProperty("reasoning_effort");
  expect(defaultBody).not.toHaveProperty("reasoning_history");

  const usageConflict = await requestChatCompletions(
    {
      selection: fireworksSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "fireworks",
    },
    async () =>
      streamResponse(
        [
          event({
            ...chunk({ index: 0, delta: { content: "Ready." }, finish_reason: "stop" }),
            usage,
          }),
          event({
            id: "chatcmpl-17",
            object: "chat.completion.chunk",
            created: 1_800_000_000,
            model: fireworksSelection.model,
            choices: [],
            usage: { ...usage, total_tokens: 24 },
          }),
        ].join(""),
      ),
  );
  expect(usageConflict).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "usage-mismatch" },
  });

  const incomplete = await requestChatCompletions(
    {
      selection: fireworksSelection,
      body: { messages: [{ role: "user", content: "Continue." }] },
      service: "fireworks",
    },
    async () =>
      streamResponse(
        [
          event(chunk({ index: 0, delta: { content: "partial" }, finish_reason: "length" })),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(incomplete).toMatchObject({
    status: "incomplete",
    error: { kind: "provider-incomplete", reason: "length" },
    toolCalls: [],
  });

  const unauthorized = await requestChatCompletions(
    {
      selection: fireworksSelection,
      body: { messages: [{ role: "user", content: "Say ready." }] },
      service: "fireworks",
    },
    async () => new Response(null, { status: 401 }),
  );
  expect(unauthorized).toMatchObject({
    status: "rejected",
    error: { kind: "unauthorized", status: 401 },
  });

  const controller = new AbortController();
  controller.abort();
  let sends = 0;
  const cancelled = await requestChatCompletions(
    {
      selection: fireworksSelection,
      body: { messages: [{ role: "user", content: "Do not send." }] },
      service: "fireworks",
      signal: controller.signal,
    },
    async () => {
      sends++;
      return streamResponse("");
    },
  );
  expect(cancelled).toMatchObject({
    status: "cancelled",
    error: { kind: "cancelled-before-send" },
  });

  let rejectedSends = 0;
  const unsupportedSettings = async (
    fireworks: FireworksChatCompletionsSettings,
    message: string,
  ): Promise<void> => {
    await expect(
      requestChatCompletions(
        {
          selection: fireworksSelection,
          body: { messages: [{ role: "user", content: "Must not send." }] },
          service: "fireworks",
          fireworks,
        },
        async () => {
          rejectedSends++;
          return streamResponse("");
        },
      ),
    ).rejects.toThrow(message);
  };
  await unsupportedSettings(
    { reasoningEffort: 0 },
    "Fireworks reasoning effort must be a documented value",
  );
  await unsupportedSettings(
    { reasoningHistory: "removed" } as unknown as FireworksChatCompletionsSettings,
    "Fireworks reasoning history must be disabled, interleaved, or preserved",
  );
  await expect(
    requestChatCompletions(
      {
        selection: fireworksSelection,
        body: { messages: [{ role: "user", content: "Must not send." }] },
        service: "fireworks",
        thinking: { enabled: true },
      },
      async () => {
        rejectedSends++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Fireworks reasoning options require the Fireworks service");
  expect(sends).toBe(0);
  expect(rejectedSends).toBe(0);
});

it("together fragments preserve selected identity and finalized tools", async () => {
  const togetherBody = {
    messages: [{ role: "user", content: "Read the note." }],
    tools: [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read one admitted workspace file.",
          parameters: { type: "object", properties: { path: { type: "string" } } },
          strict: true,
        },
      },
    ],
  } satisfies ControlObject;
  const frames = [
    event(chunk({ index: 0, delta: { content: "Reading " }, finish_reason: null })),
    event(
      chunk({
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "together-read-17",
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
          content: "the note.",
          tool_calls: [{ index: 0, function: { name: "ad", arguments: 'txt"}' } }],
        },
        finish_reason: null,
      }),
    ),
    event(chunk({ index: 0, delta: {}, finish_reason: "tool_calls" })),
    "data: [DONE]\n\n",
  ];
  const requests: ReturnType<typeof requestCapture>[] = [];
  let requestCount = 0;
  const result = await requestChatCompletions(
    { selection, body: togetherBody, service: "together" },
    async (input, init) => {
      requestCount++;
      requests.push(requestCapture(input, init));
      return streamResponse(frames.join(""));
    },
  );

  expect(result).toMatchObject({
    status: "completed",
    provider: "together-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: "Reading the note.",
    toolCalls: [
      {
        itemId: "together-read-17",
        callId: "together-read-17",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
    ],
    usage: null,
  });
  expect(result.events.map(({ raw }) => raw)).toEqual(frames);
  expect(requestCount).toBe(1);
  expect(requests[0]).toMatchObject({
    url: "https://api.together.ai/v1/chat/completions",
    method: "POST",
    redirect: "manual",
    body: {
      model: selection.model,
      stream: true,
      messages: togetherBody.messages,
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
    },
  });
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.body).not.toHaveProperty("stream_options");
  const tools = requests[0]?.body["tools"];
  if (!Array.isArray(tools)) throw new Error("Together request omitted its local tools");
  expect(object(object(tools[0])["function"])).not.toHaveProperty("strict");

  const unexpectedReasoning = await requestChatCompletions(
    { selection, body: requestBody, service: "together" },
    async () => {
      requestCount++;
      return streamResponse(
        event(
          chunk({
            index: 0,
            delta: { reasoning_content: "not a supported Together projection" },
            finish_reason: "stop",
          }),
        ),
      );
    },
  );
  expect(unexpectedReasoning).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-choice-delta-field" },
  });
  expect(unexpectedReasoning).not.toHaveProperty("reasoningContent");

  const topLevelReasoning = await requestChatCompletions(
    { selection, body: requestBody, service: "together" },
    async () => {
      requestCount++;
      return streamResponse(
        event({
          ...chunk({ index: 0, delta: {}, finish_reason: "stop" }),
          reasoning: "not a supported Together projection",
        }),
      );
    },
  );
  expect(topLevelReasoning).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-reasoning-field" },
  });

  const unsupportedNullContinuation = await requestChatCompletions(
    { selection, body: requestBody, service: "together" },
    async () => {
      requestCount++;
      return streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "together-call-18",
                    type: "function",
                    function: { name: "read", arguments: "{}" },
                  },
                ],
              },
              finish_reason: null,
            }),
          ),
          event(
            chunk({
              index: 0,
              delta: { tool_calls: [{ index: 0, id: null, type: null }] },
              finish_reason: null,
            }),
          ),
        ].join(""),
      );
    },
  );
  expect(unsupportedNullContinuation).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "malformed-tool-call-id" },
  });

  await expect(
    requestChatCompletions(
      {
        selection,
        body: requestBody,
        service: "together",
        thinking: { enabled: true },
      },
      async () => {
        requestCount++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("Together reasoning controls are unsupported");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: {
          messages: [
            { role: "assistant", content: null, reasoning_content: "unavailable history" },
          ],
        },
        service: "together",
      },
      async () => {
        requestCount++;
        return streamResponse("");
      },
    ),
  ).rejects.toThrow("chat completions supports only text messages and function-tool history");
  expect(requestCount).toBe(4);
});

it("NVIDIA hosted Chat preserves fixed selection and function stream identity", async () => {
  const nvidiaSelection = {
    ...selection,
    accountId: "nvidia-account-17",
    model: "selected-nvidia-model",
  };
  const frames = [
    event(
      chunk(
        {
          index: 0,
          delta: { role: "assistant", content: "Reading the note. " },
          finish_reason: null,
        },
        "nvidia-chat-17",
      ),
    ),
    event(
      chunk(
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "nvidia-read-17",
                type: "function",
                function: { name: "read", arguments: '{"path":"allowed/notes.txt"}' },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
        "nvidia-chat-17",
      ),
    ),
    "data: [DONE]\r\n\r\n",
  ];
  const requests: ReturnType<typeof requestCapture>[] = [];
  const result = await requestChatCompletions(
    { selection: nvidiaSelection, body: requestBody, service: "nvidia" },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return streamResponse(frames.join(""));
    },
  );

  expect(result).toMatchObject({
    status: "completed",
    provider: "nvidia-chat-completions",
    accountId: nvidiaSelection.accountId,
    model: nvidiaSelection.model,
    text: "Reading the note. ",
    toolCalls: [
      {
        itemId: "nvidia-read-17",
        callId: "nvidia-read-17",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
    ],
    usage: null,
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    url: "https://integrate.api.nvidia.com/v1/chat/completions",
    method: "POST",
    redirect: "manual",
    body: {
      model: nvidiaSelection.model,
      stream: true,
      messages: requestBody.messages,
      tools: requestBody.tools,
    },
  });
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${nvidiaSelection.apiKey}`);
  expect(requests[0]?.body).not.toHaveProperty("stream_options");

  let unsupportedSends = 0;
  const unsupportedFetcher: typeof fetch = async () => {
    unsupportedSends++;
    return streamResponse("");
  };
  await expect(
    requestChatCompletions(
      {
        selection: nvidiaSelection,
        body: requestBody,
        service: "nvidia",
        thinking: { enabled: false },
      },
      unsupportedFetcher,
    ),
  ).rejects.toThrow("NVIDIA hosted reasoning controls are unsupported");
  await expect(
    requestChatCompletions(
      {
        selection: nvidiaSelection,
        body: {
          messages: [
            { role: "assistant", content: "prior answer", reasoning_content: "private trace" },
          ],
        },
        service: "nvidia",
      },
      unsupportedFetcher,
    ),
  ).rejects.toThrow("chat completions supports only text messages and function-tool history");
  expect(unsupportedSends).toBe(0);

  const reasoningDelta = await requestChatCompletions(
    { selection: nvidiaSelection, body: requestBody, service: "nvidia" },
    async () =>
      streamResponse(
        event(
          chunk({
            index: 0,
            delta: { reasoning_content: null },
            finish_reason: "stop",
          }),
        ) + "data: [DONE]\n\n",
      ),
  );
  expect(reasoningDelta).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-reasoning-field" },
  });

  const reasoningPlaceholder = await requestChatCompletions(
    { selection: nvidiaSelection, body: requestBody, service: "nvidia" },
    async () =>
      streamResponse(
        event({
          ...chunk({ index: 0, delta: { content: "answer" }, finish_reason: "stop" }),
          reasoning_content: "",
        }) + "data: [DONE]\n\n",
      ),
  );
  expect(reasoningPlaceholder).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-reasoning-field" },
  });

  const reasoningChoice = await requestChatCompletions(
    { selection: nvidiaSelection, body: requestBody, service: "nvidia" },
    async () =>
      streamResponse(
        event(
          chunk({
            index: 0,
            delta: { content: "answer" },
            finish_reason: "stop",
            reasoning_content: null,
          }),
        ) + "data: [DONE]\n\n",
      ),
  );
  expect(reasoningChoice).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-reasoning-field" },
  });
});

it("mistral fragments preserve selected identity and finalized tools", async () => {
  const mistralSelection = {
    ...selection,
    accountId: "mistral-account-17",
    model: "selected-mistral-model",
  };
  const mistralBody = {
    messages: [{ role: "user", content: "Read the note and find its title." }],
    tools: [
      {
        type: "function",
        function: {
          name: "read",
          description: "Read one admitted workspace file.",
          parameters: { type: "object", properties: { path: { type: "string" } } },
          strict: true,
        },
      },
      {
        type: "function",
        function: {
          name: "search",
          description: "Search an admitted workspace file.",
          parameters: { type: "object", properties: { path: { type: "string" } } },
          strict: true,
        },
      },
    ],
  } satisfies ControlObject;
  const frames = [
    event({
      ...chunk(
        {
          index: 0,
          delta: {
            role: null,
            content: "Read ",
            tool_call_id: null,
            index: null,
            metadata: null,
            tool_calls: [
              {
                id: "mistral-read-17",
                type: "function",
                function: { name: "re", arguments: '{"path":"allowed/' },
              },
              {
                index: 1,
                id: "mistral-search-17",
                type: "function",
                function: {
                  name: "sea",
                  arguments: '{"path":"allowed/notes.txt","query":"ti',
                },
              },
            ],
          },
          finish_reason: null,
        },
        "mistral-completion-17",
      ),
    }),
    event(
      chunk(
        {
          index: 0,
          delta: {
            content: "both.",
            tool_calls: [
              { index: 0, function: { name: "ad", arguments: 'notes.txt"}' } },
              { index: 1, function: { name: "rch", arguments: 'tle"}' } },
            ],
          },
          finish_reason: null,
        },
        "mistral-completion-17",
      ),
    ),
    event(
      chunk(
        { index: 0, delta: { content: null, tool_calls: null }, finish_reason: "tool_calls" },
        "mistral-completion-17",
      ),
    ),
    "data: [DONE]\r\n\r\n",
  ];
  const requests: ReturnType<typeof requestCapture>[] = [];
  const response = await requestChatCompletions(
    { selection: mistralSelection, body: mistralBody, service: "mistral" },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return streamResponse(frames.join(""));
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "mistral-chat-completions",
    accountId: "mistral-account-17",
    model: "selected-mistral-model",
    text: "Read both.",
    toolCalls: [
      {
        itemId: "mistral-read-17",
        callId: "mistral-read-17",
        name: "read",
        arguments: '{"path":"allowed/notes.txt"}',
      },
      {
        itemId: "mistral-search-17",
        callId: "mistral-search-17",
        name: "search",
        arguments: '{"path":"allowed/notes.txt","query":"title"}',
      },
    ],
    usage: null,
  });
  expect(response.events.map(({ raw }) => raw)).toEqual(frames);
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.mistral.ai/v1/chat/completions");
  expect(requests[0]?.method).toBe("POST");
  expect(requests[0]?.redirect).toBe("manual");
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.body).toMatchObject({
    model: mistralSelection.model,
    stream: true,
    messages: mistralBody.messages,
  });
  expect(requests[0]?.body).not.toHaveProperty("stream_options");
  const requestTools = requests[0]?.body["tools"];
  if (!Array.isArray(requestTools)) throw new Error("Mistral request omitted function tools");
  expect(requestTools.map((tool) => object(object(tool)["function"])["strict"])).toEqual([
    undefined,
    undefined,
  ]);

  const malformedDeltas: ControlObject[] = [
    { reasoning: "unsupported private reasoning" },
    { refusal: "unsupported refusal semantics" },
    { refusal: null },
    { tool_call_id: "unsupported tool identity semantics" },
    { index: 0 },
    { metadata: { source: "unsupported semantics" } },
    {
      tool_calls: [
        { index: 0, id: null, type: "function", function: { name: "read", arguments: "{}" } },
      ],
    },
    {
      tool_calls: [
        { index: 0, id: "null-type", type: null, function: { name: "read", arguments: "{}" } },
      ],
    },
    {
      tool_calls: [
        { index: 0, id: "null-name", type: "function", function: { name: null, arguments: "{}" } },
      ],
    },
    {
      tool_calls: [{ index: 0, type: "function", function: { name: "read", arguments: "{}" } }],
    },
    {
      tool_calls: [
        {
          index: 0,
          id: "object-arguments",
          type: "function",
          function: { name: "read", arguments: { path: "allowed/notes.txt" } },
        },
      ],
    },
  ];
  for (const delta of malformedDeltas) {
    const malformed = await requestChatCompletions(
      {
        selection: mistralSelection,
        body: { messages: [{ role: "user", content: "Reject unsupported output." }] },
        service: "mistral",
      },
      async () =>
        streamResponse(
          [
            event(chunk({ index: 0, delta, finish_reason: "tool_calls" }, "mistral-malformed-17")),
            "data: [DONE]\n\n",
          ].join(""),
        ),
    );
    expect(malformed.status).toBe("unknown");
  }
  const ambiguousArray = await requestChatCompletions(
    {
      selection: mistralSelection,
      body: { messages: [{ role: "user", content: "Reject ambiguous tool fragments." }] },
      service: "mistral",
    },
    async () =>
      streamResponse(
        [
          event(
            chunk(
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      id: "call-a",
                      type: "function",
                      function: { name: "re", arguments: '{"path":"allowed/' },
                    },
                    { function: { name: "ad", arguments: 'notes.txt"}' } },
                  ],
                },
                finish_reason: "tool_calls",
              },
              "mistral-ambiguous-array",
            ),
          ),
          "data: [DONE]\n\n",
        ].join(""),
      ),
  );
  expect(ambiguousArray).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "malformed-tool-call-id" },
  });

  const usage = { prompt_tokens: 17, completion_tokens: 9, total_tokens: 26 };
  let usageRequest: ReturnType<typeof requestCapture> | undefined;
  const reportedUsage = await requestChatCompletions(
    {
      selection: mistralSelection,
      body: { messages: [{ role: "user", content: "Report available usage." }] },
      service: "mistral",
    },
    async (input, init) => {
      usageRequest = requestCapture(input, init);
      return streamResponse(
        [
          event(
            chunk(
              { index: 0, delta: { content: "Ready." }, finish_reason: "stop" },
              "mistral-usage",
            ),
          ),
          event({
            id: "mistral-usage",
            object: "chat.completion.chunk",
            created: 1_800_000_000,
            model: mistralSelection.model,
            choices: [],
            usage,
          }),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );
  expect(reportedUsage).toMatchObject({ status: "completed", usage });
  expect(usageRequest?.body).not.toHaveProperty("stream_options");
  await expect(
    requestChatCompletions(
      {
        selection: mistralSelection,
        body: { messages: [{ role: "user", content: "Do not send reasoning controls." }] },
        service: "mistral",
        thinking: { enabled: true },
      },
      async () => {
        throw new Error("unsupported Mistral reasoning controls reached the provider");
      },
    ),
  ).rejects.toThrow("Mistral reasoning controls are unsupported");
});

it("OpenRouter streams bind explicit routing and preserves native details", async () => {
  const settings: {
    only: string[];
    dataCollection: "allow" | "deny";
    allowFallbacks: boolean;
  } = {
    only: ["anthropic", "google-vertex/us-east5"],
    dataCollection: "deny",
    allowFallbacks: false,
  };
  const reasoningDetails: ControlObject[] = [
    {
      type: "reasoning.encrypted",
      data: "opaque-envelope",
      id: "reasoning-encrypted-1",
      format: "anthropic-claude-v1",
      index: 0,
    },
    {
      type: "reasoning.text",
      text: "redacted fixture",
      signature: null,
      id: "reasoning-text-1",
      format: "anthropic-claude-v1",
      index: 1,
    },
  ];
  const vendorMetadata = {
    attempt: 1,
    endpoints: {
      available: [{ model: "anthropic/claude-test", provider: "Anthropic", selected: true }],
      total: 1,
    },
    generation_time: 3,
    is_byok: false,
    requested: "anthropic/claude-test",
    strategy: "direct",
    summary: "available=1, selected=Anthropic",
  };
  const raw = JSON.stringify({
    id: "gen-openrouter-1",
    object: "chat.completion.chunk",
    created: 1_800_000_017,
    model: "anthropic/claude-test",
    system_fingerprint: null,
    openrouter_metadata: vendorMetadata,
    service_tier: "default",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          content: "Read complete.",
          reasoning_details: reasoningDetails,
        },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: 9,
      completion_tokens: 6,
      total_tokens: 15,
      completion_tokens_details: { reasoning_tokens: 3 },
      prompt_tokens_details: { cached_tokens: 2 },
      cost: 0.00012,
      cost_details: {
        upstream_inference_completions_cost: 0.00008,
        upstream_inference_cost: null,
        upstream_inference_prompt_cost: 0.00004,
      },
      is_byok: false,
    },
  });
  const frames = `: OPENROUTER PROCESSING\n\ndata: ${raw}\n\ndata: [DONE]\n\n`;
  let captured: ReturnType<typeof requestCapture> | undefined;
  const response = await requestChatCompletions(
    {
      selection,
      body: {
        messages: requestBody.messages,
        tools: [
          {
            type: "function",
            function: {
              name: "read",
              description: "Read one admitted workspace file.",
              parameters: { type: "object", properties: { path: { type: "string" } } },
              strict: true,
            },
          },
        ],
      },
      service: "openrouter",
      openrouter: settings,
    },
    async (input, init) => {
      captured = requestCapture(input, init);
      settings.only[0] = "later-provider";
      settings.dataCollection = "allow";
      settings.allowFallbacks = true;
      return new Response(frames, { headers: { "content-type": "text/event-stream" } });
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "openrouter-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    reportedModel: "anthropic/claude-test",
    text: "Read complete.",
    reasoningDetails,
    openrouterMetadata: vendorMetadata,
    serviceTier: "default",
    usage: {
      prompt_tokens: 9,
      completion_tokens: 6,
      total_tokens: 15,
      completion_tokens_details: { reasoning_tokens: 3 },
      prompt_tokens_details: { cached_tokens: 2 },
      cost: 0.00012,
    },
  });
  expect(JSON.stringify(response)).not.toContain(selection.apiKey);
  expect(response.events).toMatchObject([
    { data: raw, payload: { openrouter_metadata: vendorMetadata } },
    { type: "done" },
  ]);
  expect(captured).toMatchObject({
    url: "https://openrouter.ai/api/v1/chat/completions",
    method: "POST",
    redirect: "manual",
    body: {
      model: selection.model,
      stream: true,
      provider: {
        only: ["anthropic", "google-vertex/us-east5"],
        data_collection: "deny",
        allow_fallbacks: false,
      },
    },
  });
  expect(captured?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(captured?.headers.get("accept")).toBe("text/event-stream");
  expect(captured?.headers.get("content-type")).toBe("application/json");
  expect(captured?.body).not.toHaveProperty("stream_options");
  const sentTools = captured?.body["tools"];
  if (!Array.isArray(sentTools)) throw new Error("OpenRouter request omitted local function tools");
  expect(object(object(sentTools[0])["function"])).not.toHaveProperty("strict");
  expect(captured?.body).not.toHaveProperty("models");
  expect(captured?.body).not.toHaveProperty("plugins");

  let unexpectedNetwork = false;
  const escapedApiKey = selection.apiKey
    .split("")
    .map((character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .join("");
  const secretMetadataRaw = raw.replace(
    '"summary":"available=1, selected=Anthropic"',
    `"summary":"${escapedApiKey}"`,
  );
  expect(secretMetadataRaw).not.toContain(selection.apiKey);
  const secretMetadata = await requestChatCompletions(
    {
      selection,
      body: requestBody,
      service: "openrouter",
      openrouter: { only: ["anthropic"], dataCollection: "deny", allowFallbacks: false },
    },
    async () =>
      new Response(`data: ${secretMetadataRaw}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      }),
  );
  expect(secretMetadata).toMatchObject({
    status: "unknown",
    events: [],
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(JSON.stringify(secretMetadata)).not.toContain(selection.apiKey);

  await expect(
    requestChatCompletions({ selection, body: requestBody, service: "openrouter" }, async () => {
      unexpectedNetwork = true;
      throw new Error("missing OpenRouter choices reached the network");
    }),
  ).rejects.toThrow("OpenRouter routing choices must be a plain object");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: requestBody,
        service: "openrouter",
        openrouter: { only: [], dataCollection: "deny", allowFallbacks: false },
      },
      async () => {
        unexpectedNetwork = true;
        throw new Error("malformed OpenRouter choices reached the network");
      },
    ),
  ).rejects.toThrow("OpenRouter only must be a non-empty provider-slug list");
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "anthropic/claude-test:online" },
        body: requestBody,
        service: "openrouter",
        openrouter: {
          only: ["anthropic"],
          dataCollection: "deny",
          allowFallbacks: false,
        },
      },
      async () => {
        unexpectedNetwork = true;
        throw new Error("OpenRouter online web-search variant reached the network");
      },
    ),
  ).rejects.toThrow("OpenRouter online model variants are unsupported");
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "openrouter/auto" },
        body: requestBody,
        service: "openrouter",
        openrouter: {
          only: ["anthropic"],
          dataCollection: "deny",
          allowFallbacks: false,
        },
      },
      async () => {
        unexpectedNetwork = true;
        throw new Error("router model alias reached the network");
      },
    ),
  ).rejects.toThrow("OpenRouter router model aliases are unsupported");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: { messages: requestBody.messages, models: ["anthropic/claude-test"] },
        service: "openrouter",
        openrouter: {
          only: ["anthropic"],
          dataCollection: "deny",
          allowFallbacks: false,
        },
      },
      async () => {
        unexpectedNetwork = true;
        throw new Error("unsupported OpenRouter model fallback reached the network");
      },
    ),
  ).rejects.toThrow("chat completions supports only selected text messages and function tools");
  expect(unexpectedNetwork).toBe(false);
});

it("Venice JSON preserves explicit prompt choice and fixed origin", async () => {
  const requests: ReturnType<typeof requestCapture>[] = [];
  const rawResponse = (includeSystemPrompt: boolean, reasoningContent: unknown = null) =>
    JSON.stringify({
      id: "venice-completion-17",
      object: "chat.completion",
      created: 1_800_000_017,
      model: selection.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "Synthetic Venice text.",
            reasoning_content: reasoningContent,
          },
          finish_reason: "stop",
          stop_reason: null,
        },
      ],
      usage: {
        prompt_tokens: 8,
        completion_tokens: 4,
        total_tokens: 12,
        prompt_tokens_details: null,
        completion_tokens_details: null,
      },
      cost: { diem: 0, usd: 0 },
      prompt_logprobs: null,
      venice_parameters: { include_venice_system_prompt: includeSystemPrompt },
    });

  for (const includeSystemPrompt of [true, false]) {
    const response = await requestChatCompletions(
      {
        selection,
        body: requestBody,
        service: "venice",
        venice: { includeSystemPrompt },
      },
      async (input, init) => {
        requests.push(requestCapture(input, init));
        return new Response(rawResponse(includeSystemPrompt), {
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      },
    );
    expect(response).toMatchObject({
      status: "completed",
      provider: "venice-chat-completions",
      accountId: selection.accountId,
      model: selection.model,
      text: "Synthetic Venice text.",
      usage: {
        prompt_tokens: 8,
        completion_tokens: 4,
        total_tokens: 12,
        prompt_tokens_details: null,
        completion_tokens_details: null,
      },
      events: [
        {
          type: "completion-json",
          payload: {
            cost: { diem: 0, usd: 0 },
            prompt_logprobs: null,
            venice_parameters: { include_venice_system_prompt: includeSystemPrompt },
          },
        },
      ],
    });
  }

  expect(requests).toHaveLength(2);
  expect(
    requests.map(({ url, method, redirect, headers, body }) => ({
      url,
      method,
      redirect,
      authorization: headers.get("authorization"),
      accept: headers.get("accept"),
      contentType: headers.get("content-type"),
      model: body["model"],
      stream: body["stream"],
      systemPrompt: object(body["venice_parameters"])["include_venice_system_prompt"],
      webSearch: object(body["venice_parameters"])["enable_web_search"],
      webScraping: object(body["venice_parameters"])["enable_web_scraping"],
      webCitations: object(body["venice_parameters"])["enable_web_citations"],
      xSearch: object(body["venice_parameters"])["enable_x_search"],
    })),
  ).toEqual(
    [true, false].map((includeSystemPrompt) => ({
      url: "https://api.venice.ai/api/v1/chat/completions",
      method: "POST",
      redirect: "manual",
      authorization: `Bearer ${selection.apiKey}`,
      accept: "application/json",
      contentType: "application/json",
      model: selection.model,
      stream: false,
      systemPrompt: includeSystemPrompt,
      webSearch: "off",
      webScraping: false,
      webCitations: false,
      xSearch: false,
    })),
  );
  expect(requests[0]?.body).not.toHaveProperty("stream_options");
  expect(requests[1]?.body).not.toHaveProperty("stream_options");

  let unexpectedNetwork = false;
  const noNetwork: typeof fetch = async () => {
    unexpectedNetwork = true;
    throw new Error("invalid Venice configuration reached the network");
  };
  await expect(
    requestChatCompletions({ selection, body: requestBody, service: "venice" }, noNetwork),
  ).rejects.toThrow("Venice requires an explicit system-prompt choice");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: requestBody,
        service: "venice",
        venice: { includeSystemPrompt: "yes" } as unknown as {
          readonly includeSystemPrompt: boolean;
        },
      },
      noNetwork,
    ),
  ).rejects.toThrow("Venice system-prompt choice must be an explicit boolean");
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "default" },
        body: requestBody,
        service: "venice",
        venice: { includeSystemPrompt: false },
      },
      noNetwork,
    ),
  ).rejects.toThrow("Venice requires an explicit model without feature suffixes");
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: `${selection.model}:include_venice_system_prompt=false` },
        body: requestBody,
        service: "venice",
        venice: { includeSystemPrompt: true },
      },
      noNetwork,
    ),
  ).rejects.toThrow("Venice requires an explicit model without feature suffixes");
  expect(unexpectedNetwork).toBe(false);

  const unsupportedReasoning = await requestChatCompletions(
    {
      selection,
      body: requestBody,
      service: "venice",
      venice: { includeSystemPrompt: false },
    },
    async () =>
      new Response(rawResponse(false, "synthetic non-null reasoning"), {
        headers: { "content-type": "application/json" },
      }),
  );
  expect(unsupportedReasoning).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-reasoning-content" },
    toolCalls: [],
  });

  const secretResponse = rawResponse(false).replace(
    '"include_venice_system_prompt":false',
    `"include_venice_system_prompt":"${selection.apiKey}"`,
  );
  const protectedMetadata = await requestChatCompletions(
    {
      selection,
      body: requestBody,
      service: "venice",
      venice: { includeSystemPrompt: false },
    },
    async () => new Response(secretResponse, { headers: { "content-type": "application/json" } }),
  );
  expect(protectedMetadata).toMatchObject({
    status: "unknown",
    events: [],
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(JSON.stringify(protectedMetadata)).not.toContain(selection.apiKey);
});

it("CoreWeave JSON binds explicit project and selected origin", async () => {
  let unexpectedNetwork = false;
  const noNetwork: typeof fetch = async () => {
    unexpectedNetwork = true;
    throw new Error("invalid CoreWeave settings reached the network");
  };
  await expect(
    requestChatCompletions({ selection, body: requestBody, service: "coreweave" }, noNetwork),
  ).rejects.toThrow("CoreWeave requires an explicit team and project");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: requestBody,
        service: "coreweave",
        coreweave: { team: "team/other", project: "project-17" },
      },
      noNetwork,
    ),
  ).rejects.toThrow("CoreWeave team and project must be unambiguous header segments");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: requestBody,
        service: "coreweave",
        coreweave: { team: "team-17", project: "project-17\r\nX-Injected: yes" },
      },
      noNetwork,
    ),
  ).rejects.toThrow("CoreWeave project must be a non-empty bounded string");
  expect(unexpectedNetwork).toBe(false);

  const requests: ReturnType<typeof requestCapture>[] = [];
  const raw = JSON.stringify({
    id: "coreweave-completion-17",
    object: "chat.completion",
    created: 1_800_000_017,
    model: selection.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "The selected response is complete." },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
  });
  const response = await requestChatCompletions(
    {
      selection,
      body: requestBody,
      service: "coreweave",
      coreweave: { team: "team-17", project: "project_17" },
    },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return new Response(raw, {
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    },
  );

  expect(response).toMatchObject({
    status: "completed",
    provider: "coreweave-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: "The selected response is complete.",
    usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    url: "https://api.inference.wandb.ai/v1/chat/completions",
    method: "POST",
    redirect: "manual",
  });
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.headers.get("accept")).toBe("application/json");
  expect(requests[0]?.headers.get("openai-project")).toBe("team-17/project_17");
  expect(requests[0]?.body).toMatchObject({
    model: selection.model,
    stream: false,
    messages: requestBody.messages,
    tools: requestBody.tools,
  });
  expect(requests[0]?.body).not.toHaveProperty("stream_options");
  expect(JSON.stringify(requests[0]?.body)).not.toContain(selection.apiKey);
});

it("Novita JSON preserves selected text-only destination", async () => {
  let unexpectedNetwork = false;
  const noNetwork: typeof fetch = async () => {
    unexpectedNetwork = true;
    throw new Error("unsupported Novita request reached fetch");
  };
  await expect(
    requestChatCompletions({ selection, body: requestBody, service: "novita", novita }, noNetwork),
  ).rejects.toThrow("Novita text-only requests do not support function tools");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: { messages: requestBody.messages },
        service: "novita",
        novita,
        thinking: { enabled: true, effort: "high" },
      },
      noNetwork,
    ),
  ).rejects.toThrow("Novita reasoning controls are unsupported");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: {
          messages: [
            { role: "user", content: "Continue." },
            {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "previous-tool-call",
                  type: "function",
                  function: { name: "read", arguments: "{}" },
                },
              ],
            },
          ],
        },
        service: "novita",
        novita,
      },
      noNetwork,
    ),
  ).rejects.toThrow("chat completions supports only text messages and function-tool history");
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, apiKey: "" },
        body: { messages: requestBody.messages },
        service: "novita",
        novita,
      },
      noNetwork,
    ),
  ).rejects.toThrow("API key must be a non-empty bounded string");
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "" },
        body: { messages: requestBody.messages },
        service: "novita",
        novita,
      },
      noNetwork,
    ),
  ).rejects.toThrow("model must be a non-empty bounded string");
  await expect(
    requestChatCompletions(
      { selection, body: { messages: requestBody.messages }, service: "novita" },
      noNetwork,
    ),
  ).rejects.toThrow("Novita requires an explicit maximum output token limit");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: { messages: requestBody.messages },
        service: "novita",
        novita: { maxOutputTokens: 0 },
      },
      noNetwork,
    ),
  ).rejects.toThrow("Novita maxOutputTokens must be a positive safe integer");
  await expect(
    requestChatCompletions(
      {
        selection,
        body: { messages: requestBody.messages },
        service: "openai",
        novita,
      },
      noNetwork,
    ),
  ).rejects.toThrow("Novita output token settings require the Novita service");
  expect(unexpectedNetwork).toBe(false);

  const requests: ReturnType<typeof requestCapture>[] = [];
  const response = await requestChatCompletions(
    { selection, body: { messages: requestBody.messages }, service: "novita", novita },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return new Response(
        JSON.stringify({
          id: "novita-completion-17",
          object: "chat.completion",
          created: 1_800_000_017,
          model: selection.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Synthetic Novita text." },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
        }),
        { headers: { "content-type": "application/json; charset=utf-8" } },
      );
    },
  );
  expect(response).toMatchObject({
    status: "completed",
    provider: "novita-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: "Synthetic Novita text.",
    usage: { prompt_tokens: 8, completion_tokens: 5, total_tokens: 13 },
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    url: "https://api.novita.ai/openai/v1/chat/completions",
    method: "POST",
    redirect: "manual",
  });
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.headers.get("accept")).toBe("application/json");
  expect(requests[0]?.body).toEqual({
    messages: requestBody.messages,
    model: selection.model,
    stream: false,
    max_tokens: novita.maxOutputTokens,
  });
  expect(JSON.stringify(requests[0]?.body)).not.toContain(selection.apiKey);

  const reasoning = await requestChatCompletions(
    { selection, body: { messages: requestBody.messages }, service: "novita", novita },
    async () =>
      novitaCompletion({
        role: "assistant",
        content: "Text control remains supported.",
        reasoning_content: "Unsupported reasoning must be refused.",
      }),
  );
  expect(reasoning).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-completion-message" },
    toolCalls: [],
  });

  const reflectedCredential = await requestChatCompletions(
    { selection, body: { messages: requestBody.messages }, service: "novita", novita },
    async () => novitaCompletion({ role: "assistant", content: `Reflected ${selection.apiKey}` }),
  );
  expect(reflectedCredential).toMatchObject({
    status: "unknown",
    events: [],
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(JSON.stringify(reflectedCredential)).not.toContain(selection.apiKey);

  const malformed = await requestChatCompletions(
    { selection, body: { messages: requestBody.messages }, service: "novita", novita },
    async () => new Response("{", { headers: { "content-type": "application/json" } }),
  );
  expect(malformed).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "malformed-completion-json" },
  });

  const incomplete = await requestChatCompletions(
    { selection, body: { messages: requestBody.messages }, service: "novita", novita },
    async () =>
      new Response(
        JSON.stringify({
          id: "novita-length-completion",
          object: "chat.completion",
          created: 1_800_000_018,
          model: selection.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Partial." },
              finish_reason: "length",
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      ),
  );
  expect(incomplete).toMatchObject({
    status: "incomplete",
    error: { kind: "provider-incomplete", reason: "length" },
  });

  const redirected = await requestChatCompletions(
    { selection, body: { messages: requestBody.messages }, service: "novita", novita },
    async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } });
    },
  );
  expect(redirected).toMatchObject({ status: "rejected", error: { kind: "redirect" } });
});

it("Moonshot preserves explicit model controls, tool deltas, and cache usage", async () => {
  const requests: ReturnType<typeof requestCapture>[] = [];
  const kimi3 = await requestChatCompletions(
    {
      selection: { ...selection, model: "kimi-k3" },
      body: requestBody,
      service: "moonshot",
      moonshot: {
        reasoningEffort: "low",
        maxCompletionTokens: 32_768,
        responseMode: "sse",
        cacheWriteTtl: "1h",
      },
    },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return streamResponse(
        [
          event({
            ...chunk(
              {
                index: 0,
                delta: {
                  role: "assistant",
                  reasoning_content: "Choose the permitted read tool.",
                  tool_calls: [
                    {
                      index: 0,
                      id: "kimi-read-call",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: '{"path":"allowed/notes.txt"}',
                      },
                    },
                  ],
                },
                finish_reason: "tool_calls",
              },
              "kimi-k3-tools",
            ),
            usage: {
              prompt_tokens: 20,
              completion_tokens: 10,
              total_tokens: 30,
              cached_tokens: 4,
              prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: 8 },
            },
          }),
          "data: [DONE]\n\n",
        ].join(""),
      );
    },
  );

  expect(kimi3).toMatchObject({
    status: "completed",
    provider: "moonshot-chat-completions",
    reasoningContent: "Choose the permitted read tool.",
    toolCalls: [{ callId: "kimi-read-call", name: "read" }],
    usage: {
      prompt_tokens_details: { cached_tokens: 4, cache_write_tokens: 8 },
    },
  });
  expect(requests[0]).toMatchObject({
    url: "https://api.moonshot.ai/v1/chat/completions",
    method: "POST",
    redirect: "manual",
    body: {
      model: "kimi-k3",
      stream: true,
      reasoning_effort: "low",
      max_completion_tokens: 32_768,
      prompt_cache_options: { mode: "implicit", ttl: "1h" },
      stream_options: { include_usage: true },
    },
  });
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${selection.apiKey}`);
  expect(requests[0]?.headers.get("accept")).toBe("text/event-stream");
  expect(requests[0]?.body).not.toHaveProperty("max_tokens");
  expect(JSON.stringify(requests[0]?.body)).not.toContain(selection.apiKey);

  const kimi26 = await requestChatCompletions(
    {
      selection: { ...selection, model: "kimi-k2.6" },
      body: { messages: [{ role: "user", content: "Answer without reasoning." }] },
      service: "moonshot",
      moonshot: {
        thinking: { type: "disabled", keep: null },
        maxCompletionTokens: 4_096,
        responseMode: "json",
        cacheWriteTtl: "5m",
      },
    },
    async (input, init) => {
      requests.push(requestCapture(input, init));
      return new Response(
        JSON.stringify({
          id: "kimi-k26-json",
          object: "chat.completion",
          created: 1_800_000_018,
          model: "kimi-k2.6",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Reasoning is disabled." },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 9,
            completion_tokens: 5,
            total_tokens: 14,
            prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 3 },
          },
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
  );
  expect(kimi26).toMatchObject({
    status: "completed",
    text: "Reasoning is disabled.",
    usage: { prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 3 } },
  });
  expect(kimi26).not.toHaveProperty("reasoningContent");
  expect(requests[1]).toMatchObject({
    url: "https://api.moonshot.ai/v1/chat/completions",
    body: {
      model: "kimi-k2.6",
      stream: false,
      thinking: { type: "disabled", keep: null },
      max_completion_tokens: 4_096,
      prompt_cache_options: { mode: "implicit", ttl: "5m" },
    },
  });
  expect(requests[1]?.headers.get("accept")).toBe("application/json");
  expect(requests[1]?.body).not.toHaveProperty("stream_options");

  let sends = 0;
  await expect(
    requestChatCompletions(
      {
        selection: { ...selection, model: "kimi-k3-fast" },
        body: { messages: [{ role: "user", content: "Do not guess this model." }] },
        service: "moonshot",
        moonshot: {
          reasoningEffort: "high",
          maxCompletionTokens: 4_096,
          responseMode: "json",
          cacheWriteTtl: "5m",
        },
      },
      async () => {
        sends++;
        throw new Error("unsupported Moonshot model reached fetch");
      },
    ),
  ).rejects.toThrow("Moonshot model is unsupported by the documented API contract");
  expect(sends).toBe(0);
});

it("selected anonymous loopback endpoint rejects unapproved destinations", async () => {
  const localSelection = { ...selection, apiKey: "" };
  const rejectedEndpoints = [
    "http://localhost:1234/v1/chat/completions",
    "http://127.1:1234/v1/chat/completions",
    "http://127.0.0.256:1234/v1/chat/completions",
    "http://192.168.1.20:1234/v1/chat/completions",
    "http://[::2]:1234/v1/chat/completions",
    "http://user@127.0.0.1:1234/v1/chat/completions",
    "http://127.0.0.1:1234/v1/chat/completions?debug=1",
    "http://127.0.0.1:1234/v1/chat/completions#part",
    "http://127.0.0.1/v1/chat/completions",
    "http://127.0.0.1:1234",
  ];
  let sends = 0;
  for (const endpoint of rejectedEndpoints) {
    await expect(
      requestChatCompletions(
        {
          selection: localSelection,
          body: { messages: requestBody.messages },
          service: "local",
          local: { endpoint, capabilities: "functions" },
        },
        async () => {
          sends++;
          throw new Error("unapproved local target reached fetch");
        },
      ),
    ).rejects.toThrow("local endpoint must be an explicit HTTP loopback URL with a port and path");
  }
  expect(sends).toBe(0);

  const endpoint = "http://127.0.0.17:1234/v1/chat/completions";
  const requests: ReturnType<typeof requestCapture>[] = [];
  const response = await requestChatCompletions(
    {
      selection: localSelection,
      body: requestBody,
      service: "local",
      local: { endpoint, capabilities: "functions" },
    },
    async (input, init) => {
      sends++;
      requests.push(requestCapture(input, init));
      expect(init?.credentials).toBe("omit");
      return new Response(
        JSON.stringify({
          id: "local-completion-17",
          object: "chat.completion",
          created: 1_800_000_017,
          model: selection.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Local response." },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
  );
  expect(response).toMatchObject({
    status: "completed",
    provider: "local-chat-completions",
    accountId: localSelection.accountId,
    model: localSelection.model,
    text: "Local response.",
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    url: endpoint,
    method: "POST",
    redirect: "manual",
    body: { model: localSelection.model, stream: false, messages: requestBody.messages },
  });
  expect(requests[0]?.body).not.toHaveProperty("stream_options");
  expect(requests[0]?.headers.get("authorization")).toBeNull();
  expect(requests[0]?.headers.get("cookie")).toBeNull();
  expect(requests[0]?.headers.get("accept")).toBe("application/json");
  expect(requests[0]?.headers.get("content-type")).toBe("application/json");

  const ipv6Endpoint = "http://[::1]:80/v1/chat/completions";
  const capturedLocal = captureChatCompletionsOptions({
    service: "local",
    local: { endpoint: ipv6Endpoint, capabilities: "none" },
  });
  if (capturedLocal.service !== "local") {
    throw new Error("local endpoint capture returned a different service");
  }
  const recapturedLocal = captureChatCompletionsOptions({
    service: capturedLocal.service,
    local: capturedLocal.local,
  });
  if (recapturedLocal.service !== "local") {
    throw new Error("local endpoint recapture returned a different service");
  }
  expect(recapturedLocal.local.endpoint).toBe(ipv6Endpoint);

  const ipv6 = await requestChatCompletions(
    {
      selection: localSelection,
      body: { messages: requestBody.messages },
      service: recapturedLocal.service,
      local: recapturedLocal.local,
    },
    async (input) => {
      expect(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      ).toBe(ipv6Endpoint);
      return new Response(
        JSON.stringify({
          id: "local-ipv6-completion-17",
          object: "chat.completion",
          created: 1_800_000_017,
          model: selection.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "IPv6 loopback response." },
              finish_reason: "stop",
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
  );
  expect(ipv6).toMatchObject({ status: "completed", text: "IPv6 loopback response." });

  await expect(
    requestChatCompletions(
      {
        selection: { ...localSelection, apiKey: "must-not-be-used" },
        body: { messages: requestBody.messages },
        service: "local",
        local: { endpoint, capabilities: "none" },
      },
      async () => {
        sends++;
        throw new Error("local request with a credential reached fetch");
      },
    ),
  ).rejects.toThrow("local Chat Completions must not use an API key");
  expect(sends).toBe(1);

  const redirected = await requestChatCompletions(
    {
      selection: localSelection,
      body: { messages: requestBody.messages },
      service: "local",
      local: { endpoint, capabilities: "none" },
    },
    async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "https://example.test/" } });
    },
  );
  expect(redirected).toMatchObject({ status: "rejected", error: { kind: "redirect" } });
});

it("selected local response modes preserve bounded streaming and cancellation", async () => {
  const localSelection = { ...selection, apiKey: "" };
  const endpoint = "http://127.0.0.17:1234/v1/chat/completions";
  const captured: ReturnType<typeof requestCapture>[] = [];
  const defaultOptions = captureChatCompletionsOptions({
    service: "local",
    local: { endpoint, capabilities: "functions" },
  });
  if (defaultOptions.service !== "local") throw new Error("local options changed service");
  expect(defaultOptions.local.responseMode).toBe("json");

  const json = await requestChatCompletions(
    {
      selection: localSelection,
      body: requestBody,
      service: "local",
      local: { endpoint, capabilities: "functions", responseMode: "json" },
    },
    async (input, init) => {
      captured.push(requestCapture(input, init));
      expect(init?.credentials).toBe("omit");
      return new Response(
        JSON.stringify({
          id: "local-json-completion",
          object: "chat.completion",
          created: 1_800_000_323,
          model: selection.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Local JSON response." },
              finish_reason: "stop",
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
  );
  expect(json).toMatchObject({ status: "completed", text: "Local JSON response." });
  expect(captured[0]).toMatchObject({
    url: endpoint,
    redirect: "manual",
    body: { model: selection.model, stream: false },
  });
  expect(captured[0]?.headers.get("accept")).toBe("application/json");
  expect(captured[0]?.headers.get("authorization")).toBeNull();
  expect(captured[0]?.headers.get("cookie")).toBeNull();

  const progress: string[] = [];
  const sse = await requestChatCompletions(
    {
      selection: localSelection,
      body: requestBody,
      service: "local",
      local: { endpoint, capabilities: "functions", responseMode: "sse" },
      onProgress: (value) => progress.push(value),
    },
    async (input, init) => {
      captured.push(requestCapture(input, init));
      expect(init?.credentials).toBe("omit");
      return streamResponse(
        [
          event(
            chunk({
              index: 0,
              delta: { role: "assistant", content: "Local " },
              finish_reason: null,
            }),
          ),
          event(
            chunk({
              index: 0,
              delta: { content: "SSE response." },
              finish_reason: "stop",
            }),
          ),
          "data: [DONE]\n\n",
        ].join(""),
        2,
      );
    },
  );
  expect(sse).toMatchObject({ status: "completed", text: "Local SSE response." });
  expect(progress).toEqual(["Local ", "Local SSE response."]);
  expect(captured[1]).toMatchObject({
    url: endpoint,
    redirect: "manual",
    body: { model: selection.model, stream: true },
  });
  expect(captured[1]?.headers.get("accept")).toBe("text/event-stream");
  expect(captured[1]?.headers.get("authorization")).toBeNull();
  expect(captured[1]?.headers.get("cookie")).toBeNull();

  const jsonModeWithSse = await requestChatCompletions(
    {
      selection: localSelection,
      body: { messages: requestBody.messages },
      service: "local",
      local: { endpoint, capabilities: "none", responseMode: "json" },
    },
    async () => streamResponse("data: [DONE]\n\n"),
  );
  expect(jsonModeWithSse).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unexpected-content-type" },
  });

  const sseModeWithJson = await requestChatCompletions(
    {
      selection: localSelection,
      body: { messages: requestBody.messages },
      service: "local",
      local: { endpoint, capabilities: "none", responseMode: "sse" },
    },
    async () => new Response("{}", { headers: { "content-type": "application/json" } }),
  );
  expect(sseModeWithJson).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unexpected-content-type" },
  });

  const truncated = await requestChatCompletions(
    {
      selection: localSelection,
      body: { messages: requestBody.messages },
      service: "local",
      local: { endpoint, capabilities: "none", responseMode: "sse" },
    },
    async () =>
      streamResponse(
        event(
          chunk({
            index: 0,
            delta: { content: "partial only" },
            finish_reason: null,
          }),
        ),
      ),
  );
  expect(truncated).toMatchObject({
    status: "unknown",
    error: { kind: "transport", phase: "stream" },
  });

  const controller = new AbortController();
  const cancelled = await requestChatCompletions(
    {
      selection: localSelection,
      body: { messages: requestBody.messages },
      service: "local",
      local: { endpoint, capabilities: "none", responseMode: "sse" },
      signal: controller.signal,
      onProgress: () => controller.abort(),
    },
    async (_input, init) => {
      const signal = init?.signal;
      if (!signal) throw new Error("local stream request omitted its signal");
      const body = new ReadableStream<Uint8Array>({
        start(streamController) {
          streamController.enqueue(
            new TextEncoder().encode(
              event(
                chunk({
                  index: 0,
                  delta: { content: "abort after progress" },
                  finish_reason: null,
                }),
              ),
            ),
          );
          signal.addEventListener("abort", () => streamController.error(new Error("aborted")), {
            once: true,
          });
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  );
  expect(controller.signal.aborted).toBe(true);
  expect(cancelled).toMatchObject({
    status: "unknown",
    error: { kind: "cancelled", phase: "stream" },
  });
});

it("a reply of 10,000 stream events completes", async () => {
  const wire = [
    event(chunk({ index: 0, delta: { content: "a " }, finish_reason: null })).repeat(10_000),
    event(chunk({ index: 0, delta: {}, finish_reason: "stop" })),
    "data: [DONE]\r\n\r\n",
  ].join("");
  const result = await requestChatCompletions({ selection, body: requestBody }, async () =>
    streamResponse(wire, 65_536),
  );
  expect(result).toMatchObject({ status: "completed", text: "a ".repeat(10_000) });
});

async function openrouterTurn(frames: readonly string[]) {
  return requestChatCompletions(
    {
      selection,
      body: requestBody,
      service: "openrouter",
      openrouter: { only: ["anthropic"], dataCollection: "deny", allowFallbacks: false },
    },
    async () => streamResponse(frames.join(""), 64),
  );
}

const routerChunk = (delta: ControlObject, finish: string | null = null): string =>
  event(chunk({ index: 0, delta, finish_reason: finish, native_finish_reason: finish }));

it("OpenRouter shows text as it arrives and joins the reasoning blocks", async () => {
  const seen: string[] = [];
  const block = { type: "reasoning.text", format: "unknown", index: 0 };
  const result = await requestChatCompletions(
    {
      selection,
      body: requestBody,
      service: "openrouter",
      openrouter: { only: ["anthropic"], dataCollection: "deny", allowFallbacks: false },
      onProgress: (text) => void seen.push(text),
    },
    async () =>
      streamResponse(
        [
          ": OPENROUTER PROCESSING\n\n",
          routerChunk({
            role: "assistant",
            content: "",
            reasoning: "Think",
            reasoning_details: [{ ...block, text: "Think" }],
          }),
          routerChunk({
            role: "assistant",
            content: "",
            reasoning: "ing.",
            reasoning_details: [{ ...block, text: "ing." }],
          }),
          routerChunk({ role: "assistant", content: "Hel" }),
          routerChunk({ role: "assistant", content: "lo" }),
          routerChunk({ role: "assistant", content: "", reasoning: null }, "stop"),
          routerChunk({ role: "assistant", content: "" }, "stop"),
          "data: [DONE]\n\n",
        ].join(""),
        64,
      ),
  );
  expect(result).toMatchObject({
    status: "completed",
    text: "Hello",
    reasoningContent: "Thinking.",
    reasoningDetails: [{ ...block, text: "Thinking." }],
  });
  expect(seen).toContain("Hel");
});

it("OpenRouter reports an error sent in the middle of a stream", async () => {
  const result = await openrouterTurn([
    routerChunk({ role: "assistant", content: "Par" }),
    event({ error: { code: 502, message: "Upstream stopped" } }),
  ]);
  expect(result).toMatchObject({
    status: "failed",
    text: "Par",
    error: { kind: "provider", message: "Upstream stopped" },
  });
});

it("OpenRouter refuses a second choice that says something new after the finish", async () => {
  const result = await openrouterTurn([
    routerChunk({ role: "assistant", content: "Done" }, "stop"),
    routerChunk({ role: "assistant", content: "more" }, "stop"),
    "data: [DONE]\n\n",
  ]);
  expect(result).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "choice-after-finish" },
  });
});

it("a custom endpoint takes reasoning sent under both names once, with the finish repeated", async () => {
  const thought = { content: "", reasoning: "Hm.", reasoning_content: "Hm." };
  const result = await requestChatCompletions(
    {
      selection: { ...selection, apiKey: "" },
      body: { messages: requestBody.messages },
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:4000/v1/chat/completions",
        capabilities: "none",
        responseMode: "sse",
      },
    },
    async () =>
      streamResponse(
        [
          event(chunk({ index: 0, delta: thought, finish_reason: null })),
          event(chunk({ index: 0, delta: { content: "Hi" }, finish_reason: "stop" })),
          event(chunk({ index: 0, delta: { content: "" }, finish_reason: "stop" })),
          "data: [DONE]\n\n",
        ].join(""),
        64,
      ),
  );
  expect(result).toMatchObject({ status: "completed", text: "Hi", reasoningContent: "Hm." });
});

it("OpenRouter keeps a reply whose reasoning blocks have null fields, shared indexes or new ids", async () => {
  const text = { type: "reasoning.text", format: null, index: 0 };
  const secret = { type: "reasoning.encrypted", format: "x", index: 0 };
  const result = await openrouterTurn([
    routerChunk({ role: "assistant", reasoning_details: [{ ...text, id: "a", text: "One" }] }),
    routerChunk({
      role: "assistant",
      reasoning_details: [{ ...text, text: null, signature: "s" }],
    }),
    routerChunk({ role: "assistant", reasoning_details: [{ ...text, id: "b", text: "Two" }] }),
    routerChunk({ role: "assistant", reasoning_details: [{ ...secret, id: "c", data: "AA" }] }),
    routerChunk({ role: "assistant", reasoning_details: [{ ...secret, data: "BB" }] }),
    routerChunk({ role: "assistant", reasoning_details: [{ type: "reasoning.other", index: 0 }] }),
    routerChunk({ role: "assistant", content: "Done" }, "stop"),
    "data: [DONE]\n\n",
  ]);
  expect(result).toMatchObject({ status: "completed", text: "Done" });
  expect(result.reasoningDetails).toEqual([
    { ...text, id: "a", text: "One", signature: "s", index: 0 },
    { ...text, id: "b", text: "Two", index: 1 },
    { ...secret, id: "c", data: "AA", index: 2 },
    { ...secret, data: "BB", index: 3 },
  ]);
});

it("a custom endpoint may send null fields, unknown delta fields and events without choices", async () => {
  const bare = (choices: ControlObject[]) =>
    event({ id: "completion-1", choices, error: null, usage: null });
  const result = await requestChatCompletions(
    {
      selection: { ...selection, apiKey: "" },
      body: { messages: requestBody.messages },
      service: "local",
      local: {
        endpoint: "http://127.0.0.1:4000/v1/chat/completions",
        capabilities: "none",
        responseMode: "sse",
      },
    },
    async () =>
      streamResponse(
        [
          bare([]),
          bare([
            {
              index: 0,
              delta: { role: null, refusal: null, tool_calls: null, function_call: null, x: 1 },
              finish_reason: null,
            },
          ]),
          bare([{ index: 0, delta: { content: "Hi" }, finish_reason: "stop" }]),
          "data: [DONE]\n\n",
        ].join(""),
        64,
      ),
  );
  expect(result).toMatchObject({ status: "completed", text: "Hi" });
});

it.each([
  ["no completion id and an empty object name", { id: "", object: "" }, {}],
  ["no completion id at all", { id: null }, {}],
  ["logprobs without content", {}, { logprobs: { content: null } }],
  ["an empty role", {}, {}, { role: "" }],
])(
  "a custom endpoint may send %s",
  async (_shape, chunkFields, choiceFields, opening: ControlObject = {}) => {
    const calls = { index: 0, id: "call_1", type: "function" };
    const pieces = (choice: ControlObject) =>
      event({
        ...chunk({ index: 0, finish_reason: null, ...choice, ...choiceFields }),
        ...chunkFields,
      });
    const result = await localTurn([
      pieces({ delta: { ...opening, content: "Hi" } }),
      pieces({
        delta: { tool_calls: [{ ...calls, function: { name: "read", arguments: "{" } }] },
      }),
      pieces({
        delta: { tool_calls: [{ index: 0, id: "", type: "", function: { arguments: "}" } }] },
      }),
      // The finish may come with no delta at all.
      pieces({ delta: null, finish_reason: "tool_calls" }),
      "data: [DONE]\n\n",
    ]);
    expect(result).toMatchObject({
      status: "completed",
      toolCalls: [{ callId: "call_1", name: "read", arguments: "{}" }],
    });
  },
);

it("shows paced reasoning whole before the answer and refuses a key split inside it", async () => {
  // A frozen clock: every delta after the first long one is skipped by the pace.
  const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
  try {
    const run = async (deltas: readonly ControlObject[]) => {
      const reasoning: string[] = [];
      let reasoningAtAnswer: string | undefined;
      const result = await requestChatCompletions(
        {
          selection,
          body: requestBody,
          service: "deepseek",
          thinking: { enabled: true },
          onReasoning: (text) => reasoning.push(text),
          onProgress: () => (reasoningAtAnswer ??= reasoning.at(-1)),
        },
        async () =>
          streamResponse(
            [
              ...deltas.map((delta) => event(chunk({ index: 0, delta, finish_reason: null }))),
              event(chunk({ index: 0, delta: {}, finish_reason: "stop" })),
              "data: [DONE]\r\n\r\n",
            ].join(""),
            4096,
          ),
      );
      return { result, reasoningAtAnswer };
    };
    const long = "a".repeat(20_000);

    const shown = await run([
      { role: "assistant", reasoning_content: long },
      { reasoning_content: " last words" },
      { content: "Answer." },
    ]);
    expect(shown.result.status).toBe("completed");
    expect(shown.reasoningAtAnswer).toBe(`${long} last words`);

    const reflected = await run([
      { role: "assistant", reasoning_content: long },
      { reasoning_content: selection.apiKey.slice(0, 7) },
      { reasoning_content: selection.apiKey.slice(7) },
    ]);
    expect(reflected.result).toMatchObject({
      error: { kind: "protocol", reason: "credential-reflected-in-response" },
    });
    expect(JSON.stringify(reflected.result)).not.toContain(selection.apiKey);
  } finally {
    clock.mockRestore();
  }
});
