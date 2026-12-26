import { expect, it } from "vitest";
import type {
  ControlObject,
  ControlValue,
} from "../../../../../packages/protocol/src/session-contract.ts";
import { requestResponses } from "../../../../../packages/runtime/src/providers/_dialects/responses.ts";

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
  const selected = { ...selection };
  let calls = 0;
  let releaseFetch: (() => void) | undefined;
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  let observedUrl: Parameters<typeof fetch>[0] | undefined;
  let observedInit: RequestInit | undefined;
  const pending = requestResponses({ selection: selected, body }, async (url, init) => {
    calls++;
    observedUrl = url;
    observedInit = init;
    await fetchGate;
    return fixture.response;
  });
  selected.accountId = "account-mutated-after-admission";
  selected.apiKey = "replacement-key-must-not-be-used";
  selected.model = "replacement-model-must-not-be-used";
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

it("xAI Responses preserves fixed origin and streamed function identity", async () => {
  const xaiSelection = {
    service: "xai" as const,
    accountId: "xai-account-synthetic",
    apiKey: "xai-key-must-not-fallback",
    model: "xai-model-synthetic",
  };
  const responseId = "xai-response-synthetic";
  const text = "Read the permitted file.";
  const message = {
    id: "xai-message-synthetic",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text }],
  };
  const call = {
    id: "xai-function-item-synthetic",
    type: "function_call",
    call_id: "xai-function-call-synthetic",
    name: "read_file",
    arguments: '{"path":"allowed/notes.txt"}',
  };
  const wireEvents = [
    event({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: 0,
      item: message,
    }),
    event({
      type: "response.output_text.delta",
      response_id: responseId,
      item_id: message.id,
      output_index: 0,
      content_index: 0,
      delta: text,
    }),
    event({
      type: "response.output_text.done",
      response_id: responseId,
      item_id: message.id,
      output_index: 0,
      content_index: 0,
      text,
    }),
    event({
      type: "response.output_item.done",
      response_id: responseId,
      output_index: 0,
      item: message,
    }),
    event({
      type: "response.output_item.added",
      response_id: responseId,
      output_index: 1,
      item: call,
    }),
    event({
      type: "response.output_item.done",
      response_id: responseId,
      output_index: 1,
      item: call,
    }),
    event({
      type: "response.completed",
      response_id: responseId,
      response: {
        id: responseId,
        status: "completed",
        output: [message, call],
        usage: { input_tokens: 8, output_tokens: 5 },
      },
    }),
  ].join("");
  const body = {
    input: [
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Read the file." }],
      },
      {
        id: "xai-history-message",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: "Previous answer.", annotations: [] }],
      },
      {
        id: "xai-history-reasoning",
        type: "reasoning",
        encrypted_content: "opaque-prior-reasoning",
      },
    ],
    tools: [
      {
        type: "function",
        name: "read_file",
        description: "Read an authorized file.",
        parameters: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
          additionalProperties: false,
        },
      },
    ],
  };
  let url: Parameters<typeof fetch>[0] | undefined;
  let init: RequestInit | undefined;
  let calls = 0;
  const result = await requestResponses(
    { selection: xaiSelection, body },
    async (requestUrl, requestInit) => {
      calls++;
      url = requestUrl;
      init = requestInit;
      return responseFrom(wireEvents).response;
    },
  );

  expect(calls).toBe(1);
  expect(url).toBe("https://api.x.ai/v1/responses");
  expect(init?.redirect).toBe("manual");
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${xaiSelection.apiKey}`);
  if (typeof init?.body !== "string") throw new Error("xAI request body was not serialized");
  const sent = JSON.parse(init.body) as Record<string, unknown>;
  expect(sent).toMatchObject({
    model: xaiSelection.model,
    stream: true,
    store: false,
    include: ["reasoning.encrypted_content"],
  });
  expect(sent["input"]).toEqual(body.input);
  expect(sent["tools"]).toEqual(body.tools);
  expect(result).toMatchObject({
    provider: "xai-responses",
    status: "completed",
    accountId: xaiSelection.accountId,
    model: xaiSelection.model,
    text,
    toolCalls: [
      {
        itemId: call.id,
        callId: call.call_id,
        name: call.name,
        arguments: call.arguments,
      },
    ],
  });

  let redirectUrl: Parameters<typeof fetch>[0] | undefined;
  let redirectInit: RequestInit | undefined;
  const redirected = await requestResponses(
    {
      selection: xaiSelection,
      body: { input: [{ role: "user", content: "Do not follow redirects." }] },
    },
    async (requestUrl, requestInit) => {
      redirectUrl = requestUrl;
      redirectInit = requestInit;
      return new Response(null, {
        status: 307,
        headers: { location: "https://api.openai.com/v1/responses" },
      });
    },
  );
  expect(redirected).toMatchObject({
    status: "rejected",
    error: { kind: "redirect", status: 307 },
  });
  expect(redirectUrl).toBe("https://api.x.ai/v1/responses");
  expect(redirectInit?.redirect).toBe("manual");
  expect(new Headers(redirectInit?.headers).get("authorization")).toBe(
    `Bearer ${xaiSelection.apiKey}`,
  );

  let unsupportedCalls = 0;
  await expect(
    requestResponses(
      {
        selection: xaiSelection,
        body: {
          input: [{ role: "user", content: "Use an unsupported control." }],
          reasoning: { effort: "high" },
        },
      },
      async () => {
        unsupportedCalls++;
        return responseFrom(wireEvents).response;
      },
    ),
  ).rejects.toThrow("unsupported control");
  expect(unsupportedCalls).toBe(0);
  await expect(
    requestResponses(
      {
        selection: xaiSelection,
        body: {
          input: [
            {
              type: "message",
              role: "user",
              content: [{ type: "input_image", image_url: "https://example.invalid/image.png" }],
            },
          ],
        },
      },
      async () => {
        unsupportedCalls++;
        return responseFrom(wireEvents).response;
      },
    ),
  ).rejects.toThrow("text-only");
  expect(unsupportedCalls).toBe(0);
});

it("Meta Responses replays encrypted reasoning statelessly with explicit controls", async () => {
  const metaSelection = {
    service: "meta" as const,
    accountId: "meta-account-synthetic",
    apiKey: "meta-key-must-not-fallback",
    model: "meta-model-synthetic",
    metaOptions: {
      reasoning: { effort: "high" as const },
      maxOutputTokens: 2048,
      promptCacheRetention: "in_memory" as const,
    },
  };
  const priorReasoning = {
    type: "reasoning",
    id: "rs-meta-prior",
    summary: [],
    encrypted_content: "opaque-meta-ciphertext-unchanged",
    provider_extension: { retained: true },
  };
  const priorMessage = {
    type: "message",
    id: "msg-meta-commentary",
    status: "completed",
    role: "assistant",
    phase: "commentary",
    content: [{ type: "output_text", text: "I am checking the file.", annotations: [] }],
  };
  const priorCall = {
    type: "function_call",
    id: "fc-meta-prior",
    call_id: "call-meta-prior",
    name: "read",
    arguments: '{"path":"allowed/notes.txt"}',
  };
  const priorOutput = {
    type: "function_call_output",
    call_id: "call-meta-prior",
    output: '{"status":"completed"}',
  };
  const message = {
    id: "msg-meta-current",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: "The answer is ready.", annotations: [] }],
  };
  const wire = [
    event({
      type: "response.output_item.added",
      response_id: "resp-meta-current",
      output_index: 0,
      item: message,
    }),
    event({
      type: "response.output_item.done",
      response_id: "resp-meta-current",
      output_index: 0,
      item: message,
    }),
    event({
      type: "response.completed",
      response_id: "resp-meta-current",
      response: {
        id: "resp-meta-current",
        status: "completed",
        output: [message],
        usage: { input_tokens: 120, output_tokens: 24 },
      },
    }),
  ].join("");
  let url: Parameters<typeof fetch>[0] | undefined;
  let init: RequestInit | undefined;
  let calls = 0;
  const result = await requestResponses(
    {
      selection: metaSelection,
      body: {
        input: [
          { role: "user", content: "Read the file." },
          priorReasoning,
          priorMessage,
          priorCall,
          priorOutput,
          { role: "user", content: "Now summarize it." },
        ],
        reasoning: { effort: "high" },
        max_output_tokens: 2048,
        prompt_cache_retention: "in_memory",
      },
    },
    async (requestUrl, requestInit) => {
      calls++;
      url = requestUrl;
      init = requestInit;
      return responseFrom(wire).response;
    },
  );

  expect(calls).toBe(1);
  expect(url).toBe("https://api.meta.ai/v1/responses");
  expect(init?.redirect).toBe("manual");
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${metaSelection.apiKey}`);
  if (typeof init?.body !== "string") throw new Error("Meta request body was not serialized");
  const sent = JSON.parse(init.body) as Record<string, unknown>;
  expect(sent).toMatchObject({
    model: metaSelection.model,
    stream: true,
    store: false,
    include: ["reasoning.encrypted_content"],
    reasoning: { effort: "high" },
    max_output_tokens: 2048,
    prompt_cache_retention: "in_memory",
  });
  expect(sent["input"]).toEqual([
    { role: "user", content: "Read the file." },
    priorReasoning,
    priorMessage,
    priorCall,
    priorOutput,
    { role: "user", content: "Now summarize it." },
  ]);
  expect(result).toMatchObject({
    provider: "meta-responses",
    status: "completed",
    accountId: metaSelection.accountId,
    model: metaSelection.model,
    text: "The answer is ready.",
  });

  await expect(
    requestResponses(
      {
        selection: metaSelection,
        body: {
          input: [
            { type: "reasoning", id: "rs-missing-ciphertext", summary: [] },
            { type: "message", role: "assistant", content: [{ type: "output_text", text: "x" }] },
          ],
        },
      },
      async () => {
        calls++;
        return responseFrom(wire).response;
      },
    ),
  ).rejects.toThrow("encrypted content");
  expect(calls).toBe(1);
  await expect(
    requestResponses(
      {
        selection: metaSelection,
        body: {
          input: [{ role: "user", content: "do not attach identity metadata" }],
          safety_identifier: "private-user-id",
        },
      },
      async () => {
        calls++;
        return responseFrom(wire).response;
      },
    ),
  ).rejects.toThrow("unsupported control");
  expect(calls).toBe(1);

  const rawReasoning = "must-not-escape-as-plaintext";
  const rawReasoningResult = await requestResponses(
    {
      selection: metaSelection,
      body: {
        input: "continue the private reasoning path",
        reasoning: { effort: "high" },
        max_output_tokens: 2048,
        prompt_cache_retention: "in_memory",
      },
    },
    async () =>
      responseFrom(event({ type: "response.reasoning_text.delta", delta: rawReasoning })).response,
  );
  expect(rawReasoningResult).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "unsupported-reasoning-event" },
  });
  expect(JSON.stringify(rawReasoningResult)).not.toContain(rawReasoning);
});

it("Meta Responses refuses duplicate function item IDs before exposing calls", async () => {
  const metaDuplicateSelection = {
    service: "meta" as const,
    accountId: "meta-duplicate-id-account",
    apiKey: "synthetic-meta-duplicate-key",
    model: "meta-duplicate-id-model",
  };
  const duplicateItemId = "fc-meta-duplicate-item";
  const firstCall = {
    id: duplicateItemId,
    type: "function_call",
    call_id: "meta-duplicate-call-one",
    name: "read",
    arguments: '{"path":"allowed/notes.txt"}',
  };
  const secondCall = {
    id: duplicateItemId,
    type: "function_call",
    call_id: "meta-duplicate-call-two",
    name: "read",
    arguments: '{"path":"allowed/notes.txt"}',
  };
  const functionCalls = [firstCall, secondCall];
  const responseId = "resp-meta-duplicate-items";
  const wire = [
    ...functionCalls.flatMap((item, outputIndex) => [
      event({
        type: "response.output_item.added",
        response_id: responseId,
        output_index: outputIndex,
        item,
      }),
      event({
        type: "response.function_call_arguments.done",
        response_id: responseId,
        output_index: outputIndex,
        item_id: duplicateItemId,
        arguments: item.arguments,
      }),
      event({
        type: "response.output_item.done",
        response_id: responseId,
        output_index: outputIndex,
        item,
      }),
    ]),
    event({
      type: "response.completed",
      response_id: responseId,
      response: { id: responseId, status: "completed", output: functionCalls },
    }),
  ].join("");
  const result = await requestResponses(
    {
      selection: metaDuplicateSelection,
      body: {
        input: [{ role: "user", content: "Read the permitted file." }],
        tools: [
          {
            type: "function",
            name: "read",
            parameters: {
              type: "object",
              properties: { path: { type: "string" } },
              required: ["path"],
              additionalProperties: false,
            },
          },
        ],
      },
    },
    async () => responseFrom(wire).response,
  );

  expect(result).toMatchObject({
    status: "unknown",
    toolCalls: [],
    error: { kind: "protocol", reason: "malformed-meta-output" },
  });

  let inputFetches = 0;
  await expect(
    requestResponses(
      {
        selection: metaDuplicateSelection,
        body: {
          input: [
            { role: "user", content: "Read the permitted file." },
            firstCall,
            secondCall,
            { type: "function_call_output", call_id: "meta-duplicate-call-one", output: "{}" },
            { type: "function_call_output", call_id: "meta-duplicate-call-two", output: "{}" },
            { role: "user", content: "Summarize the result." },
          ],
          tools: [
            {
              type: "function",
              name: "read",
              parameters: {
                type: "object",
                properties: { path: { type: "string" } },
                required: ["path"],
                additionalProperties: false,
              },
            },
          ],
        },
      },
      async () => {
        inputFetches++;
        return responseFrom(wire).response;
      },
    ),
  ).rejects.toThrow("item identity");
  expect(inputFetches).toBe(0);
});

it("azure responses binds resource deployment and key without fallback", async () => {
  const apiKey = "synthetic-azure-key-never-returned";
  const azureSelection = {
    accountId: "synthetic-azure-account",
    apiKey,
    model: "synthetic-deployment",
    service: "azure" as const,
    azureResourceHost: "synthetic-resource.openai.azure.com",
  };
  const item: ControlObject = {
    id: "azure-message-1",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [{ type: "output_text", text: "Azure response." }],
  };
  const wire = [
    {
      type: "response.output_item.added",
      response_id: "azure-response-1",
      output_index: 0,
      item: { id: item["id"], type: "message", role: "assistant", content: [] },
    },
    {
      type: "response.output_text.delta",
      response_id: "azure-response-1",
      item_id: item["id"],
      output_index: 0,
      content_index: 0,
      delta: "Azure response.",
    },
    {
      type: "response.output_text.done",
      response_id: "azure-response-1",
      item_id: item["id"],
      output_index: 0,
      content_index: 0,
      text: "Azure response.",
    },
    { type: "response.output_item.done", response_id: "azure-response-1", output_index: 0, item },
    {
      type: "response.completed",
      response_id: "azure-response-1",
      response: { id: "azure-response-1", status: "completed", output: [item] },
    },
  ].map((value) => event(value as ControlObject));
  let calls = 0;
  let observedUrl: Parameters<typeof fetch>[0] | undefined;
  let observedInit: RequestInit | undefined;
  const result = await requestResponses(
    { selection: azureSelection, body: { input: [{ role: "user", content: "Respond." }] } },
    async (url, init) => {
      calls++;
      observedUrl = url;
      observedInit = init;
      return responseFrom(wire.join("")).response;
    },
  );
  expect(calls).toBe(1);
  expect(observedUrl).toBe("https://synthetic-resource.openai.azure.com/openai/v1/responses");
  expect(observedInit?.redirect).toBe("manual");
  const headers = new Headers(observedInit?.headers);
  expect(headers.get("api-key")).toBe(apiKey);
  expect(headers.get("authorization")).toBeNull();
  const rawBody = observedInit?.body;
  if (typeof rawBody !== "string") throw new Error("request body was not serialized");
  const body = JSON.parse(rawBody) as Record<string, unknown>;
  expect(body["model"]).toBe("synthetic-deployment");
  expect(body["stream"]).toBe(true);
  expect(result).toMatchObject({
    provider: "azure-responses",
    status: "completed",
    accountId: "synthetic-azure-account",
    model: "synthetic-deployment",
    text: "Azure response.",
  });
  expect(JSON.stringify(result)).not.toContain(apiKey);

  let refusedCalls = 0;
  const rejected = await requestResponses(
    {
      selection: azureSelection,
      body: { input: [{ role: "user", content: "Do not retry." }] },
    },
    async () => {
      refusedCalls++;
      return new Response(null, { status: 401 });
    },
  );
  expect(rejected).toMatchObject({
    status: "rejected",
    error: { kind: "unauthorized", status: 401 },
  });
  expect(refusedCalls).toBe(1);

  await expect(
    requestResponses(
      {
        selection: { ...azureSelection, azureResourceHost: "https://evil.example/path" },
        body: { input: [{ role: "user", content: "Do not send." }] },
      },
      async () => {
        refusedCalls++;
        return new Response(null);
      },
    ),
  ).rejects.toThrow("canonical");
  expect(refusedCalls).toBe(1);

  await expect(
    requestResponses(
      {
        selection: {
          accountId: azureSelection.accountId,
          apiKey: azureSelection.apiKey,
          model: azureSelection.model,
          service: "azure",
        },
        body: { input: [{ role: "user", content: "Do not send." }] },
      },
      async () => {
        refusedCalls++;
        return new Response(null);
      },
    ),
  ).rejects.toThrow("resource host");
  await expect(
    requestResponses(
      {
        selection: { ...azureSelection, service: "openai" },
        body: { input: [{ role: "user", content: "Do not send." }] },
      },
      async () => {
        refusedCalls++;
        return new Response(null);
      },
    ),
  ).rejects.toThrow("resource host");
  expect(refusedCalls).toBe(1);

  await expect(
    requestResponses(
      {
        selection: { ...azureSelection, azureResourceHost: `${apiKey}.openai.azure.com` },
        body: { input: [{ role: "user", content: "Do not send." }] },
      },
      async () => {
        refusedCalls++;
        return new Response(null);
      },
    ),
  ).rejects.toThrow("must not contain credential bytes");
  expect(refusedCalls).toBe(1);
});

it("a reply with hosted web search calls and url citations completes and keeps its text", async () => {
  const search = { id: "ws-1", type: "web_search_call", status: "completed" };
  const message = {
    id: "msg-1",
    type: "message",
    status: "completed",
    role: "assistant",
    content: [
      {
        type: "output_text",
        text: "Rust 2.0 is out.",
        annotations: [
          {
            type: "url_citation",
            url: "https://example.com/r",
            title: "Rust",
            start_index: 0,
            end_index: 4,
          },
        ],
      },
    ],
  };
  const frames: ControlObject[] = [
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { id: "ws-1", type: "web_search_call", status: "in_progress" },
    },
    { type: "response.web_search_call.searching", output_index: 0, item_id: "ws-1" },
    { type: "response.output_item.done", output_index: 0, item: search },
    { type: "response.output_item.added", output_index: 1, item: { ...message, content: [] } },
    {
      type: "response.output_text.delta",
      output_index: 1,
      content_index: 0,
      item_id: "msg-1",
      delta: "Rust 2.0 is out.",
    },
    {
      type: "response.output_text.annotation.added",
      output_index: 1,
      content_index: 0,
      item_id: "msg-1",
      annotation: message.content[0]?.annotations[0],
    },
    {
      type: "response.output_text.done",
      output_index: 1,
      content_index: 0,
      item_id: "msg-1",
      text: "Rust 2.0 is out.",
    },
    { type: "response.output_item.done", output_index: 1, item: message },
    {
      type: "response.completed",
      response: { id: "resp-1", status: "completed", output: [search, message] },
    },
  ];
  const result = await requestResponses(
    {
      selection,
      body: { input: [{ role: "user", content: "news?" }], tools: [{ type: "web_search" }] },
    },
    async () => responseFrom(frames.map(event).join("")).response,
  );
  expect(result).toMatchObject({ status: "completed", text: "Rust 2.0 is out.", toolCalls: [] });
});

const longMessage = (status: string, content: ControlValue): ControlObject => ({
  id: "msg-long",
  type: "message",
  status,
  role: "assistant",
  content,
});

it("a reply of 10,000 stream events completes", async () => {
  const text = "a ".repeat(10_000);
  const done = longMessage("completed", [{ type: "output_text", text, annotations: [] }]);
  const wire = [
    event({
      type: "response.output_item.added",
      response_id: "resp-long",
      output_index: 0,
      item: longMessage("in_progress", []),
    }),
    event({
      type: "response.output_text.delta",
      response_id: "resp-long",
      item_id: "msg-long",
      output_index: 0,
      content_index: 0,
      delta: "a ",
    }).repeat(10_000),
    event({
      type: "response.output_item.done",
      response_id: "resp-long",
      output_index: 0,
      item: done,
    }),
    event({
      type: "response.completed",
      response_id: "resp-long",
      response: { id: "resp-long", status: "completed", output: [done] },
    }),
  ].join("");
  const result = await requestResponses(
    { selection, body: { input: "long" } },
    async () => responseFrom(wire).response,
  );
  expect(result).toMatchObject({ status: "completed", text });
});
