import { expect, it } from "vitest";
import type {
  ControlObject,
  ControlValue,
} from "../../../../../packages/protocol/src/session-contract.ts";
import { requestChatCompletions } from "../../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";

const selection = { accountId: "account", apiKey: 'synthetic-"selected\\key', model: "model" };
const body: ControlObject = { messages: [{ role: "user", content: "Read the note." }] };
const usage = { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 };
function chunk(delta: ControlObject, finish: string | null): Record<string, ControlValue> {
  return {
    id: "response",
    object: "chat.completion.chunk",
    model: "reported-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
    usage,
  };
}
function stream(events: readonly ControlObject[], id = "safe-event"): Response {
  const bytes = new TextEncoder().encode(
    events.map((event) => `id: ${id}\ndata: ${JSON.stringify(event)}\n\n`).join("") +
      "data: [DONE]\n\n",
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

it.each(["model", "event-id", "usage"] as const)(
  "Completed generic SSE refuses credential-bearing %s",
  async (field) => {
    const event = chunk({ content: "Safe answer." }, "stop");
    if (field === "model") event["model"] = selection.apiKey;
    if (field === "usage") event["usage"] = { ...usage, metadata: selection.apiKey };
    let sends = 0;
    const result = await requestChatCompletions({ selection, body }, async () => {
      sends++;
      return stream([event], field === "event-id" ? selection.apiKey : "safe-event");
    });
    expect(result).toMatchObject({
      status: "unknown",
      events: [],
      toolCalls: [],
      error: { kind: "protocol", reason: "credential-reflected-in-response" },
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(JSON.stringify(selection.apiKey).slice(1, -1));
    expect(serialized).not.toContain(
      JSON.stringify(JSON.stringify(selection.apiKey).slice(1, -1)).slice(1, -1),
    );
    expect(result.text).toBe("Safe answer.");
    expect(sends).toBe(1);
  },
);

it.each(["fingerprint", "arguments"] as const)(
  "Completed JSON refuses already escaped %s",
  async (field) => {
    const message: Record<string, ControlValue> = { role: "assistant", content: "Safe answer." };
    if (field === "arguments")
      message["tool_calls"] = [
        {
          id: "call",
          type: "function",
          function: { name: "read", arguments: JSON.stringify({ path: selection.apiKey }) },
        },
      ];
    const payload = {
      id: "response",
      object: "chat.completion",
      model: "reported-model",
      created: 17,
      choices: [
        { index: 0, message, finish_reason: field === "arguments" ? "tool_calls" : "stop" },
      ],
      usage,
      system_fingerprint:
        field === "fingerprint" ? JSON.stringify(selection.apiKey).slice(1, -1) : "safe",
    };
    const result = await requestChatCompletions(
      { selection, body, service: "siliconflow-cn" },
      async () =>
        new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } }),
    );
    expect(result).toMatchObject({
      status: "unknown",
      events: [],
      toolCalls: [],
      error: { kind: "protocol", reason: "credential-reflected-in-response" },
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(JSON.stringify(selection.apiKey).slice(1, -1));
    expect(serialized).not.toContain(
      JSON.stringify(JSON.stringify(selection.apiKey).slice(1, -1)).slice(1, -1),
    );
    expect(result.text).toBe("Safe answer.");
    expect(result.usage).toEqual(usage);
  },
);

it("Completed JSON retains benign tools, usage and provenance", async () => {
  const args = JSON.stringify({ path: "note.txt" });
  const payload = {
    id: "response",
    object: "chat.completion",
    model: "reported-model",
    system_fingerprint: "safe",
    created: 17,
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: "Safe answer.",
          tool_calls: [
            { id: "call", type: "function", function: { name: "read", arguments: args } },
          ],
        },
      },
    ],
    usage,
  };
  const result = await requestChatCompletions(
    { selection, body, service: "siliconflow-cn" },
    async () =>
      new Response(JSON.stringify(payload), { headers: { "content-type": "application/json" } }),
  );
  expect(result).toMatchObject({
    status: "completed",
    text: "Safe answer.",
    usage,
    toolCalls: [{ callId: "call", name: "read", arguments: args }],
  });
  expect(result.events[0]?.payload).toEqual(payload);
});

async function fragmentedTools(service: "openai" | "stepfun", reflected: boolean) {
  const args = JSON.stringify({ path: reflected ? selection.apiKey : "note.txt" });
  const split = Math.floor(args.length / 2);
  const result = await requestChatCompletions({ selection, body, service }, async () =>
    stream([
      chunk(
        {
          content: "Safe answer.",
          ...(service === "stepfun" ? { reasoning: "Safe reasoning." } : {}),
          tool_calls: [
            {
              index: 0,
              id: "call",
              type: "function",
              function: { name: "read", arguments: args.slice(0, split) },
            },
          ],
        },
        null,
      ),
      chunk(
        { tool_calls: [{ index: 0, function: { arguments: args.slice(split) } }] },
        "tool_calls",
      ),
    ]),
  );
  return { result, args };
}

it.each(["openai", "stepfun"] as const)(
  "Completed %s fragmented tools reject semantic credentials",
  async (service) => {
    const { result } = await fragmentedTools(service, true);
    expect(result).toMatchObject({
      status: "unknown",
      events: [],
      toolCalls: [],
      error: { kind: "protocol", reason: "credential-reflected-in-response" },
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(JSON.stringify(selection.apiKey).slice(1, -1));
    expect(serialized).not.toContain(
      JSON.stringify(JSON.stringify(selection.apiKey).slice(1, -1)).slice(1, -1),
    );
    expect(result.text).toBe("Safe answer.");
  },
);

it.each([
  { service: "openai", reasoningContent: undefined },
  { service: "stepfun", reasoningContent: "Safe reasoning." },
] as const)(
  "Completed $service fragmented tools permit safe provenance",
  async ({ service, reasoningContent }) => {
    const { result, args } = await fragmentedTools(service, false);
    expect(result).toMatchObject({
      status: "completed",
      text: "Safe answer.",
      usage,
      toolCalls: [{ callId: "call", name: "read", arguments: args }],
    });
    expect(result.events.length).toBeGreaterThan(0);
    expect(result.events[0]?.id).toBe("safe-event");
    expect(result.events[0]?.payload?.["model"]).toBe("reported-model");
    expect(result.reasoningContent).toBe(reasoningContent);
  },
);
