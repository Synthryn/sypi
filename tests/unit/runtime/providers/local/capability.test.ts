import { expect, it } from "vitest";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import { requestChatCompletions } from "../../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";

const selection = {
  accountId: "local-account-must-not-leak",
  apiKey: "",
  model: "local-text-model",
} as const;
const local = {
  endpoint: "http://127.0.0.1:11434/v1/chat/completions",
  capabilities: "none",
} as const;
const textBody = {
  messages: [{ role: "user", content: "Say hello." }],
} satisfies ControlObject;
const functionBody = {
  messages: [{ role: "user", content: "Use the function." }],
  tools: [
    {
      type: "function",
      function: {
        name: "lookup",
        description: "Look up one value.",
        parameters: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
      },
    },
  ],
} satisfies ControlObject;

function response(): Response {
  return new Response(
    JSON.stringify({
      id: "local-completion",
      object: "chat.completion",
      created: 1,
      model: selection.model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "local text response" },
          finish_reason: "stop",
        },
      ],
    }),
    { headers: { "content-type": "application/json" } },
  );
}

it("rejects unsupported local reasoning controls before transport", async () => {
  let sends = 0;
  const fetcher: typeof fetch = async () => {
    sends += 1;
    return response();
  };

  await expect(
    requestChatCompletions(
      {
        selection,
        service: "local",
        local,
        thinking: { enabled: true, effort: "high" },
        body: textBody,
      },
      fetcher,
    ),
  ).rejects.toThrow("local Chat Completions does not support reasoning controls");
  expect(sends).toBe(0);
});

it("rejects function tools with none capability before transport", async () => {
  let sends = 0;
  const fetcher: typeof fetch = async () => {
    sends += 1;
    return response();
  };

  await expect(
    requestChatCompletions({ selection, service: "local", local, body: functionBody }, fetcher),
  ).rejects.toThrow("local none capability must not send function tools");
  expect(sends).toBe(0);
});

it("sends anonymous loopback text without tools or credentials", async () => {
  const sends: Array<{
    readonly input: Parameters<typeof fetch>[0];
    readonly init: Parameters<typeof fetch>[1];
  }> = [];
  const result = await requestChatCompletions(
    { selection, service: "local", local, body: textBody },
    async (input, init) => {
      sends.push({ input, init });
      return response();
    },
  );

  expect(result.status).toBe("completed");
  expect(result.provider).toBe("local-chat-completions");
  expect(result.text).toBe("local text response");
  expect(result.toolCalls).toEqual([]);
  expect(sends).toHaveLength(1);
  const sent = sends[0];
  if (!sent) throw new Error("local text request was not captured");
  const { input, init } = sent;
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const headers = new Headers(init?.headers);
  if (typeof init?.body !== "string") throw new Error("local request body must be a JSON string");
  const body = JSON.parse(init.body) as unknown;
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("local request body must be a JSON record");
  }
  const serializedRequest = `${url}\n${JSON.stringify([...headers])}\n${JSON.stringify(body)}`;

  expect(url).toBe(local.endpoint);
  expect(Reflect.get(body, "model")).toBe(selection.model);
  expect(Reflect.get(body, "messages")).toEqual(textBody.messages);
  expect(body).not.toHaveProperty("tools");
  expect(body).not.toHaveProperty("functions");
  expect(headers.has("authorization")).toBe(false);
  expect(headers.has("cookie")).toBe(false);
  expect(headers.get("content-type")).toBe("application/json");
  expect(init.credentials).toBe("omit");
  expect(serializedRequest).not.toContain(selection.accountId);
  expect(serializedRequest).not.toContain("apiKey");
});
