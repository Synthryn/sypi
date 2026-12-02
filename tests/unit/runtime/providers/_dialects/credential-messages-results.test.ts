import { expect, it } from "vitest";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import { requestMessages } from "../../../../../packages/runtime/src/providers/_dialects/messages.ts";
import { messagesUsageCalls } from "../../../../../packages/runtime/src/usage/reported.ts";

const apiKey = 'synthetic-"selected-key';
const selection = { accountId: "safe-account", model: "safe-model", apiKey };
const body = { max_tokens: 32, messages: [{ role: "user", content: "hello" }] };
const start: ControlObject = {
  type: "message_start",
  message: {
    type: "message",
    role: "assistant",
    id: "safe-message",
    model: "safe-model",
    content: [],
    usage: { input_tokens: 7, cache_read_input_tokens: 2, cache_creation_input_tokens: 3 },
    provenance: { source: "safe-source" },
  },
};
const finish: ControlObject[] = [
  {
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 4 },
  },
  { type: "message_stop" },
];
function wire(events: readonly ControlObject[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}
function fragmented(type: "thinking" | "tool_use", escaped: boolean): ControlObject[] {
  const value = escaped ? JSON.stringify(apiKey).slice(1, -1) : apiKey;
  const fragments = [value.slice(0, 10), value.slice(10)];
  return [
    {
      type: "content_block_start",
      index: 0,
      content_block:
        type === "thinking"
          ? { type, thinking: "", signature: "safe-signature" }
          : { type, id: "safe-call", name: "read", input: {} },
    },
    ...fragments.map(
      (fragment, index): ControlObject => ({
        type: "content_block_delta",
        index: 0,
        delta:
          type === "thinking"
            ? { type: "thinking_delta", thinking: fragment }
            : {
                type: "input_json_delta",
                partial_json:
                  (index === 0 ? '{"path":"' : "") + fragment + (index === 1 ? '"}' : ""),
              },
      }),
    ),
    { type: "content_block_stop", index: 0 },
  ];
}
function safeBlocks(): ControlObject[] {
  return [
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "safe answer" } },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: {
        type: "thinking",
        thinking: "safe thought",
        signature: "safe-signature",
        opaque: { retained: true },
      },
    },
    { type: "content_block_stop", index: 1 },
  ];
}
function response(
  events: readonly ControlObject[],
  ending: "eof" | "transport" | "abort" = "eof",
  controller?: AbortController,
): Response {
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(stream) {
        if (!sent) {
          sent = true;
          stream.enqueue(new TextEncoder().encode(wire(events)));
          return;
        }
        if (ending === "eof") stream.close();
        else {
          if (ending === "abort") controller?.abort();
          stream.error(new Error("synthetic stream failure"));
        }
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

it("Messages refuses assembled literal and escaped thinking and decoded tool credentials", async () => {
  for (const type of ["thinking", "tool_use"] as const) {
    for (const escaped of [false, true]) {
      const result = await requestMessages({ selection, body }, async () =>
        response([start, ...fragmented(type, escaped), ...finish]),
      );
      expect(result).toMatchObject({
        status: "unknown",
        error: { kind: "protocol", reason: "credential-reflected-in-response" },
      });
      expect(result.toolCalls).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(apiKey);
      expect(JSON.stringify(result)).not.toContain(JSON.stringify(apiKey).slice(1, -1));
      expect(result.events.filter((event) => event.type.startsWith("content_block_"))).toEqual([]);
    }
  }
});

it("Messages failure projections retain safe native parts and counts without unfinished fragments", async () => {
  for (const ending of ["eof", "transport", "abort", "malformed", "provider"] as const) {
    const controller = new AbortController();
    const events: ControlObject[] = [
      start,
      ...safeBlocks(),
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "unfinished", name: "read", input: {} },
      },
      {
        type: "content_block_delta",
        index: 2,
        delta: { type: "input_json_delta", partial_json: '{"path":"synthetic-' },
      },
    ];
    if (ending === "malformed") events.push({ type: "content_block_stop", index: 2 });
    if (ending === "provider")
      events.push({ type: "error", error: { type: "overloaded_error", message: "safe failure" } });
    const result = await requestMessages({ selection, body, signal: controller.signal }, async () =>
      response(events, ending === "transport" || ending === "abort" ? ending : "eof", controller),
    );
    expect(result.status).toBe(ending === "provider" ? "failed" : "unknown");
    expect(result.text).toBe("safe answer");
    expect(result.toolCalls).toEqual([]);
    expect(result.message?.["content"]).toEqual([
      { type: "text", text: "safe answer" },
      {
        type: "thinking",
        thinking: "safe thought",
        signature: "safe-signature",
        opaque: { retained: true },
      },
    ]);
    expect(result.message?.["provenance"]).toEqual({ source: "safe-source" });
    expect(JSON.stringify(result)).not.toContain("unfinished");
    expect(JSON.stringify(result)).not.toContain("partial_json");
    expect(messagesUsageCalls([result])).toEqual([
      {
        request: 1,
        provider: "messages",
        inputTokens: 7,
        outputTokens: null,
        cacheCreationInputTokens: 3,
        cacheReadInputTokens: 2,
      },
    ]);
  }
});

it("Messages preserves benign completed native tools signatures provenance and usage", async () => {
  const events: ControlObject[] = [
    start,
    ...safeBlocks(),
    {
      type: "content_block_start",
      index: 2,
      content_block: { type: "tool_use", id: "safe-call", name: "read", input: {}, opaque: 9 },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: '{"path":"safe/' },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: 'notes.txt"}' },
    },
    { type: "content_block_stop", index: 2 },
    ...finish,
  ];
  const result = await requestMessages({ selection, body }, async () => response(events));
  expect(result.status).toBe("completed");
  expect(result.toolCalls).toEqual([
    { index: 2, id: "safe-call", name: "read", input: { path: "safe/notes.txt" } },
  ]);
  expect(result.message?.["content"]).toEqual([
    { type: "text", text: "safe answer" },
    {
      type: "thinking",
      thinking: "safe thought",
      signature: "safe-signature",
      opaque: { retained: true },
    },
    {
      type: "tool_use",
      id: "safe-call",
      name: "read",
      input: { path: "safe/notes.txt" },
      opaque: 9,
    },
  ]);
  expect(result.events).toHaveLength(events.length);
  expect(result.message?.["provenance"]).toEqual({ source: "safe-source" });
  expect(messagesUsageCalls([result])[0]).toMatchObject({
    inputTokens: 7,
    outputTokens: 4,
    cacheReadInputTokens: 2,
    cacheCreationInputTokens: 3,
  });
});

it("Messages checks decoded tool strings after JSON unicode escapes are assembled", async () => {
  const result = await requestMessages({ selection, body }, async () =>
    response([
      start,
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "safe-call", name: "read", input: {} },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '{"path":"synthetic-\\u0022' },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: 'selected-key"}' },
      },
      { type: "content_block_stop", index: 0 },
      ...finish,
    ]),
  );
  expect(result).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(result.toolCalls).toEqual([]);
  expect(result.message?.["content"]).toEqual([]);
  expect(result.events.map((event) => event.type)).toEqual(["message_start"]);
});

it("Messages failure projection removes contaminated visible text and withholds unfinished credential prefixes", async () => {
  for (const completeKey of [true, false]) {
    const result = await requestMessages({ selection, body }, async () =>
      response([
        start,
        ...safeBlocks(),
        { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
        {
          type: "content_block_delta",
          index: 2,
          delta: { type: "text_delta", text: "synthetic-" },
        },
        ...(completeKey
          ? [
              {
                type: "content_block_delta",
                index: 2,
                delta: { type: "text_delta", text: '"selected-key' },
              },
            ]
          : []),
      ]),
    );
    expect(result.status).toBe("unknown");
    expect(result.text).toBe("safe answer");
    expect(JSON.stringify(result)).not.toContain("synthetic-");
    expect(result.message?.["content"]).toEqual([
      { type: "text", text: "safe answer" },
      {
        type: "thinking",
        thinking: "safe thought",
        signature: "safe-signature",
        opaque: { retained: true },
      },
      ...(completeKey ? [] : [{ type: "text", text: "" }]),
    ]);
  }
});

it("Messages EOF failures retain reported output counts without inventing missing usage", async () => {
  const result = await requestMessages({ selection, body }, async () =>
    response([
      start,
      ...safeBlocks(),
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 4 },
      },
    ]),
  );
  expect(result).toMatchObject({
    status: "unknown",
    error: { kind: "transport", reason: "message-stop-missing" },
  });
  expect(messagesUsageCalls([result])).toEqual([
    {
      request: 1,
      provider: "messages",
      inputTokens: 7,
      outputTokens: 4,
      cacheCreationInputTokens: 3,
      cacheReadInputTokens: 2,
    },
  ]);
  const empty = await requestMessages({ selection, body }, async () => response([]));
  expect(empty.status).toBe("unknown");
  expect(empty.usage).toBeNull();
  expect(messagesUsageCalls([empty])).toEqual([
    {
      request: 1,
      provider: "messages",
      inputTokens: null,
      outputTokens: null,
      cacheCreationInputTokens: null,
      cacheReadInputTokens: null,
    },
  ]);
});

it("Messages failures preserve stopped signed thinking and omit unfinished trimmed thinking", async () => {
  for (const thinking of ["let us discuss", "safe thought synthetic-"]) {
    for (const stopped of [true, false]) {
      const native = {
        type: "thinking",
        thinking,
        signature: "original-signature",
        opaque: { retained: true },
      };
      const result = await requestMessages({ selection, body }, async () =>
        response([
          start,
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "safe answer" },
          },
          { type: "content_block_stop", index: 0 },
          { type: "content_block_start", index: 1, content_block: native },
          ...(stopped ? [{ type: "content_block_stop", index: 1 }] : []),
          { type: "error", error: { type: "overloaded_error", message: "safe failure" } },
        ]),
      );
      expect(result.status).toBe("failed");
      expect(result.text).toBe("safe answer");
      expect(result.message?.["content"]).toEqual([
        { type: "text", text: "safe answer" },
        ...(stopped ? [native] : []),
      ]);
      expect(result.message?.["provenance"]).toEqual({ source: "safe-source" });
      expect(JSON.stringify(result).includes("original-signature")).toBe(stopped);
    }
  }
});
