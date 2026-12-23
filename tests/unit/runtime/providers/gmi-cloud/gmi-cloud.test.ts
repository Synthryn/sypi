import { expect, it } from "vitest";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import {
  captureChatCompletionsOptions,
  requestChatCompletions,
} from "../../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";

const selection = {
  accountId: "gmi-test-account",
  apiKey: "synthetic-gmi-key",
  model: "selected-gmi-model",
};
const body: ControlObject = {
  messages: [{ role: "user", content: "Read the note." }],
  tools: [
    {
      type: "function",
      function: {
        name: "read",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    },
  ],
};
function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  return "url" in input ? input.url : input.href;
}
function requestBody(requestValue: unknown): string {
  if (typeof requestValue !== "string") throw new Error("expected a string request body");
  return requestValue;
}
function chunk(delta: ControlObject, finish: string | null = null): ControlObject {
  return {
    id: "gmi-completion",
    object: "chat.completion.chunk",
    created: 1800000000,
    model: "reported-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}
function stream(events: readonly ControlObject[]): Response {
  const bytes = new TextEncoder().encode(
    events.map((value) => `data: ${JSON.stringify(value)}\n\n`).join("") + "data: [DONE]\n\n",
  );
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset === bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + 3));
        offset += Math.min(3, bytes.length - offset);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}
it("GMI selection streams text, client function calls and final usage without truncation", async () => {
  const original = JSON.stringify(body);
  const requests: { url: string; init: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (!init) throw new Error("missing request");
    requests.push({ url: requestUrl(input), init });
    return stream([
      chunk({
        role: "assistant",
        content: "Read ",
        tool_calls: [
          {
            index: 0,
            id: "read-call",
            type: "function",
            function: { name: "re", arguments: '{"path":' },
          },
        ],
      }),
      chunk(
        {
          content: "it.",
          tool_calls: [{ index: 0, function: { name: "ad", arguments: '"note.txt"}' } }],
        },
        "tool_calls",
      ),
      {
        id: "gmi-completion",
        object: "chat.completion.chunk",
        created: 1800000000,
        model: "reported-model",
        choices: [],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      },
    ]);
  };
  const result = await requestChatCompletions({ selection, service: "gmi-cloud", body }, fetcher);
  expect(result).toMatchObject({
    status: "completed",
    provider: "gmi-cloud-chat-completions",
    accountId: selection.accountId,
    model: selection.model,
    text: "Read it.",
    toolCalls: [{ callId: "read-call", name: "read", arguments: '{"path":"note.txt"}' }],
    usage: { total_tokens: 6 },
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe("https://api.gmi-serving.com/v1/chat/completions");
  expect(new Headers(requests[0]?.init.headers).get("authorization")).toBe(
    `Bearer ${selection.apiKey}`,
  );
  expect(requests[0]?.init.redirect).toBe("manual");
  expect(JSON.parse(requestBody(requests[0]?.init.body))).toEqual({
    ...body,
    model: selection.model,
    stream: true,
    stream_options: { include_usage: true },
    context_length_exceeded_behavior: "error",
  });
  expect(JSON.stringify(body)).toBe(original);
});
it("GMI refuses unsupported requests and redirect credential forwarding", async () => {
  let sends = 0;
  const fetcher: typeof fetch = async () => {
    sends++;
    return new Response(null, {
      status: 307,
      headers: { location: "https://alternate.invalid/chat" },
    });
  };
  expect(() =>
    captureChatCompletionsOptions({ service: "gmi-cloud", thinking: { enabled: true } }),
  ).toThrow("reasoning controls are unsupported");
  for (const [invalid, expectedMessage] of [
    [
      { ...body, context_length_exceeded_behavior: "truncate" },
      "chat completions supports only selected text messages and function tools",
    ],
    [
      { ...body, context_length_exceeded_behavior: "error" },
      "chat completions supports only selected text messages and function tools",
    ],
    [
      {
        messages: [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: "https://image.invalid" } }],
          },
        ],
      },
      "chat completions supports only text messages and function-tool history",
    ],
    [
      { ...body, tools: [{ type: "custom", name: "read" }] },
      "chat completions supports only function tools",
    ],
  ] satisfies [ControlObject, string][]) {
    await expect(
      requestChatCompletions({ selection, service: "gmi-cloud", body: invalid }, fetcher),
    ).rejects.toThrow(expectedMessage);
  }
  expect(sends).toBe(0);
  const redirected = await requestChatCompletions(
    { selection, service: "gmi-cloud", body },
    fetcher,
  );
  expect(redirected).toMatchObject({
    status: "rejected",
    error: { kind: "redirect", status: 307 },
  });
  expect(sends).toBe(1);
  const reasoning = await requestChatCompletions(
    { selection, service: "gmi-cloud", body },
    async () => stream([chunk({ reasoning_content: "unsupported" }, "stop")]),
  );
  expect(reasoning).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-choice-delta-field" },
  });
});
it("GMI context overflow stays failed without shortening or retrying; default stays OpenAI", async () => {
  let sends = 0;
  const original = JSON.stringify(body);
  const failed = await requestChatCompletions(
    { selection, service: "gmi-cloud", body },
    async (_input, init) => {
      sends++;
      expect(JSON.parse(requestBody(init?.body))).toMatchObject({
        context_length_exceeded_behavior: "error",
        messages: body["messages"],
      });
      return stream([
        { error: { code: "context_length_exceeded", message: "Context is too long" } },
      ]);
    },
  );
  expect(failed).toMatchObject({
    status: "failed",
    error: { kind: "provider", code: "context_length_exceeded" },
  });
  expect(sends).toBe(1);
  expect(JSON.stringify(body)).toBe(original);
  const openai = await requestChatCompletions({ selection, body }, async (input, init) => {
    expect(requestUrl(input)).toBe("https://api.openai.com/v1/chat/completions");
    expect(JSON.parse(requestBody(init?.body))).not.toHaveProperty(
      "context_length_exceeded_behavior",
    );
    return stream([chunk({ content: "OK" }, "stop")]);
  });
  // A failed expectation inside the fetcher is caught by the request; only the outcome shows it.
  expect(openai).toMatchObject({ status: "completed", text: "OK" });
});
