import type { AssistantMessageEvent, Context, Model, Usage } from "@synthryn/sypi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { streamProxy } from "../src/proxy.ts";

const model: Model<"openai-responses"> = {
  id: "proxy-test",
  name: "Proxy Test",
  api: "openai-responses",
  provider: "openai",
  baseUrl: "https://provider.example/v1",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 8_192,
  maxTokens: 2_048,
};

const context: Context = { messages: [] };
const usage: Usage = {
  input: 1,
  output: 2,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 3,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function mockProxyBody(body: string): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body, { headers: { "content-type": "text/event-stream" } })),
  );
}

async function collectEvents(events: unknown[]): Promise<AssistantMessageEvent[]> {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return collectProxyBody(body);
}

async function collectProxyBody(body: string): Promise<AssistantMessageEvent[]> {
  mockProxyBody(body);
  return collectStream(
    streamProxy(model, context, {
      authToken: "relay-token",
      proxyUrl: "https://relay.example",
    }),
  );
}

async function collectOpenEvents(
  events: unknown[],
): Promise<{ events: AssistantMessageEvent[]; cancel: ReturnType<typeof vi.fn> }> {
  return collectOpenBody(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
}

async function collectOpenBody(
  data: string,
): Promise<{ events: AssistantMessageEvent[]; cancel: ReturnType<typeof vi.fn> }> {
  const cancel = vi.fn<() => void>();
  const encoded = new TextEncoder().encode(data);
  let sent = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (sent) {
          controller.close();
          return;
        }
        sent = true;
        controller.enqueue(encoded);
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body)),
  );
  return {
    events: await collectStream(
      streamProxy(model, context, {
        authToken: "relay-token",
        proxyUrl: "https://relay.example",
      }),
    ),
    cancel,
  };
}

async function collectStream(
  stream: ReturnType<typeof streamProxy>,
): Promise<AssistantMessageEvent[]> {
  const received: AssistantMessageEvent[] = [];
  for await (const event of stream) {
    received.push(event);
  }
  return received;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamProxy relay protocol", () => {
  it("reconstructs valid text, thinking, and tool call events", async () => {
    const events = await collectEvents([
      { type: "start" },
      { type: "text_start", contentIndex: 0 },
      { type: "text_delta", contentIndex: 0, delta: "hello" },
      { type: "text_end", contentIndex: 0, contentSignature: "text-signature" },
      { type: "thinking_start", contentIndex: 1 },
      { type: "thinking_delta", contentIndex: 1, delta: "thought" },
      { type: "thinking_end", contentIndex: 1, contentSignature: "thinking-signature" },
      { type: "toolcall_start", contentIndex: 2, id: "call-1", toolName: "lookup" },
      { type: "toolcall_delta", contentIndex: 2, delta: '{"query":"weather"}' },
      { type: "toolcall_end", contentIndex: 2 },
      { type: "done", reason: "toolUse", usage },
    ]);

    expect(events.map((event) => event.type)).toEqual([
      "start",
      "text_start",
      "text_delta",
      "text_end",
      "thinking_start",
      "thinking_delta",
      "thinking_end",
      "toolcall_start",
      "toolcall_delta",
      "toolcall_end",
      "done",
    ]);
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    if (done?.type !== "done") throw new Error("Expected done event");
    expect(done.message.content).toEqual([
      { type: "text", text: "hello", textSignature: "text-signature" },
      { type: "thinking", thinking: "thought", thinkingSignature: "thinking-signature" },
      { type: "toolCall", id: "call-1", name: "lookup", arguments: { query: "weather" } },
    ]);
  });

  it.each([
    ["non-object", null, "Invalid proxy event"],
    ["unknown type", { type: "unknown" }, "Invalid proxy event"],
    ["unexpected field", { type: "start", extra: true }, "Invalid proxy event"],
    ["negative index", { type: "text_start", contentIndex: -1 }, "Invalid proxy event"],
    ["fractional index", { type: "text_start", contentIndex: 0.5 }, "Invalid proxy event"],
    ["non-numeric index", { type: "text_start", contentIndex: "__proto__" }, "Invalid proxy event"],
    [
      "sparse index",
      { type: "text_start", contentIndex: 4_294_967_294 },
      "Invalid proxy content index",
    ],
  ])("rejects %s before sparse content mutation", async (_name, event, errorMessage) => {
    const events = await collectEvents([event]);

    expect(events).toHaveLength(1);
    const failure = events[0];
    expect(failure?.type).toBe("error");
    if (failure?.type !== "error") throw new Error("Expected error event");
    expect(failure.error.content).toEqual([]);
    expect(failure.error.errorMessage).toBe(errorMessage);
  });

  it("reports malformed JSON without reflecting relay data", async () => {
    const result = await collectOpenBody('data: {"secret":"relay-token",oops}\n\n');

    const failure = result.events[0];
    expect(failure?.type).toBe("error");
    if (failure?.type !== "error") throw new Error("Expected error event");
    expect(failure.error.errorMessage).toBe("Invalid proxy event");
    expect(failure.error.errorMessage).not.toContain("relay-token");
    expect(result.cancel).toHaveBeenCalledWith("Proxy stream failed");
  });

  it("resolves a premature EOF as a terminal error", async () => {
    mockProxyBody("");
    const result = await streamProxy(model, context, {
      authToken: "relay-token",
      proxyUrl: "https://relay.example",
    }).result();

    expect(result.stopReason).toBe("error");
    expect(result.errorMessage).toBe("Proxy stream ended before terminal event");
  });

  it.each([
    ["malformed", '{"query":'],
    ["array", "[]"],
    ["null", "null"],
    ["primitive", '"query"'],
  ])("rejects %s tool arguments at finalization", async (_name, toolArguments) => {
    const events = await collectEvents([
      { type: "toolcall_start", contentIndex: 0, id: "call-1", toolName: "lookup" },
      { type: "toolcall_delta", contentIndex: 0, delta: toolArguments },
      { type: "toolcall_end", contentIndex: 0 },
    ]);

    const failure = events.at(-1);
    expect(failure?.type).toBe("error");
    if (failure?.type !== "error") throw new Error("Expected error event");
    expect(failure.error.errorMessage).toBe("Invalid proxy tool arguments");
  });

  it("rejects done with unfinished tool arguments", async () => {
    const events = await collectEvents([
      { type: "toolcall_start", contentIndex: 0, id: "call-1", toolName: "lookup" },
      { type: "toolcall_delta", contentIndex: 0, delta: '{"query":' },
      { type: "done", reason: "toolUse", usage },
    ]);

    expect(events.map((event) => event.type)).toEqual([
      "toolcall_start",
      "toolcall_delta",
      "error",
    ]);
    const failure = events.at(-1);
    if (failure?.type !== "error") throw new Error("Expected error event");
    expect(failure.reason).toBe("error");
    expect(failure.error.errorMessage).toBe("Invalid proxy tool arguments");
  });

  it("rejects tool-call end without a matching start", async () => {
    const events = await collectEvents([{ type: "toolcall_end", contentIndex: 0 }]);

    const failure = events.at(-1);
    if (failure?.type !== "error") throw new Error("Expected error event");
    expect(failure.error.errorMessage).toBe("Invalid proxy tool arguments");
    expect(failure.error.content).toEqual([]);
  });

  it("rejects tool-call delta after finalization", async () => {
    const events = await collectEvents([
      { type: "toolcall_start", contentIndex: 0, id: "call-1", toolName: "lookup" },
      { type: "toolcall_delta", contentIndex: 0, delta: "{}" },
      { type: "toolcall_end", contentIndex: 0 },
      { type: "toolcall_delta", contentIndex: 0, delta: '{"extra":true}' },
    ]);

    expect(events.map((event) => event.type)).toEqual([
      "toolcall_start",
      "toolcall_delta",
      "toolcall_end",
      "error",
    ]);
    const failure = events.at(-1);
    if (failure?.type !== "error") throw new Error("Expected error event");
    expect(failure.error.errorMessage).toBe("Invalid proxy tool arguments");
    expect(failure.error.content).toEqual([
      { type: "toolCall", id: "call-1", name: "lookup", arguments: {} },
    ]);
  });

  it("stops and cancels the response reader after done", async () => {
    const result = await collectOpenEvents([
      { type: "text_start", contentIndex: 0 },
      { type: "text_delta", contentIndex: 0, delta: "before" },
      { type: "done", reason: "stop", usage },
      { type: "text_delta", contentIndex: 0, delta: "after" },
      { type: "toolcall_start", contentIndex: 1, id: "call-1", toolName: "lookup" },
      { type: "toolcall_delta", contentIndex: 1, delta: "{}" },
    ]);

    expect(result.events.map((event) => event.type)).toEqual(["text_start", "text_delta", "done"]);
    const terminal = result.events.at(-1);
    if (terminal?.type !== "done") throw new Error("Expected done event");
    expect(terminal.message.content).toEqual([{ type: "text", text: "before" }]);
    expect(result.cancel).toHaveBeenCalledWith("Proxy stream terminated");
  });

  it("stops and cancels the response reader after relay error", async () => {
    const result = await collectOpenEvents([
      { type: "text_start", contentIndex: 0 },
      { type: "text_delta", contentIndex: 0, delta: "before" },
      { type: "error", reason: "error", errorMessage: "relay failed", usage },
      { type: "text_delta", contentIndex: 0, delta: "after" },
    ]);

    expect(result.events.map((event) => event.type)).toEqual(["text_start", "text_delta", "error"]);
    const terminal = result.events.at(-1);
    if (terminal?.type !== "error") throw new Error("Expected error event");
    expect(terminal.error.content).toEqual([{ type: "text", text: "before" }]);
    expect(terminal.error.errorMessage).toBe("relay failed");
    expect(result.cancel).toHaveBeenCalledWith("Proxy stream terminated");
  });

  it("cancels the active response reader when aborted", async () => {
    const readStarted = Promise.withResolvers<void>();
    const cancel = vi.fn<() => void>();
    const body = new ReadableStream<Uint8Array>(
      {
        pull: () => readStarted.resolve(),
        cancel,
      },
      { highWaterMark: 0 },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body)),
    );
    const abort = new AbortController();
    const stream = streamProxy(model, context, {
      authToken: "relay-token",
      proxyUrl: "https://relay.example",
      signal: abort.signal,
    });
    await readStarted.promise;

    abort.abort();
    const events = await collectStream(stream);

    expect(cancel).toHaveBeenCalledWith("Request aborted by user");
    const failure = events.at(-1);
    expect(failure?.type).toBe("error");
    if (failure?.type !== "error") throw new Error("Expected error event");
    expect(failure.reason).toBe("aborted");
  });
});
