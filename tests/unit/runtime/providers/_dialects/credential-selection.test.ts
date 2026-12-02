import { expect, it } from "vitest";
import { requestChatCompletions } from "../../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import { requestResponses } from "../../../../../packages/runtime/src/providers/_dialects/responses.ts";
import { requestMessages } from "../../../../../packages/runtime/src/providers/_dialects/messages.ts";
import { requestGenerateContent } from "../../../../../packages/runtime/src/providers/_dialects/generate-content.ts";

const selection = {
  accountId: "synthetic-account",
  apiKey: 'synthetic-"selected\\key',
  model: "synthetic-model",
};
const chatBody = { messages: [{ role: "user", content: "Hello" }] };

function sse(events: readonly object[], done = false): Response {
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") +
      (done ? "data: [DONE]\n\n" : ""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

const providers = [
  {
    name: "Chat Completions",
    request: (selected: typeof selection, fetcher: typeof fetch) =>
      requestChatCompletions({ selection: selected, body: chatBody }, fetcher),
    response: () =>
      sse(
        [
          {
            id: "safe-completion",
            object: "chat.completion.chunk",
            model: "reported-model",
            choices: [{ index: 0, delta: { content: "Safe answer" }, finish_reason: "stop" }],
          },
        ],
        true,
      ),
  },
  {
    name: "Responses",
    request: (selected: typeof selection, fetcher: typeof fetch) =>
      requestResponses({ selection: selected, body: { input: "Hello" } }, fetcher),
    response: () =>
      sse([
        {
          type: "response.completed",
          response: { id: "safe-response", status: "completed", output: [] },
        },
      ]),
  },
  {
    name: "Messages",
    request: (selected: typeof selection, fetcher: typeof fetch) =>
      requestMessages({ selection: selected, body: { ...chatBody, max_tokens: 32 } }, fetcher),
    response: () =>
      sse([
        {
          type: "message_start",
          message: {
            id: "safe-message",
            type: "message",
            role: "assistant",
            model: "reported-model",
            content: [],
            usage: { input_tokens: 1 },
          },
        },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 0 },
        },
        { type: "message_stop" },
      ]),
  },
  {
    name: "GenerateContent",
    request: (selected: typeof selection, fetcher: typeof fetch) =>
      requestGenerateContent(
        { selection: selected, body: { contents: [{ role: "user", parts: [{ text: "Hello" }] }] } },
        fetcher,
      ),
    response: () =>
      sse([
        {
          candidates: [
            {
              index: 0,
              content: { role: "model", parts: [{ text: "Safe answer" }] },
              finishReason: "STOP",
            },
          ],
        },
      ]),
  },
] as const;

it.each(providers)(
  "$name refuses credential-bearing identities before transport",
  async (provider) => {
    for (const apiKey of ["synthetic-selected-key", selection.apiKey]) {
      for (const identity of [apiKey, JSON.stringify(apiKey).slice(1, -1)]) {
        for (const field of ["accountId", "model"] as const) {
          let calls = 0;
          const selected = { ...selection, apiKey, [field]: `selected-${identity}` };
          const message =
            provider.name === "GenerateContent" && field === "model" && apiKey === selection.apiKey
              ? "model must be a single safe model identifier"
              : "provider identity must not contain the API key";
          await expect(
            provider.request(selected, async () => {
              calls++;
              return provider.response();
            }),
          ).rejects.toEqual(new TypeError(message));
          expect(calls).toBe(0);
        }
      }
    }
  },
);

it.each(providers)(
  "$name permits safe identities sharing only a credential prefix",
  async (provider) => {
    const selected = { ...selection, accountId: "synthetic-account", model: "synthetic-model" };
    let calls = 0;
    const result = await provider.request(selected, async (url, init) => {
      calls++;
      const address = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      expect(address).not.toContain(selected.apiKey);
      expect(address).not.toContain(JSON.stringify(selected.apiKey).slice(1, -1));
      const body = init?.body;
      if (typeof body !== "string") throw new TypeError("request body must be a string");
      expect(body).not.toContain(selected.apiKey);
      expect(body).not.toContain(JSON.stringify(selected.apiKey).slice(1, -1));
      expect(body).not.toContain(
        JSON.stringify(JSON.stringify(selected.apiKey).slice(1, -1)).slice(1, -1),
      );
      const headers = new Headers(init?.headers);
      const header =
        provider.name === "Messages"
          ? "x-api-key"
          : provider.name === "GenerateContent"
            ? "x-goog-api-key"
            : "authorization";
      expect(headers.get(header)).toBe(
        header === "authorization" ? `Bearer ${selected.apiKey}` : selected.apiKey,
      );
      return provider.response();
    });
    expect(calls).toBe(1);
    expect(result).toMatchObject({
      status: "completed",
      accountId: selected.accountId,
      model: selected.model,
    });
    expect(JSON.stringify(result)).not.toContain(JSON.stringify(selected.apiKey).slice(1, -1));
    expect(JSON.stringify(result)).not.toContain(
      JSON.stringify(JSON.stringify(selected.apiKey).slice(1, -1)).slice(1, -1),
    );
  },
);

it("anonymous local Chat Completions still permits normal selection without authentication", async () => {
  let calls = 0;
  const selected = { ...selection, apiKey: "" };
  const result = await requestChatCompletions(
    {
      selection: selected,
      service: "local",
      local: { endpoint: "http://127.0.0.1:11434/v1/chat/completions", capabilities: "none" },
      body: chatBody,
    },
    async (_url, init) => {
      calls++;
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      return new Response(
        JSON.stringify({
          id: "safe-local-completion",
          object: "chat.completion",
          created: 1,
          model: selected.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Safe answer" },
              finish_reason: "stop",
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
  );
  expect(calls).toBe(1);
  expect(result).toMatchObject({
    status: "completed",
    accountId: selected.accountId,
    model: selected.model,
    text: "Safe answer",
  });
});
