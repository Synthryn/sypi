import { expect, it } from "vitest";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import {
  captureChatCompletionsOptions,
  requestChatCompletions,
} from "../../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";

const selection = {
  accountId: "stepfun-account",
  apiKey: "synthetic-stepfun-key",
  model: "selected-stepfun-model",
};
const body: ControlObject = { messages: [{ role: "user", content: "Read the note." }] };
function chunk(delta: ControlObject, finish = "", count = 1): ControlObject {
  return {
    id: "stepfun-response",
    object: "chat.completion.chunk",
    created: 1800000000,
    model: selection.model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    usage: {
      prompt_tokens: 4,
      cached_tokens: 2,
      completion_tokens: count,
      total_tokens: 4 + count,
    },
  };
}
function stream(events: readonly ControlObject[], done = true): Response {
  const bytes = new TextEncoder().encode(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") +
      (done ? "data: [DONE]\n\n" : ""),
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
        offset = Math.min(offset + 3, bytes.length);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}
it("StepFun fragmented SSE preserves general reasoning, tools and final cumulative usage", async () => {
  let sends = 0;
  const result = await requestChatCompletions(
    { selection, service: "stepfun", body },
    async (input, init) => {
      sends++;
      expect(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      ).toBe("https://api.stepfun.ai/v1/chat/completions");
      expect(init?.redirect).toBe("manual");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${selection.apiKey}`);
      expect(JSON.parse(init?.body as string)).toEqual({
        ...body,
        model: selection.model,
        stream: true,
      });
      return stream([
        chunk({
          role: "",
          reasoning: "Inspect ",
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
            role: "",
            reasoning: "safely.",
            content: "it.",
            tool_calls: [{ index: 0, function: { name: "ad", arguments: '"note.txt"}' } }],
          },
          "tool_calls",
          3,
        ),
      ]);
    },
  );
  expect(result).toMatchObject({
    status: "completed",
    provider: "stepfun-chat-completions",
    text: "Read it.",
    reasoningContent: "Inspect safely.",
    toolCalls: [{ callId: "read-call", name: "read", arguments: '{"path":"note.txt"}' }],
    usage: { prompt_tokens: 4, cached_tokens: 2, completion_tokens: 3, total_tokens: 7 },
  });
  expect(sends).toBe(1);
});
it("StepFun fails closed on role, usage, alternate reasoning and a missing finish", async () => {
  const cases = [
    [chunk({ role: "user" }, "stop")],
    [chunk({ content: "A" }, "", 2), chunk({ content: "B" }, "stop", 1)],
    [
      {
        ...chunk({ content: "A" }, "stop"),
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 9 },
      },
    ],
    [chunk({ reasoning_content: "alternate" }, "stop")],
    [chunk({ reasoning: null }, "stop")],
    [chunk({ content: "unfinished" })],
  ];
  for (const events of cases) {
    const result = await requestChatCompletions({ selection, service: "stepfun", body }, async () =>
      stream(events),
    );
    expect(result).toMatchObject({ status: "unknown", error: { kind: "protocol" } });
  }
  const missingDone = await requestChatCompletions(
    { selection, service: "stepfun", body },
    async () => stream([chunk({ content: "OK" }, "stop")], false),
  );
  expect(missingDone.status).not.toBe("completed");
});
it("StepFun refuses unsupported input before send and never forwards, shortens or retries", async () => {
  let sends = 0;
  const original = JSON.stringify(body);
  const fetcher: typeof fetch = async () => {
    sends++;
    return new Response(null, { status: 307, headers: { location: "https://other.invalid" } });
  };
  expect(() =>
    captureChatCompletionsOptions({ service: "stepfun", thinking: { enabled: true } }),
  ).toThrow("service-specific reasoning options require their matching service");
  for (const [invalid, expectedMessage] of [
    [
      { ...body, reasoning_format: "deepseek-style" },
      "chat completions supports only selected text messages and function tools",
    ],
    [
      { ...body, reasoning_effort: "high" },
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
  ] satisfies [ControlObject, string][])
    await expect(
      requestChatCompletions({ selection, service: "stepfun", body: invalid }, fetcher),
    ).rejects.toThrow(expectedMessage);
  expect(sends).toBe(0);
  expect(
    await requestChatCompletions({ selection, service: "stepfun", body }, fetcher),
  ).toMatchObject({ status: "rejected", error: { kind: "redirect" } });
  expect(sends).toBe(1);
  const overflow = await requestChatCompletions(
    { selection, service: "stepfun", body },
    async (_input, init) => {
      sends++;
      expect(JSON.parse(init?.body as string)["messages"]).toEqual(body["messages"]);
      return stream([{ error: { code: "context_length_exceeded", message: "Too long" } }]);
    },
  );
  expect(overflow).toMatchObject({ status: "failed", error: { code: "context_length_exceeded" } });
  expect(sends).toBe(2);
  expect(JSON.stringify(body)).toBe(original);
  const reflected = await requestChatCompletions(
    { selection, service: "stepfun", body },
    async () => stream([chunk({ reasoning: selection.apiKey }, "stop")]),
  );
  expect(reflected).toMatchObject({
    status: "unknown",
    text: "",
    events: [],
    toolCalls: [],
    usage: null,
    error: { reason: "credential-reflected-in-response" },
  });
  expect(JSON.stringify(reflected)).not.toContain(selection.apiKey);
  const defaultResult = await requestChatCompletions({ selection, body }, async (input) => {
    expect(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
    return stream([chunk({ content: "OK" }, "stop")]);
  });
  expect(defaultResult).toMatchObject({ status: "completed", provider: "openai-chat-completions" });
});

it("StepFun aborted transport reports cancellation without another request", async () => {
  const controller = new AbortController();
  let sends = 0;
  let cancelled = false;
  const result = await requestChatCompletions(
    {
      selection,
      service: "stepfun",
      body,
      signal: controller.signal,
      onProgress: () => controller.abort(),
    },
    async () => {
      sends++;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(reader) {
            controller.signal.addEventListener(
              "abort",
              () => {
                cancelled = true;
                reader.error(new DOMException("Aborted", "AbortError"));
              },
              { once: true },
            );
            reader.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify(chunk({ content: "partial" }))}\n\n`,
              ),
            );
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
  expect(result).toMatchObject({ status: "unknown", error: { kind: "cancelled" } });
  expect(sends).toBe(1);
  expect(cancelled).toBe(true);
});

it("StepFun reflection refusals remove contaminated fields and raw events including fragmented reasoning and tools", async () => {
  const split = Math.floor(selection.apiKey.length / 2);
  const cases = [
    {
      field: "fragmented reasoning",
      retainsUsage: true,
      events: [
        chunk({ reasoning: selection.apiKey.slice(0, split) }),
        chunk({ reasoning: selection.apiKey.slice(split) }, "stop", 2),
      ],
    },
    { field: "text", retainsUsage: false, events: [chunk({ content: selection.apiKey }, "stop")] },
    {
      field: "fragmented tool arguments",
      retainsUsage: true,
      events: [
        chunk({
          tool_calls: [
            {
              index: 0,
              id: "call",
              type: "function",
              function: { name: "read", arguments: '{"path":"' + selection.apiKey.slice(0, split) },
            },
          ],
        }),
        chunk(
          {
            tool_calls: [
              { index: 0, function: { arguments: selection.apiKey.slice(split) + '"}' } },
            ],
          },
          "tool_calls",
          2,
        ),
      ],
    },
    {
      field: "metadata",
      retainsUsage: false,
      events: [
        { ...chunk({ content: "safe" }, "stop"), metadata: { reflected: selection.apiKey } },
      ],
    },
    {
      field: "provider error",
      retainsUsage: false,
      events: [{ error: { code: selection.apiKey, message: selection.apiKey } }],
    },
    {
      field: "usage",
      retainsUsage: false,
      events: [{ ...chunk({ content: "safe" }, "stop"), usage: { reflected: selection.apiKey } }],
    },
  ] satisfies { field: string; retainsUsage: boolean; events: ControlObject[] }[];
  for (const { field, events, retainsUsage } of cases) {
    const result = await requestChatCompletions({ selection, service: "stepfun", body }, async () =>
      stream(events),
    );
    expect(result, field).toMatchObject({
      status: "unknown",
      text: "",
      events: [],
      toolCalls: [],
      error: { reason: "credential-reflected-in-response" },
    });
    expect(result.usage, field).toEqual(
      retainsUsage
        ? { prompt_tokens: 4, cached_tokens: 2, completion_tokens: 2, total_tokens: 6 }
        : null,
    );
    expect(result).not.toHaveProperty("reasoningContent");
    expect(JSON.stringify(result)).not.toContain(selection.apiKey);
  }
});

it.each([
  {
    ending: "malformed terminal arguments",
    finish: "tool_calls",
    done: true,
    providerError: false,
  },
  { ending: "length finish", finish: "length", done: true, providerError: false },
  { ending: "content filter finish", finish: "content_filter", done: true, providerError: false },
  { ending: "provider error", finish: "", done: true, providerError: true },
  { ending: "missing terminal at EOF", finish: "", done: false, providerError: false },
])(
  "StepFun minimizes unfinalized tool fragments on $ending and preserves safe partial data",
  async ({ finish, done, providerError }) => {
    for (const reflected of [true, false]) {
      let sends = 0;
      const events = [
        chunk({
          content: "Safe partial answer.",
          reasoning: "Safe partial reasoning.",
          tool_calls: [
            {
              index: 0,
              id: "read-call",
              type: "function",
              function: {
                name: "read",
                arguments: '{"path":"synthetic-',
              },
            },
          ],
        }),
        chunk(
          {
            tool_calls: [
              {
                index: 0,
                function: {
                  arguments: reflected ? "stepfun-key" : "note.txt",
                },
              },
            ],
          },
          finish,
          2,
        ),
      ];
      if (providerError)
        events.push({ error: { code: "context_length_exceeded", message: "Too long" } });
      const result = await requestChatCompletions(
        { selection, service: "stepfun", body },
        async () => {
          sends++;
          return stream(events, done);
        },
      );
      expect(result.text).toBe("Safe partial answer.");
      expect(result.reasoningContent).toBe("Safe partial reasoning.");
      expect(result.accountId).toBe(selection.accountId);
      expect(result.model).toBe(selection.model);
      expect(result.usage).toEqual({
        prompt_tokens: 4,
        cached_tokens: 2,
        completion_tokens: 2,
        total_tokens: 6,
      });
      expect(result.events).toEqual([]);
      const unreadable = !reflected && finish === "tool_calls";
      expect(result.toolCalls).toEqual(
        unreadable
          ? [
              {
                itemId: "read-call",
                callId: "read-call",
                name: "read",
                arguments: "{}",
                unreadable: true,
              },
            ]
          : [],
      );
      expect(JSON.stringify(result)).not.toContain("synthetic-");
      const expectedOutcome = reflected
        ? {
            status: "unknown",
            error: { kind: "protocol", reason: "credential-reflected-in-response" },
          }
        : finish === "length" || finish === "content_filter"
          ? { status: "incomplete", error: { kind: "provider-incomplete", reason: finish } }
          : providerError
            ? {
                status: "failed",
                error: { kind: "provider", code: "context_length_exceeded", message: "Too long" },
              }
            : done
              ? { status: "completed" }
              : { status: "unknown", error: { kind: "transport", phase: "stream" } };
      expect(result).toMatchObject(expectedOutcome);
      expect(JSON.stringify(result)).not.toContain(selection.apiKey);
      expect(sends).toBe(1);
    }
  },
);

it("StepFun discards rejected tool suffixes that never reach the accepted argument buffer", async () => {
  let sends = 0;
  const result = await requestChatCompletions({ selection, service: "stepfun", body }, async () => {
    sends++;
    return stream([
      chunk({
        content: "Safe partial answer.",
        reasoning: "Safe partial reasoning.",
        tool_calls: [
          {
            index: 0,
            id: "read-call",
            type: "function",
            function: { name: "read", arguments: '{"path":"synthetic-' },
          },
        ],
      }),
      chunk(
        { tool_calls: [{ index: 0, function: { arguments: 'stepfun-key"}', unexpected: true } }] },
        "tool_calls",
        2,
      ),
    ]);
  });
  expect(result).toMatchObject({
    status: "unknown",
    text: "Safe partial answer.",
    reasoningContent: "Safe partial reasoning.",
    error: { kind: "protocol", reason: "unsupported-function-delta-field" },
  });
  expect(result.usage).toEqual({
    prompt_tokens: 4,
    cached_tokens: 2,
    completion_tokens: 2,
    total_tokens: 6,
  });
  expect(result.events).toEqual([]);
  expect(result.toolCalls).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(selection.apiKey);
  expect(sends).toBe(1);
});

it("StepFun detects fragmented tool names before call finalization", async () => {
  let sends = 0;
  const result = await requestChatCompletions({ selection, service: "stepfun", body }, async () => {
    sends++;
    return stream([
      chunk({
        content: "Safe partial answer.",
        reasoning: "Safe partial reasoning.",
        tool_calls: [
          {
            index: 0,
            id: "read-call",
            type: "function",
            function: { name: "synthetic-", arguments: "{}" },
          },
        ],
      }),
      chunk({ tool_calls: [{ index: 0, function: { name: "stepfun-key" } }] }, "length", 2),
    ]);
  });
  expect(result).toMatchObject({
    status: "unknown",
    text: "Safe partial answer.",
    reasoningContent: "Safe partial reasoning.",
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
  });
  expect(result.usage).toEqual({
    prompt_tokens: 4,
    cached_tokens: 2,
    completion_tokens: 2,
    total_tokens: 6,
  });
  expect(result.events).toEqual([]);
  expect(result.toolCalls).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(selection.apiKey);
  expect(sends).toBe(1);
});

it.each([false, true])(
  "StepFun minimizes partial tool streams on transport failure with abort=%s",
  async (abort) => {
    for (const reflected of [true, false]) {
      const controller = new AbortController();
      let sends = 0;
      let emitted = false;
      let ended = false;
      const bytes = new TextEncoder().encode(
        [
          chunk({
            content: "Safe partial answer.",
            reasoning: "Safe partial reasoning.",
            tool_calls: [
              {
                index: 0,
                id: "read-call",
                type: "function",
                function: { name: "read", arguments: '{"path":"synthetic-' },
              },
            ],
          }),
          chunk(
            {
              tool_calls: [
                { index: 0, function: { arguments: reflected ? "stepfun-key" : "note.txt" } },
              ],
            },
            "",
            2,
          ),
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
      );
      const responseBody = new ReadableStream<Uint8Array>({
        pull(reader) {
          if (!emitted) {
            emitted = true;
            reader.enqueue(bytes);
            return;
          }
          ended = true;
          if (abort) controller.abort();
          reader.error(new TypeError("Synthetic transport failure"));
        },
      });
      const result = await requestChatCompletions(
        { selection, service: "stepfun", body, signal: controller.signal },
        async () => {
          sends++;
          return new Response(responseBody, { headers: { "content-type": "text/event-stream" } });
        },
      );
      expect(result).toMatchObject({
        status: "unknown",
        text: "Safe partial answer.",
        reasoningContent: "Safe partial reasoning.",
      });
      expect(result).toMatchObject(
        reflected
          ? { error: { kind: "protocol", reason: "credential-reflected-in-response" } }
          : { error: { kind: abort ? "cancelled" : "transport", phase: "stream" } },
      );
      expect(result.usage).toEqual({
        prompt_tokens: 4,
        cached_tokens: 2,
        completion_tokens: 2,
        total_tokens: 6,
      });
      expect(result.events).toEqual([]);
      expect(result.toolCalls).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(selection.apiKey);
      expect(sends).toBe(1);
      expect(ended).toBe(true);
      expect(responseBody.locked).toBe(false);
    }
  },
);

it.each(["text", "reasoning"] as const)(
  "StepFun omits contaminated %s while preserving the independent safe field",
  async (field) => {
    let sends = 0;
    const result = await requestChatCompletions(
      { selection, service: "stepfun", body },
      async () => {
        sends++;
        return stream([
          chunk({
            content: field === "text" ? "synthetic-" : "Safe partial answer.",
            reasoning: field === "reasoning" ? "synthetic-" : "Safe partial reasoning.",
          }),
          chunk(
            field === "text" ? { content: "stepfun-key" } : { reasoning: "stepfun-key" },
            "stop",
            2,
          ),
        ]);
      },
    );
    expect(result).toMatchObject({
      status: "unknown",
      error: { kind: "protocol", reason: "credential-reflected-in-response" },
    });
    expect(result.text).toBe(field === "text" ? "" : "Safe partial answer.");
    const expectedReasoning = field === "reasoning" ? undefined : "Safe partial reasoning.";
    expect(result.reasoningContent).toBe(expectedReasoning);
    expect(Object.hasOwn(result, "reasoningContent")).toBe(field !== "reasoning");
    expect(result.usage).toEqual({
      prompt_tokens: 4,
      cached_tokens: 2,
      completion_tokens: 2,
      total_tokens: 6,
    });
    expect(result.events).toEqual([]);
    expect(result.toolCalls).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(selection.apiKey);
    expect(sends).toBe(1);
  },
);

it("StepFun retains only previously validated usage when a later frame is refused", async () => {
  for (const reflected of [true, false]) {
    let sends = 0;
    const refused = reflected
      ? {
          ...chunk({ content: "Unaccepted text." }, "stop", 9),
          metadata: { reflected: selection.apiKey },
        }
      : {
          ...chunk({ content: "Unaccepted text." }, "stop", 9),
          usage: {
            prompt_tokens: 4,
            cached_tokens: 2,
            completion_tokens: 9,
            total_tokens: 99,
          },
        };
    const result = await requestChatCompletions(
      { selection, service: "stepfun", body },
      async () => {
        sends++;
        return stream([
          chunk({ content: "Safe partial answer.", reasoning: "Safe partial reasoning." }),
          refused,
        ]);
      },
    );
    expect(result).toMatchObject({
      status: "unknown",
      text: "Safe partial answer.",
      reasoningContent: "Safe partial reasoning.",
      error: {
        kind: "protocol",
        reason: reflected ? "credential-reflected-in-response" : "malformed-usage",
      },
    });
    expect(result.usage).toEqual({
      prompt_tokens: 4,
      cached_tokens: 2,
      completion_tokens: 1,
      total_tokens: 5,
    });
    expect(result.events).toEqual([]);
    expect(result.toolCalls).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(selection.apiKey);
    expect(sends).toBe(1);
  }
});
