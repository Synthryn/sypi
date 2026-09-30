import { expect, it } from "vitest";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { requestResponses } from "./responses.ts";

const selection = {
  accountId: "account-synthetic-1",
  apiKey: "synthetic-key-must-not-escape",
  model: "synthetic-model-1",
};

function event(value: ControlObject): string {
  const type = value["type"];
  if (typeof type !== "string") throw new TypeError("synthetic event needs a type");
  return `event: ${type}\r\nid: evt-${type}\r\ndata: ${JSON.stringify(value)}\r\n\r\n`;
}

function responseFrom(
  value: string,
  options: { readonly close?: boolean; readonly splitUtf8?: string } = {},
): { readonly response: Response; readonly cancelled: () => boolean } {
  const encoded = new TextEncoder().encode(value);
  const chunks: Uint8Array[] = [];
  if (options.splitUtf8) {
    const needle = new TextEncoder().encode(options.splitUtf8);
    let index = -1;
    for (let offset = 0; offset <= encoded.length - needle.length; offset++) {
      if (needle.every((byte, needleIndex) => encoded[offset + needleIndex] === byte)) {
        index = offset;
        break;
      }
    }
    if (index < 0) throw new Error("fragment target is missing");
    const split = index + 2;
    chunks.push(encoded.slice(0, split), encoded.slice(split));
  } else {
    chunks.push(encoded);
  }

  let wasCancelled = false;
  let nextChunk = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[nextChunk++];
      if (chunk) controller.enqueue(chunk);
      else if (options.close !== false) controller.close();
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

it("responses requests preserve fragmented output and explicit account identity", async () => {
  const callArguments = '{"city":"Oslo 🌍"}';
  const messageAdded: ControlObject = {
    type: "response.output_item.added",
    response_id: "resp-synthetic-1",
    output_index: 0,
    item: {
      id: "msg-synthetic-1",
      type: "message",
      status: "in_progress",
      role: "assistant",
      content: [],
    },
  };
  const toolAdded: ControlObject = {
    type: "response.output_item.added",
    response_id: "resp-synthetic-1",
    output_index: 1,
    item: {
      id: "fc-synthetic-1",
      type: "function_call",
      call_id: "call-synthetic-1",
      name: "lookup_weather",
      arguments: "",
    },
  };
  const textDelta: ControlObject = {
    type: "response.output_text.delta",
    response_id: "resp-synthetic-1",
    item_id: "msg-synthetic-1",
    output_index: 0,
    content_index: 0,
    delta: "Hello 🌍",
  };
  const firstToolDelta: ControlObject = {
    type: "response.function_call_arguments.delta",
    response_id: "resp-synthetic-1",
    item_id: "fc-synthetic-1",
    output_index: 1,
    delta: '{"city":"',
  };
  const lastToolDelta: ControlObject = {
    type: "response.function_call_arguments.delta",
    response_id: "resp-synthetic-1",
    item_id: "fc-synthetic-1",
    output_index: 1,
    delta: 'Oslo 🌍"}',
  };
  const argumentsDone: ControlObject = {
    type: "response.function_call_arguments.done",
    response_id: "resp-synthetic-1",
    item_id: "fc-synthetic-1",
    output_index: 1,
    arguments: callArguments,
  };
  const textDone: ControlObject = {
    type: "response.output_text.done",
    response_id: "resp-synthetic-1",
    item_id: "msg-synthetic-1",
    output_index: 0,
    content_index: 0,
    text: "Hello 🌍",
  };
  const toolDone: ControlObject = {
    type: "response.output_item.done",
    response_id: "resp-synthetic-1",
    output_index: 1,
    item: {
      id: "fc-synthetic-1",
      type: "function_call",
      call_id: "call-synthetic-1",
      name: "lookup_weather",
      arguments: callArguments,
    },
  };
  const messageDone: ControlObject = {
    type: "response.output_item.done",
    response_id: "resp-synthetic-1",
    output_index: 0,
    item: {
      id: "msg-synthetic-1",
      type: "message",
      status: "completed",
      role: "assistant",
      content: [
        {
          type: "output_text",
          text: "Hello 🌍",
          annotations: [],
          provider_annotation: { source: "synthetic" },
        },
      ],
    },
  };
  const completed: ControlObject = {
    type: "response.completed",
    response_id: "resp-synthetic-1",
    response: {
      id: "resp-synthetic-1",
      status: "completed",
      output: [
        {
          id: "msg-synthetic-1",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [
            {
              type: "output_text",
              text: "Hello 🌍",
              annotations: [],
              provider_annotation: { source: "synthetic" },
            },
          ],
        },
        {
          id: "fc-synthetic-1",
          type: "function_call",
          call_id: "call-synthetic-1",
          name: "lookup_weather",
          arguments: callArguments,
        },
      ],
      usage: {
        input_tokens: 9,
        output_tokens: 4,
        provider_usage_extension: { cache: "preserved" },
      },
      provider_output_extension: { opaque: ["preserve", 7] },
    },
  };
  const wireEvents = [
    messageAdded,
    toolAdded,
    textDelta,
    firstToolDelta,
    lastToolDelta,
    argumentsDone,
    textDone,
    toolDone,
    messageDone,
    completed,
  ].map(event);
  const fixture = responseFrom(wireEvents.join(""), { splitUtf8: "🌍" });
  const body = {
    input: [
      {
        role: "user",
        content: [
          { type: "input_text", text: "where is it? 🌍" },
          { type: "input_image", image_url: "data:image/png;base64,AQID" },
        ],
      },
      { type: "provider_opaque_input", payload: { token: "kept-as-request-data" } },
    ],
    tools: [{ type: "function", name: "lookup_weather", parameters: { type: "object" } }],
    reasoning: { effort: "low" },
  };
  let calls = 0;
  let releaseFetch: (() => void) | undefined;
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  let observedUrl: Parameters<typeof fetch>[0] | undefined;
  let observedInit: RequestInit | undefined;
  const pending = requestResponses({ selection, body }, async (url, init) => {
    calls++;
    observedUrl = url;
    observedInit = init;
    await fetchGate;
    return fixture.response;
  });
  selection.accountId = "account-mutated-after-admission";
  selection.apiKey = "replacement-key-must-not-be-used";
  selection.model = "replacement-model-must-not-be-used";
  const firstInput = body.input[0];
  if (!firstInput) throw new Error("test input fixture is missing");
  firstInput.role = "mutated";
  releaseFetch?.();

  const result = await pending;
  expect(calls).toBe(1);
  expect(observedUrl).toBe("https://api.openai.com/v1/responses");
  expect(observedInit?.method).toBe("POST");
  expect(observedInit?.redirect).toBe("manual");
  expect(new Headers(observedInit?.headers).get("authorization")).toBe(
    "Bearer synthetic-key-must-not-escape",
  );
  const rawRequestBody = observedInit?.body;
  if (typeof rawRequestBody !== "string") throw new Error("request body was not serialized");
  const sentBody = JSON.parse(rawRequestBody) as Record<string, unknown>;
  expect(sentBody["model"]).toBe("synthetic-model-1");
  expect(sentBody["stream"]).toBe(true);
  expect(sentBody["input"]).toEqual([
    {
      role: "user",
      content: [
        { type: "input_text", text: "where is it? 🌍" },
        { type: "input_image", image_url: "data:image/png;base64,AQID" },
      ],
    },
    { type: "provider_opaque_input", payload: { token: "kept-as-request-data" } },
  ]);
  expect(sentBody["tools"]).toEqual(body.tools);
  expect(result.status).toBe("completed");
  if (result.status !== "completed") throw new Error("synthetic completion was not accepted");
  expect(result.accountId).toBe("account-synthetic-1");
  expect(result.model).toBe("synthetic-model-1");
  expect(result.text).toBe("Hello 🌍");
  expect(result.toolCalls).toEqual([
    {
      itemId: "fc-synthetic-1",
      callId: "call-synthetic-1",
      name: "lookup_weather",
      arguments: callArguments,
    },
  ]);
  expect(result.usage).toEqual({
    input_tokens: 9,
    output_tokens: 4,
    provider_usage_extension: { cache: "preserved" },
  });
  expect(result.events.at(-1)?.raw).toBe(wireEvents.at(-1));
  expect(result.events.at(-1)?.payload["response"]).toMatchObject({
    provider_output_extension: { opaque: ["preserve", 7] },
  });
  expect(JSON.stringify(result)).not.toContain("synthetic-key-must-not-escape");

  let unauthorizedCalls = 0;
  const unauthorized = await requestResponses(
    {
      selection: {
        ...selection,
        accountId: "account-synthetic-1",
        apiKey: "synthetic-key",
        model: "synthetic-model",
      },
      body,
    },
    async () => {
      unauthorizedCalls++;
      return new Response(null, { status: 401 });
    },
  );
  expect(unauthorized).toMatchObject({
    status: "rejected",
    accountId: "account-synthetic-1",
    error: { kind: "unauthorized", status: 401 },
  });
  expect(unauthorizedCalls).toBe(1);

  let rateLimitCalls = 0;
  const rateLimited = await requestResponses(
    {
      selection: {
        accountId: "account-synthetic-1",
        apiKey: "synthetic-key",
        model: "synthetic-model",
      },
      body,
    },
    async () => {
      rateLimitCalls++;
      return new Response(null, { status: 429 });
    },
  );
  expect(rateLimited).toMatchObject({
    status: "rejected",
    error: { kind: "rate-limited", status: 429 },
  });
  expect(rateLimitCalls).toBe(1);

  const incompleteFixture = responseFrom(
    event({
      type: "response.output_item.added",
      response_id: "resp-incomplete",
      output_index: 0,
      item: { id: "msg-incomplete", type: "message", role: "assistant", content: [] },
    }) +
      event({
        type: "response.output_text.delta",
        response_id: "resp-incomplete",
        item_id: "msg-incomplete",
        output_index: 0,
        content_index: 0,
        delta: "partial",
      }),
  );
  let incompleteCalls = 0;
  const incomplete = await requestResponses(
    {
      selection: {
        accountId: "account-synthetic-1",
        apiKey: "synthetic-key",
        model: "synthetic-model",
      },
      body,
    },
    async () => {
      incompleteCalls++;
      return incompleteFixture.response;
    },
  );
  expect(incomplete).toMatchObject({
    status: "unknown",
    text: "partial",
    toolCalls: [],
    error: { kind: "transport", phase: "stream" },
  });
  expect(incompleteCalls).toBe(1);

  const malformedFixture = responseFrom(
    event({
      type: "response.output_item.added",
      response_id: "resp-malformed",
      output_index: 0,
      item: {
        id: "fc-malformed",
        type: "function_call",
        call_id: "call-malformed",
        name: "lookup_weather",
        arguments: "",
      },
    }) +
      event({
        type: "response.function_call_arguments.delta",
        response_id: "resp-malformed",
        item_id: "different-call",
        output_index: 0,
        delta: "{}",
      }),
    { close: false },
  );
  let malformedCalls = 0;
  const malformed = await requestResponses(
    {
      selection: {
        accountId: "account-synthetic-1",
        apiKey: "synthetic-key",
        model: "synthetic-model",
      },
      body,
    },
    async () => {
      malformedCalls++;
      return malformedFixture.response;
    },
  );
  expect(malformed).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "tool-delta-identity-mismatch" },
  });
  expect(malformedCalls).toBe(1);
  expect(malformedFixture.cancelled()).toBe(true);

  const terminalErrorFixture = responseFrom(
    event({
      type: "response.failed",
      response_id: "resp-failed",
      response: {
        id: "resp-failed",
        status: "failed",
        error: { code: "synthetic_failure", message: "controlled provider failure" },
      },
    }),
    { close: false },
  );
  let terminalErrorCalls = 0;
  const terminalError = await requestResponses(
    {
      selection: {
        accountId: "account-synthetic-1",
        apiKey: "synthetic-key",
        model: "synthetic-model",
      },
      body,
    },
    async () => {
      terminalErrorCalls++;
      return terminalErrorFixture.response;
    },
  );
  expect(terminalError).toMatchObject({
    status: "failed",
    toolCalls: [],
    error: { kind: "provider", code: "synthetic_failure" },
  });
  expect(terminalErrorCalls).toBe(1);
  expect(terminalErrorFixture.cancelled()).toBe(true);

  let redirectCalls = 0;
  const redirected = await requestResponses(
    {
      selection: {
        accountId: "account-synthetic-1",
        apiKey: "synthetic-key",
        model: "synthetic-model",
      },
      body,
    },
    async (_url, init) => {
      redirectCalls++;
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 307,
        headers: { location: "https://different-host.invalid/v1/responses" },
      });
    },
  );
  expect(redirected).toMatchObject({
    status: "rejected",
    error: { kind: "redirect", status: 307 },
  });
  expect(redirectCalls).toBe(1);

  let unsupportedCalls = 0;
  await expect(
    requestResponses(
      {
        selection: {
          accountId: "account-synthetic-1",
          apiKey: "synthetic-key",
          model: "synthetic-model",
        },
        body: {
          input: [{ type: "input_image", image_url: new Uint8Array([1, 2, 3]) }],
        } as unknown as ControlObject,
      },
      async () => {
        unsupportedCalls++;
        return fixture.response;
      },
    ),
  ).rejects.toThrow("plain JSON objects");
  expect(unsupportedCalls).toBe(0);

  let sharedInput: ControlValue = { text: "x".repeat(4096) };
  for (let depth = 0; depth < 10; depth++) sharedInput = [sharedInput, sharedInput];
  let oversizedCalls = 0;
  await expect(
    requestResponses(
      {
        selection: {
          accountId: "account-synthetic-1",
          apiKey: "synthetic-key",
          model: "synthetic-model",
        },
        body: { input: sharedInput },
      },
      async () => {
        oversizedCalls++;
        return fixture.response;
      },
    ),
  ).rejects.toThrow("JSON size limit");
  expect(oversizedCalls).toBe(0);

  const terminalFrame = wireEvents.at(-1);
  if (!terminalFrame?.endsWith("\r\n\r\n")) throw new Error("terminal fixture framing is invalid");
  const truncatedFixture = responseFrom(
    wireEvents.slice(0, -1).join("") + terminalFrame.slice(0, -2),
  );
  let truncatedCalls = 0;
  const truncated = await requestResponses(
    {
      selection: {
        accountId: "account-synthetic-1",
        apiKey: "synthetic-key",
        model: "synthetic-model",
      },
      body,
    },
    async () => {
      truncatedCalls++;
      return truncatedFixture.response;
    },
  );
  expect(truncated).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "transport", phase: "stream" },
  });
  expect(truncated.events.some((item) => item.type === "response.completed")).toBe(false);
  expect(truncatedCalls).toBe(1);
});
