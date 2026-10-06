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
