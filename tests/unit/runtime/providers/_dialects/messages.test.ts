import { expect, it } from "vitest";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import { requestMessages } from "../../../../../packages/runtime/src/providers/_dialects/messages.ts";

const selection = () => ({
  accountId: "account-synthetic-1",
  apiKey: "synthetic-key-must-not-escape",
  model: "synthetic-model-1",
});

function body() {
  return {
    max_tokens: 128,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "where is it? 🌍" },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "AQID" },
          },
          { type: "future_input_block", payload: { retained: true } },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "opaque prior thought", signature: "prior-signature" },
          {
            type: "tool_use",
            id: "toolu-prior",
            name: "lookup_weather",
            input: { city: "Oslo" },
            future_block_field: { retained: "yes" },
          },
        ],
      },
    ],
    tools: [
      {
        name: "lookup_weather",
        description: "Look up synthetic weather",
        input_schema: { type: "object", properties: { city: { type: "string" } } },
      },
    ],
    thinking: { type: "enabled", budget_tokens: 64 },
    provider_opaque_request: { source: "synthetic", values: ["retained", 7] },
  };
}

function event(value: ControlObject): string {
  const type = value["type"];
  if (typeof type !== "string") throw new TypeError("synthetic event needs a type");
  return `event: ${type}\r\ndata: ${JSON.stringify(value)}\r\n\r\n`;
}

function responseFrom(
  value: string,
  options: {
    readonly chunkBytes?: number;
    readonly close?: boolean;
    readonly splitUtf8?: string;
  } = {},
): { readonly response: Response; readonly cancelled: () => boolean } {
  const encoded = new TextEncoder().encode(value);
  let chunks = [encoded];
  if (options.chunkBytes !== undefined) {
    chunks = [];
    for (let offset = 0; offset < encoded.length; offset += options.chunkBytes) {
      chunks.push(encoded.slice(offset, offset + options.chunkBytes));
    }
  } else if (options.splitUtf8) {
    const needle = new TextEncoder().encode(options.splitUtf8);
    let index = -1;
    for (let offset = 0; offset <= encoded.length - needle.length; offset++) {
      if (needle.every((byte, needleIndex) => encoded[offset + needleIndex] === byte)) {
        index = offset;
        break;
      }
    }
    if (index < 0) throw new Error("fragment target is missing");
    const split = index + 1;
    chunks = [encoded.slice(0, split), encoded.slice(split)];
  }

  let wasCancelled = false;
  let nextChunk = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[nextChunk++];
      if (chunk) {
        controller.enqueue(chunk);
        return;
      }
      if (options.close !== false) {
        controller.close();
        return;
      }
      return new Promise<void>(() => {});
    },
    cancel() {
      wasCancelled = true;
    },
  });
  return {
    response: new Response(stream, {
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    }),
    cancelled: () => wasCancelled,
  };
}

function successEvents(): readonly ControlObject[] {
  return [
    { type: "ping" },
    {
      type: "message_start",
      message: {
        id: "msg-synthetic-1",
        type: "message",
        role: "assistant",
        model: "resolved-synthetic-model",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 9,
          output_tokens: 0,
          cache_read_input_tokens: 2,
          provider_usage_extension: { retained: true },
        },
        provider_message_extension: { origin: "synthetic" },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "Hello 🌍" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "content_block_start",
      index: 1,
      content_block: {
        type: "thinking",
        thinking: "",
        signature: "",
        provider_thinking_extension: "kept",
      },
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "thinking_delta", thinking: "opaque thinking" },
    },
    {
      type: "content_block_delta",
      index: 1,
      delta: { type: "signature_delta", signature: "opaque-signature" },
    },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: {
        type: "tool_use",
        id: "toolu-synthetic-1",
        name: "lookup_weather",
        input: {},
        provider_tool_extension: { retained: 5 },
      },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: '{\n  "city": "Oslo 🌍"\n}' },
    },
    { type: "content_block_stop", index: 2 },
    { type: "future_event", provider_future_data: { retained: ["raw", 11] } },
    {
      type: "message_delta",
      delta: { stop_reason: null, stop_sequence: null },
      usage: { output_tokens: 2 },
    },
    {
      type: "message_delta",
      delta: {
        stop_reason: "tool_use",
        stop_sequence: null,
        provider_delta_extension: "retained",
      },
      usage: { output_tokens: 4, provider_cumulative_extension: { retained: true } },
    },
    { type: "message_stop" },
  ];
}

it("messages requests preserve tool blocks and explicit account identity", async () => {
  const input = body();
  const originalMessages = structuredClone(input.messages);
  const events = successEvents();
  const wireEvents =
    events.slice(0, 13).map(event).join("") +
    "event: future_opaque\r\ndata: opaque future bytes 🌍\r\n\r\n" +
    events.slice(13).map(event).join("");
  const fixture = responseFrom(wireEvents, { close: false, splitUtf8: "🌍" });
  let calls = 0;
  let observedUrl: string | undefined;
  let observedInit: RequestInit | undefined;
  let releaseFetch: (() => void) | undefined;
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  const selected = selection();
  const credentialBody = body();
  const credentialPrompt = credentialBody.messages[0]?.content[0] as
    | { readonly type: "text"; text: string }
    | undefined;
  if (!credentialPrompt) throw new Error("synthetic credential prompt is missing");
  credentialPrompt.text = selected.apiKey;
  let credentialCalls = 0;
  let credentialDiagnostic = "";
  try {
    await requestMessages({ selection: selected, body: credentialBody }, async () => {
      credentialCalls++;
      return fixture.response;
    });
  } catch (error) {
    credentialDiagnostic = error instanceof Error ? error.message : String(error);
  }
  expect(credentialCalls).toBe(0);
  expect(credentialDiagnostic).toBe("Messages request must not contain the selected credential");
  expect(credentialDiagnostic).not.toContain(selected.apiKey);

  const pending = requestMessages({ selection: selected, body: input }, async (url, init) => {
    calls++;
    observedUrl = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    observedInit = init;
    await fetchGate;
    return fixture.response;
  });
  selected.accountId = "account-mutated-after-admission";
  selected.apiKey = "replacement-key-must-not-be-used";
  selected.model = "replacement-model-must-not-be-used";
  const firstContent = input.messages[0]?.content[0] as
    | { readonly type: "text"; text: string }
    | undefined;
  if (!firstContent) throw new Error("synthetic input text is missing");
  firstContent.text = "mutated after admission";
  releaseFetch?.();

  const result = await pending;
  expect(calls).toBe(1);
  expect(observedUrl).toBe("https://api.anthropic.com/v1/messages");
  expect(observedInit?.method).toBe("POST");
  expect(observedInit?.redirect).toBe("manual");
  const headers = new Headers(observedInit?.headers);
  expect(headers.get("x-api-key")).toBe("synthetic-key-must-not-escape");
  expect(headers.get("anthropic-version")).toBe("2023-06-01");
  expect(headers.get("accept")).toBe("text/event-stream");
  expect(headers.has("authorization")).toBe(false);
  expect(headers.has("anthropic-workspace-id")).toBe(false);
  const requestJson = observedInit?.body;
  if (typeof requestJson !== "string") throw new Error("request body was not serialized");
  const sentBody = JSON.parse(requestJson) as Record<string, unknown>;
  expect(sentBody["model"]).toBe("synthetic-model-1");
  expect(sentBody["max_tokens"]).toBe(128);
  expect(sentBody["stream"]).toBe(true);
  expect(sentBody["messages"]).toEqual(originalMessages);
  expect(sentBody["provider_opaque_request"]).toEqual({
    source: "synthetic",
    values: ["retained", 7],
  });
  expect(result.status).toBe("completed");
  if (result.status !== "completed" || !result.message) {
    throw new Error("synthetic message did not complete");
  }
  expect(result.accountId).toBe("account-synthetic-1");
  expect(result.model).toBe("synthetic-model-1");
  expect(result.text).toBe("Hello 🌍");
  expect(result.toolCalls).toEqual([
    {
      index: 2,
      id: "toolu-synthetic-1",
      name: "lookup_weather",
      input: { city: "Oslo 🌍" },
    },
  ]);
  expect(result.usage).toMatchObject({
    input_tokens: 9,
    output_tokens: 4,
    cache_read_input_tokens: 2,
    provider_usage_extension: { retained: true },
    provider_cumulative_extension: { retained: true },
  });
  expect(result.message["model"]).toBe("resolved-synthetic-model");
  expect(result.message["provider_message_extension"]).toEqual({ origin: "synthetic" });
  expect(result.message["provider_delta_extension"]).toBe("retained");
  const content = result.message["content"];
  if (!Array.isArray(content)) throw new Error("native final message content is missing");
  expect(content[0]).toMatchObject({ type: "text", text: "Hello 🌍" });
  expect(content[1]).toMatchObject({
    type: "thinking",
    thinking: "opaque thinking",
    signature: "opaque-signature",
    provider_thinking_extension: "kept",
  });
  expect(content[2]).toMatchObject({
    type: "tool_use",
    id: "toolu-synthetic-1",
    name: "lookup_weather",
    input: { city: "Oslo 🌍" },
    provider_tool_extension: { retained: 5 },
  });
  expect(result.events.find((item) => item.type === "future_event")?.data).toBe(
    JSON.stringify(successEvents()[12]),
  );
  expect(result.events.find((item) => item.type === "future_opaque")).toMatchObject({
    data: "opaque future bytes 🌍",
    payload: null,
  });
  expect(JSON.stringify(result)).not.toContain("synthetic-key-must-not-escape");
  expect(fixture.cancelled()).toBe(true);

  let unauthorizedCalls = 0;
  const unauthorized = await requestMessages({ selection: selection(), body: body() }, async () => {
    unauthorizedCalls++;
    return new Response(null, { status: 401 });
  });
  expect(unauthorized).toMatchObject({
    status: "rejected",
    accountId: "account-synthetic-1",
    error: { kind: "unauthorized", status: 401 },
  });
  expect(unauthorizedCalls).toBe(1);

  let rateLimitCalls = 0;
  const rateLimited = await requestMessages({ selection: selection(), body: body() }, async () => {
    rateLimitCalls++;
    return new Response(null, { status: 429 });
  });
  expect(rateLimited).toMatchObject({
    status: "rejected",
    error: { kind: "rate-limited", status: 429 },
  });
  expect(rateLimitCalls).toBe(1);

  let redirectCalls = 0;
  const redirected = await requestMessages(
    { selection: selection(), body: body() },
    async (_url, init) => {
      redirectCalls++;
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 307,
        headers: { location: "https://different-host.invalid/v1/messages" },
      });
    },
  );
  expect(redirected).toMatchObject({
    status: "rejected",
    error: { kind: "redirect", status: 307 },
  });
  expect(redirectCalls).toBe(1);

  const finalDelta = event({
    type: "message_delta",
    delta: { stop_reason: "end_turn", stop_sequence: null },
    usage: { output_tokens: 1 },
  });
  const truncated = responseFrom(
    event({
      type: "message_start",
      message: {
        id: "msg-truncated",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
        content: [],
        usage: { input_tokens: 1 },
      },
    }) +
      finalDelta +
      event({ type: "message_stop" }).slice(0, -2),
  );
  let truncatedCalls = 0;
  const incomplete = await requestMessages({ selection: selection(), body: body() }, async () => {
    truncatedCalls++;
    return truncated.response;
  });
  expect(incomplete).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "transport", phase: "stream", reason: "message-stop-missing" },
  });
  expect(truncatedCalls).toBe(1);

  const providerError = responseFrom(
    'event: error\r\ndata: {"type":"error","error":{"type":"authentication_error","message":"\\u0073ynthetic-key-must-not-escape"}}\r\n\r\n',
  );
  let providerErrorCalls = 0;
  const failed = await requestMessages({ selection: selection(), body: body() }, async () => {
    providerErrorCalls++;
    return providerError.response;
  });
  expect(failed).toMatchObject({
    status: "unknown",
    toolCalls: [],
    events: [],
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(failed.events).toHaveLength(0);
  expect(JSON.stringify(failed)).not.toContain("synthetic-key-must-not-escape");
  expect(providerErrorCalls).toBe(1);

  const oversizedEvent = `event: future_opaque\r\ndata: ${"é".repeat(524_289)}\r\n\r\n`;
  for (const oversizedFixture of [
    responseFrom(oversizedEvent),
    responseFrom(oversizedEvent, { chunkBytes: 65_535 }),
  ]) {
    let oversizedCalls = 0;
    const oversized = await requestMessages({ selection: selection(), body: body() }, async () => {
      oversizedCalls++;
      return oversizedFixture.response;
    });
    expect(oversized).toMatchObject({
      status: "unknown",
      toolCalls: [],
      events: [],
      error: { kind: "protocol", reason: "event-limit-exceeded" },
    });
    expect(oversizedCalls).toBe(1);
  }

  const partialTool = responseFrom(
    event({
      type: "message_start",
      message: {
        id: "msg-partial-tool",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
        content: [],
        usage: { input_tokens: 1 },
      },
    }) +
      event({
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu-partial", name: "lookup_weather", input: {} },
      }) +
      event({
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: '{"city":' },
      }),
  );
  let partialToolCalls = 0;
  const partial = await requestMessages({ selection: selection(), body: body() }, async () => {
    partialToolCalls++;
    return partialTool.response;
  });
  expect(partial).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "transport", phase: "stream", reason: "message-stop-missing" },
  });
  expect(partialToolCalls).toBe(1);

  const inconsistent = responseFrom(
    event({
      type: "message_start",
      message: {
        id: "msg-inconsistent",
        type: "message",
        role: "assistant",
        model: "synthetic-model",
        content: [],
        usage: { input_tokens: 1 },
      },
    }) +
      event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
      event({
        type: "content_block_delta",
        index: 256,
        delta: { type: "text_delta", text: "must not complete" },
      }),
  );
  let inconsistentCalls = 0;
  const malformed = await requestMessages({ selection: selection(), body: body() }, async () => {
    inconsistentCalls++;
    return inconsistent.response;
  });
  expect(malformed).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "invalid-content-block-index" },
  });
  expect(inconsistentCalls).toBe(1);
});

it("a reply of 10,000 stream events completes", async () => {
  const [ping, start] = successEvents();
  if (!ping || !start) throw new Error("synthetic start events are missing");
  const wire = [
    event(start),
    event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    event({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "a " },
    }).repeat(10_000),
    event({ type: "content_block_stop", index: 0 }),
    event({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 10_000 },
    }),
    event({ type: "message_stop" }),
  ].join("");
  const result = await requestMessages(
    { selection: selection(), body: body() },
    async () => responseFrom(wire).response,
  );
  expect(result).toMatchObject({ status: "completed", text: "a ".repeat(10_000) });
});
