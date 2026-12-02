import { expect, it } from "vitest";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../../../packages/protocol/src/session-contract.ts";
import { requestResponses } from "../../../../../packages/runtime/src/providers/_dialects/responses.ts";

const apiKey = 'synthetic-"selected\\key';
const failureApiKey = "synthetic-selected-key";
const selection = { accountId: "selected-account", apiKey, model: "selected-model" };

function completedStream(
  options: {
    args?: string;
    annotation?: string;
    metadata?: string;
    usage?: string;
    id?: string;
  } = {},
): Response {
  const message: ControlObject = {
    id: "message",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [
      {
        type: "output_text",
        text: "Safe answer",
        annotations: [{ source: options.annotation ?? "native-source" }],
      },
    ],
  };
  const events: ControlObject[] = [
    { type: "response.output_item.added", output_index: 0, item: { ...message, content: [] } },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: "message",
      delta: "Safe ",
    },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: "message",
      delta: "answer",
    },
    { type: "response.output_item.done", output_index: 0, item: message },
  ];
  const output = [message];
  if (options.args !== undefined) {
    const call = {
      id: "tool",
      type: "function_call",
      call_id: "call",
      name: "read",
      arguments: options.args,
    };
    const split = Math.floor(options.args.length / 2);
    events.push(
      { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "" } },
      {
        type: "response.function_call_arguments.delta",
        output_index: 1,
        item_id: "tool",
        delta: options.args.slice(0, split),
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 1,
        item_id: "tool",
        delta: options.args.slice(split),
      },
      {
        type: "response.function_call_arguments.done",
        output_index: 1,
        item_id: "tool",
        arguments: options.args,
      },
      { type: "response.output_item.done", output_index: 1, item: call },
    );
    output.push(call);
  }
  events.push({
    type: "response.completed",
    response: {
      id: "response",
      status: "completed",
      output,
      usage: { input_tokens: 11, output_tokens: 7, extension: options.usage ?? "benign" },
      opaque: options.metadata ?? "native-metadata",
    },
  });
  return new Response(
    events
      .map(
        (event, index) =>
          `id: ${index === events.length - 1 ? (options.id ?? "event") : "event"}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

type FailureStreamKind = "malformed-completion" | "incomplete" | "failed" | "eof";

function failureStream(
  kind: FailureStreamKind,
  variant: "literal" | "encoded-incomplete" | "wrong-item" | "safe" = "literal",
): Response {
  const message: ControlObject = {
    id: "message",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "Safe answer" }],
  };
  const split = Math.floor(failureApiKey.length / 2);
  const safeArguments = JSON.stringify({ path: "allowed/notes.txt" });
  const events: ControlObject[] = [
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...message, content: [] },
    },
    ...(kind === "malformed-completion"
      ? []
      : [
          {
            type: "response.output_text.delta",
            output_index: 0,
            content_index: 0,
            item_id: "message",
            delta: "Safe answer",
          },
        ]),
    { type: "response.output_item.done", output_index: 0, item: message },
    {
      type: "response.output_item.added",
      output_index: 2,
      item: {
        id: "safe-tool",
        type: "function_call",
        call_id: "safe-call",
        name: "read",
        arguments: "",
      },
    },
    {
      type: "response.function_call_arguments.delta",
      output_index: 2,
      item_id: "safe-tool",
      delta: safeArguments,
    },
    {
      type: "response.function_call_arguments.done",
      output_index: 2,
      item_id: "safe-tool",
      arguments: safeArguments,
    },
    {
      type: "response.output_item.done",
      output_index: 2,
      item: {
        id: "safe-tool",
        type: "function_call",
        call_id: "safe-call",
        name: "read",
        arguments: safeArguments,
      },
    },
    {
      type: "response.output_item.added",
      output_index: 1,
      item: {
        id: "private-tool",
        type: "function_call",
        call_id: "private-call",
        name: "read",
        arguments: "",
      },
    },
    {
      type: "response.function_call_arguments.delta",
      output_index: 1,
      item_id: "private-tool",
      delta:
        variant === "safe"
          ? '{"path":"allowed/'
          : variant === "encoded-incomplete"
            ? '{"path":"\\u0073ynthetic-'
            : `{"path":"${failureApiKey.slice(0, split)}`,
    },
    {
      type: "response.function_call_arguments.delta",
      output_index: 1,
      item_id: variant === "wrong-item" ? "unrelated-tool" : "private-tool",
      delta:
        variant === "safe"
          ? 'notes.txt"}'
          : variant === "encoded-incomplete"
            ? 'selected-key"'
            : `${failureApiKey.slice(split)}"}`,
    },
  ];

  if (kind === "malformed-completion") {
    events.push({
      type: "response.completed",
      response: { id: "response", status: "completed", output: [] },
    });
  } else if (kind === "incomplete") {
    events.push({
      type: "response.incomplete",
      response: { id: "response", status: "incomplete" },
    });
  } else if (kind === "failed") {
    events.push({
      type: "response.failed",
      response: {
        id: "response",
        status: "failed",
        error: { code: "synthetic_failure", message: "controlled provider failure" },
      },
    });
  }

  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

it("Responses failures omit unvalidated credential argument fragments", async () => {
  const cases = [
    {
      kind: "malformed-completion" as const,
      status: "unknown",
      text: "",
      error: { kind: "protocol", reason: "output-item-count-mismatch" },
    },
    {
      kind: "incomplete" as const,
      status: "incomplete",
      text: "Safe answer",
      error: { kind: "provider-incomplete" },
    },
    {
      kind: "failed" as const,
      status: "failed",
      text: "Safe answer",
      error: {
        kind: "provider",
        code: "synthetic_failure",
        message: "controlled provider failure",
      },
    },
    {
      kind: "eof" as const,
      status: "unknown",
      text: "Safe answer",
      error: { kind: "transport", phase: "stream" },
    },
  ];

  for (const testCase of cases) {
    for (const variant of ["literal", "encoded-incomplete", "wrong-item", "safe"] as const) {
      const result = await requestResponses(
        { selection: { ...selection, apiKey: failureApiKey }, body: { input: "Hello" } },
        async () => failureStream(testCase.kind, variant),
      );
      expect(result).toMatchObject({
        status: variant === "wrong-item" ? "unknown" : testCase.status,
        text: testCase.text,
        toolCalls: [],
        error:
          variant === "wrong-item"
            ? { kind: "protocol", reason: "tool-delta-identity-mismatch" }
            : testCase.error,
      });
      const argumentDeltas = result.events
        .filter((event) => event.type === "response.function_call_arguments.delta")
        .map((event) => {
          const delta = event.payload["delta"];
          if (typeof delta !== "string") throw new Error("Expected a string argument delta");
          return delta;
        })
        .join("");
      expect(argumentDeltas).not.toContain(failureApiKey);
      expect(result.events.some((event) => event.type === "response.output_text.delta")).toBe(
        testCase.text === "Safe answer",
      );
      expect(
        result.events.some(
          (event) =>
            event.type === "response.function_call_arguments.delta" &&
            event.payload["item_id"] === "safe-tool",
        ),
      ).toBe(true);
      expect(
        result.events.some(
          (event) =>
            event.type === "response.function_call_arguments.delta" &&
            event.payload["item_id"] === "private-tool",
        ),
      ).toBe(variant === "safe");
      expect(result.events.some((event) => event.payload["item_id"] === "unrelated-tool")).toBe(
        false,
      );
    }
  }
});

type EmbeddedEventKind = "response.failed" | "response.incomplete" | "error" | "response.updated";

const embeddedCall: ControlObject = {
  id: "safe-tool",
  type: "function_call",
  call_id: "safe-call",
  name: "read",
  arguments: '{"path":"allowed/notes.txt"}',
};
const embeddedUsage = { input_tokens: 11, output_tokens: 7, extension: "native-usage" };

function embeddedOutputStream(
  type: EmbeddedEventKind,
  output: ControlValue | undefined,
  streamedCall: boolean,
): Response {
  const events: ControlObject[] = [
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { id: "message", type: "message" },
    },
    {
      type: "response.output_text.delta",
      output_index: 0,
      content_index: 0,
      item_id: "message",
      delta: "Safe answer",
    },
    { type: "response.reasoning_summary_text.delta", delta: "Safe reasoning" },
  ];
  if (streamedCall) {
    events.push(
      {
        type: "response.output_item.added",
        output_index: 1,
        item: { ...embeddedCall, arguments: "" },
      },
      {
        type: "response.function_call_arguments.delta",
        output_index: 1,
        item_id: "safe-tool",
        delta: embeddedCall["arguments"],
      },
      { type: "response.output_item.done", output_index: 1, item: embeddedCall },
    );
  }
  events.push({
    type,
    response: {
      id: "response",
      status: type === "response.incomplete" ? "incomplete" : "failed",
      ...(output === undefined ? {} : { output }),
      error: { code: "synthetic_failure", message: "controlled provider failure" },
      usage: embeddedUsage,
      opaque: "native-metadata",
    },
  });
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

it("Responses omits unsafe embedded output across retained event forms", async () => {
  const encodedArguments = '{"path":"\\u0073ynthetic-selected-key"}';
  const cases: readonly {
    type: EmbeddedEventKind;
    output: ControlValue;
    streamedCall: boolean;
  }[] = [
    {
      type: "response.failed",
      output: [{ ...embeddedCall, arguments: encodedArguments }],
      streamedCall: false,
    },
    {
      type: "response.incomplete",
      output: [{ ...embeddedCall, arguments: encodedArguments }],
      streamedCall: true,
    },
    {
      type: "error",
      output: [{ ...embeddedCall, arguments: encodedArguments }],
      streamedCall: false,
    },
    {
      type: "response.updated",
      output: [{ ...embeddedCall, arguments: encodedArguments }],
      streamedCall: true,
    },
    { type: "response.failed", output: null, streamedCall: true },
    { type: "response.incomplete", output: [null], streamedCall: false },
    {
      type: "error",
      output: [{ ...embeddedCall, arguments: '{"path":' }],
      streamedCall: true,
    },
    {
      type: "response.updated",
      output: [{ ...embeddedCall, arguments: "[]" }],
      streamedCall: false,
    },
    {
      type: "response.failed",
      output: [{ ...embeddedCall, arguments: null }],
      streamedCall: false,
    },
  ];
  for (const testCase of cases) {
    const result = await requestResponses(
      { selection: { ...selection, apiKey: failureApiKey }, body: { input: "Hello" } },
      async () => embeddedOutputStream(testCase.type, testCase.output, testCase.streamedCall),
    );
    expect(result).toMatchObject({
      status:
        testCase.type === "response.updated"
          ? "unknown"
          : testCase.type === "response.incomplete"
            ? "incomplete"
            : "failed",
      text: "Safe answer",
      toolCalls: [],
      error:
        testCase.type === "response.updated"
          ? { kind: "transport", phase: "stream" }
          : testCase.type === "response.incomplete"
            ? { kind: "provider-incomplete" }
            : {
                kind: "provider",
                code: "synthetic_failure",
                message: "controlled provider failure",
              },
      usage: testCase.type === "response.updated" ? null : { input_tokens: 11, output_tokens: 7 },
    });
    expect(result.events.some((event) => event.type === testCase.type)).toBe(false);
    expect(
      result.events
        .filter((event) => event.type === "response.output_text.delta")
        .map((event) => event.payload),
    ).toEqual([
      {
        type: "response.output_text.delta",
        output_index: 0,
        content_index: 0,
        item_id: "message",
        delta: "Safe answer",
      },
    ]);
    expect(
      result.events
        .filter((event) => event.type === "response.reasoning_summary_text.delta")
        .map((event) => event.payload["delta"]),
    ).toEqual(["Safe reasoning"]);
    expect(
      result.events
        .filter((event) => event.type === "response.function_call_arguments.delta")
        .map((event) => ({
          itemId: event.payload["item_id"],
          arguments: event.payload["delta"],
        })),
    ).toEqual(
      testCase.streamedCall
        ? [{ itemId: "safe-tool", arguments: '{"path":"allowed/notes.txt"}' }]
        : [],
    );
    const retainedArguments: ControlValue[] = [];
    expect(result.events.length).toBeGreaterThan(0);
    for (const event of result.events) {
      const forms = [
        event.payload,
        parseControlFrame(new TextEncoder().encode(`${event.data}\n`)).value,
        parseControlFrame(new TextEncoder().encode(`${event.raw.slice(6).trim()}\n`)).value,
      ];
      expect(forms[1]).toEqual(forms[0]);
      expect(forms[2]).toEqual(forms[0]);
      for (const form of forms) expect(JSON.stringify(form)).not.toContain(failureApiKey);
      if (event.type === "response.function_call_arguments.delta") {
        const args = event.payload["delta"];
        if (typeof args !== "string") throw new Error("Expected complete safe arguments");
        retainedArguments.push(parseControlFrame(new TextEncoder().encode(`${args}\n`)).value);
      }
    }
    expect(retainedArguments).toEqual(testCase.streamedCall ? [{ path: "allowed/notes.txt" }] : []);
  }
});

it("Responses preserves clean embedded output on non-completed streams", async () => {
  for (const type of [
    "response.failed",
    "response.incomplete",
    "error",
    "response.updated",
  ] as const) {
    const args = '{"path":"\\u0061llowed/terminal.txt"}';
    const output = [{ ...embeddedCall, arguments: args }];
    const result = await requestResponses(
      { selection: { ...selection, apiKey: failureApiKey }, body: { input: "Hello" } },
      async () => embeddedOutputStream(type, output, true),
    );
    expect(result).toMatchObject({
      status:
        type === "response.updated"
          ? "unknown"
          : type === "response.incomplete"
            ? "incomplete"
            : "failed",
      text: "Safe answer",
      error:
        type === "response.updated"
          ? { kind: "transport", phase: "stream" }
          : type === "response.incomplete"
            ? { kind: "provider-incomplete" }
            : {
                kind: "provider",
                code: "synthetic_failure",
                message: "controlled provider failure",
              },
    });
    expect(result.events.some((event) => event.payload["delta"] === "Safe reasoning")).toBe(true);
    const event = result.events.at(-1);
    if (!event) throw new Error("Expected retained terminal provenance");
    expect(event.type).toBe(type);
    for (const form of [
      event.payload,
      parseControlFrame(new TextEncoder().encode(`${event.data}\n`)).value,
      parseControlFrame(new TextEncoder().encode(`${event.raw.slice(6).trim()}\n`)).value,
    ]) {
      expect(form).toEqual(event.payload);
      expect(form).toMatchObject({
        response: { output, usage: embeddedUsage, opaque: "native-metadata" },
      });
      expect(JSON.stringify(form)).not.toContain(failureApiKey);
      const response = (form as ControlObject)["response"] as ControlObject;
      const items = response["output"];
      if (!Array.isArray(items)) throw new Error("Expected retained embedded output");
      const retainedArgs = (items[0] as ControlObject)["arguments"];
      if (typeof retainedArgs !== "string") throw new Error("Expected retained tool arguments");
      expect(parseControlFrame(new TextEncoder().encode(`${retainedArgs}\n`)).value).toEqual({
        path: "allowed/terminal.txt",
      });
    }
  }
  const result = await requestResponses(
    { selection: { ...selection, apiKey: failureApiKey }, body: { input: "Hello" } },
    async () => embeddedOutputStream("response.incomplete", undefined, false),
  );
  expect(result).toMatchObject({
    status: "incomplete",
    text: "Safe answer",
    error: { kind: "provider-incomplete" },
  });
  expect(result.events.at(-1)?.type).toBe("response.incomplete");
});

it("Responses refuses credential-bearing completed projections without retaining reconstructable tool fragments", async () => {
  const escaped = JSON.stringify(apiKey).slice(1, -1);
  const unicodeArguments = JSON.stringify({ path: apiKey }).replaceAll(
    "synthetic",
    "\\u0073ynthetic",
  );
  for (const options of [
    { id: apiKey },
    { metadata: apiKey },
    { usage: apiKey },
    { annotation: escaped },
    { args: JSON.stringify({ path: apiKey }) },
    { args: unicodeArguments },
    { metadata: JSON.stringify({ [apiKey]: "value" }) },
  ]) {
    let calls = 0;
    const result = await requestResponses({ selection, body: { input: "Hello" } }, async () => {
      calls++;
      return completedStream(options);
    });
    expect(calls).toBe(1);
    expect(result).toMatchObject({
      status: "unknown",
      accountId: selection.accountId,
      model: selection.model,
      error: { kind: "protocol", reason: "credential-reflected-in-response" },
      toolCalls: [],
      events: [],
    });
    expect(JSON.stringify(result)).not.toContain(escaped);
    expect(result.text).toBe("Safe answer");
    const expectedUsage =
      options.id || options.metadata || options.usage || options.args === unicodeArguments
        ? { input_tokens: 11, output_tokens: 7 }
        : null;
    expect(result.usage).toEqual(expectedUsage);
  }
});

it("Responses keeps benign completed native provenance, fragmented tools and reported usage", async () => {
  const args = JSON.stringify({ path: "allowed/notes.txt" });
  const result = await requestResponses({ selection, body: { input: "Hello" } }, async () =>
    completedStream({ args }),
  );
  expect(result).toMatchObject({
    status: "completed",
    text: "Safe answer",
    usage: { input_tokens: 11, output_tokens: 7, extension: "benign" },
  });
  expect(result.toolCalls[0]?.arguments).toBe(args);
  expect(result.events.at(-1)?.payload["response"]).toMatchObject({
    opaque: "native-metadata",
    output: [{ content: [{ annotations: [{ source: "native-source" }] }] }, { arguments: args }],
  });
});

it("Responses refuses literal credentials split across tool argument events", async () => {
  const literalKey = "synthetic-selected-literal-key";
  const result = await requestResponses(
    { selection: { ...selection, apiKey: literalKey }, body: { input: "Hello" } },
    async () => completedStream({ args: JSON.stringify({ path: literalKey }) }),
  );
  expect(result).toMatchObject({
    status: "unknown",
    text: "Safe answer",
    events: [],
    toolCalls: [],
  });
});

it("Responses refuses confidential selection identifiers before transport and preserves safe provenance", async () => {
  const escaped = JSON.stringify(apiKey).slice(1, -1);
  for (const selected of [
    { ...selection, accountId: `account:${apiKey}` },
    { ...selection, model: `model:${apiKey}` },
    { ...selection, accountId: `account:${escaped}`, model: `model:${escaped}` },
  ]) {
    let calls = 0;
    await expect(
      requestResponses({ selection: selected, body: { input: "Hello" } }, async () => {
        calls++;
        return completedStream({ metadata: apiKey });
      }),
    ).rejects.toEqual(new TypeError("provider identity must not contain the API key"));
    expect(calls).toBe(0);
  }

  let calls = 0;
  const result = await requestResponses({ selection, body: { input: "Hello" } }, async () => {
    calls++;
    return completedStream({ metadata: apiKey });
  });
  expect(calls).toBe(1);
  expect(result).toMatchObject({
    status: "unknown",
    text: "Safe answer",
    events: [],
    toolCalls: [],
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
    usage: { input_tokens: 11, output_tokens: 7 },
    accountId: selection.accountId,
    model: selection.model,
  });
  expect(JSON.stringify(result)).not.toContain(escaped);
});
