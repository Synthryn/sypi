import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { requestBedrockConverse } from "./bedrock-converse.ts";

const selection = () => ({
  accountId: "bedrock-account-synthetic",
  apiKey: "synthetic-bedrock-bearer-key",
  region: "us-east-1",
  model: "us.anthropic.claude-sonnet-4-6:0",
});

const body = () =>
  ({
    messages: [{ role: "user", content: [{ text: "read notes.md" }] }],
    toolConfig: {
      tools: [{ toolSpec: { name: "read_file", inputSchema: { json: { type: "object" } } } }],
    },
    inferenceConfig: { maxTokens: 256 },
    additionalModelRequestFields: { providerOption: { retained: true } },
  }) satisfies ControlObject;

function stringHeader(name: string, value: string): Uint8Array {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(name);
  const valueBytes = encoder.encode(value);
  const bytes = new Uint8Array(1 + nameBytes.length + 1 + 2 + valueBytes.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = nameBytes.length;
  bytes.set(nameBytes, 1);
  bytes[1 + nameBytes.length] = 7;
  view.setUint16(2 + nameBytes.length, valueBytes.length, false);
  bytes.set(valueBytes, 4 + nameBytes.length);
  return bytes;
}

function eventFrame(
  type: string,
  value: ControlObject,
  options: { readonly messageType?: "event" | "error" | "exception"; readonly data?: string } = {},
): Uint8Array {
  const messageType = options.messageType ?? "event";
  const headers = [stringHeader(":message-type", messageType)];
  if (messageType === "event") headers.push(stringHeader(":event-type", type));
  else headers.push(stringHeader(":exception-type", type));
  headers.push(stringHeader(":content-type", "application/json"));
  const headerLength = headers.reduce((total, entry) => total + entry.length, 0);
  const headerBytes = new Uint8Array(headerLength);
  let headerOffset = 0;
  for (const entry of headers) {
    headerBytes.set(entry, headerOffset);
    headerOffset += entry.length;
  }
  const payload = new TextEncoder().encode(options.data ?? JSON.stringify(value));
  const frame = new Uint8Array(16 + headerLength + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, frame.length, false);
  view.setUint32(4, headerLength, false);
  view.setUint32(8, crc32(frame.subarray(0, 8)) >>> 0, false);
  frame.set(headerBytes, 12);
  frame.set(payload, 12 + headerLength);
  view.setUint32(frame.length - 4, crc32(frame.subarray(0, frame.length - 4)) >>> 0, false);
  return frame;
}

function joinFrames(frames: readonly Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(frames.reduce((length, frame) => length + frame.length, 0));
  let offset = 0;
  for (const frame of frames) {
    joined.set(frame, offset);
    offset += frame.length;
  }
  return joined;
}

function responseFrom(
  bytes: Uint8Array,
  options: {
    readonly chunkBytes?: number;
    readonly close?: boolean;
    readonly onCancel?: () => void;
  } = {},
): Response {
  const chunks: Uint8Array[] = [];
  const chunkSize = options.chunkBytes ?? bytes.length;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(bytes.slice(offset, offset + chunkSize));
  }
  let next = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[next++];
        if (chunk) controller.enqueue(chunk);
        else if (options.close !== false) controller.close();
        else return new Promise<void>(() => {});
        return undefined;
      },
      cancel() {
        options.onCancel?.();
      },
    }),
    { headers: { "content-type": "application/vnd.amazon.eventstream" } },
  );
}

function fetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

async function run(frames: readonly Uint8Array[], chunkBytes = 7) {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const result = await requestBedrockConverse(
    { selection: selection(), body: body() },
    async (input, init) => {
      requestUrl = fetchUrl(input);
      requestInit = init;
      return responseFrom(joinFrames(frames), { chunkBytes });
    },
  );
  return { result, requestUrl, requestInit };
}

function rawFrame(data: string): Uint8Array {
  return eventFrame("messageStart", {}, { data });
}

it("native bedrock stream binds region and preserves bounded tool events", async () => {
  const progress: string[] = [];
  const frames = [
    eventFrame("messageStart", { role: "assistant", providerMessageField: "retained" }),
    eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "Hello " } }),
    eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "world" } }),
    eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
    eventFrame("contentBlockStart", {
      contentBlockIndex: 1,
      start: {
        toolUse: {
          toolUseId: "tool-use-synthetic-1",
          name: "read_file",
          providerToolField: { retained: true },
        },
      },
    }),
    eventFrame("contentBlockDelta", {
      contentBlockIndex: 1,
      delta: { toolUse: { input: '{\n  "path":' } },
    }),
    eventFrame("contentBlockDelta", {
      contentBlockIndex: 1,
      delta: { toolUse: { input: '"notes.md"\n}' } },
    }),
    eventFrame("contentBlockStop", { contentBlockIndex: 1 }),
    eventFrame("futureEvent", { providerExtension: { retained: ["opaque", 7] } }),
    eventFrame("messageStop", {
      stopReason: "tool_use",
      additionalModelResponseFields: { providerOutput: { retained: true } },
    }),
    eventFrame("metadata", {
      usage: { inputTokens: 13, outputTokens: 4, totalTokens: 17 },
      metrics: { latencyMs: 91 },
      providerMetadata: { retained: true },
    }),
  ];
  const synthetic = responseFrom(joinFrames(frames), { chunkBytes: 5 });
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const result = await requestBedrockConverse(
    { selection: selection(), body: body(), onProgress: (text) => progress.push(text) },
    async (input, init) => {
      requestUrl = fetchUrl(input);
      requestInit = init;
      return synthetic;
    },
  );

  expect(requestUrl).toBe(
    "https://bedrock-runtime.us-east-1.amazonaws.com/model/us.anthropic.claude-sonnet-4-6%3A0/converse-stream",
  );
  expect(requestInit?.method).toBe("POST");
  expect(requestInit?.redirect).toBe("manual");
  const headers = new Headers(requestInit?.headers);
  expect(headers.get("authorization")).toBe("Bearer synthetic-bedrock-bearer-key");
  expect(headers.get("accept")).toBe("application/vnd.amazon.eventstream");
  expect(headers.get("content-type")).toBe("application/json");
  const sentBody = requestInit?.body;
  if (typeof sentBody !== "string") throw new TypeError("provider request body was not JSON text");
  expect(JSON.parse(sentBody)).toEqual(body());
  expect(progress).toEqual(["Hello ", "Hello world"]);
  expect(result).toMatchObject({
    status: "completed",
    provider: "amazon-bedrock-converse",
    accountId: "bedrock-account-synthetic",
    region: "us-east-1",
    model: "us.anthropic.claude-sonnet-4-6:0",
    text: "Hello world",
    stopReason: "tool_use",
    additionalModelResponseFields: { providerOutput: { retained: true } },
    usage: { inputTokens: 13, outputTokens: 4, totalTokens: 17 },
    metadata: {
      usage: { inputTokens: 13, outputTokens: 4, totalTokens: 17 },
      metrics: { latencyMs: 91 },
      providerMetadata: { retained: true },
    },
    toolCalls: [
      {
        index: 1,
        id: "tool-use-synthetic-1",
        name: "read_file",
        input: { path: "notes.md" },
      },
    ],
    message: {
      role: "assistant",
      providerMessageField: "retained",
      content: [
        { text: "Hello world" },
        {
          toolUse: {
            toolUseId: "tool-use-synthetic-1",
            name: "read_file",
            providerToolField: { retained: true },
            input: { path: "notes.md" },
          },
        },
      ],
    },
  });
  expect(result.events.some((event) => event.type === "futureEvent")).toBe(true);
  expect(JSON.stringify(result)).not.toContain(selection().apiKey);

  const corrupt = eventFrame("messageStart", { role: "assistant" });
  corrupt[corrupt.length - 1] = (corrupt[corrupt.length - 1] ?? 0) ^ 1;
  const corruptPrelude = eventFrame("messageStart", { role: "assistant" });
  corruptPrelude[8] = (corruptPrelude[8] ?? 0) ^ 1;
  const invalidLength = eventFrame("messageStart", { role: "assistant" });
  const lengthView = new DataView(invalidLength.buffer);
  lengthView.setUint32(0, 15, false);
  lengthView.setUint32(8, crc32(invalidLength.subarray(0, 8)) >>> 0, false);
  const truncated = eventFrame("messageStart", { role: "assistant" }).slice(0, -2);
  const outOfOrder = await run([
    eventFrame("messageStart", { role: "assistant" }),
    eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
  ]);
  const malformed = await run([rawFrame("{not-json")]);
  const wrappedPayload = await run([
    eventFrame("messageStart", { messageStart: { role: "assistant" } }),
  ]);
  const exception = await run([
    eventFrame(
      "ThrottlingException",
      { message: "synthetic throttle" },
      { messageType: "exception" },
    ),
  ]);
  const incompleteTool = await run([
    eventFrame("messageStart", { role: "assistant" }),
    eventFrame("contentBlockStart", {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId: "tool-use-incomplete", name: "read_file" } },
    }),
    eventFrame("contentBlockDelta", {
      contentBlockIndex: 0,
      delta: { toolUse: { input: '{"path":' } },
    }),
    eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
    eventFrame("messageStop", { stopReason: "tool_use" }),
  ]);
  const duplicateToolId = await run([
    eventFrame("messageStart", { role: "assistant" }),
    eventFrame("contentBlockStart", {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId: "tool-use-duplicate", name: "read_file" } },
    }),
    eventFrame("contentBlockStart", {
      contentBlockIndex: 1,
      start: { toolUse: { toolUseId: "tool-use-duplicate", name: "read_file" } },
    }),
  ]);

  for (const invalid of [corrupt, corruptPrelude, invalidLength, truncated]) {
    const { result: invalidResult } = await run([invalid]);
    expect(invalidResult).toMatchObject({
      status: "unknown",
      error: { kind: "protocol" },
      toolCalls: [],
    });
  }
  expect(outOfOrder.result).toMatchObject({
    status: "unknown",
    error: { kind: "protocol" },
    toolCalls: [],
  });
  expect(malformed.result).toMatchObject({
    status: "unknown",
    error: { kind: "protocol" },
    toolCalls: [],
  });
  expect(wrappedPayload.result).toMatchObject({
    status: "unknown",
    error: { kind: "protocol" },
    toolCalls: [],
  });
  expect(exception.result).toMatchObject({
    status: "failed",
    error: { kind: "provider", code: "ThrottlingException", message: "synthetic throttle" },
    toolCalls: [],
  });
  expect(incompleteTool.result).toMatchObject({ status: "unknown", toolCalls: [] });
  expect(duplicateToolId.result).toMatchObject({ status: "unknown", toolCalls: [] });

  const credential = selection().apiKey;
  const leakedProgress: string[] = [];
  const credentialResult = await requestBedrockConverse(
    { selection: selection(), body: body(), onProgress: (text) => leakedProgress.push(text) },
    async () =>
      responseFrom(
        joinFrames([
          eventFrame("messageStart", { role: "assistant" }),
          eventFrame("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { text: credential.slice(0, 14) },
          }),
          eventFrame("contentBlockDelta", {
            contentBlockIndex: 0,
            delta: { text: credential.slice(14) },
          }),
        ]),
      ),
  );
  expect(credentialResult).toMatchObject({
    status: "unknown",
    error: { kind: "protocol", reason: "credential-reflected-in-response" },
    text: "",
    events: [],
  });
  expect(leakedProgress.join(" ")).not.toContain(credential);
  expect(JSON.stringify(credentialResult)).not.toContain(credential);

  let redirects = 0;
  const redirectResult = await requestBedrockConverse(
    { selection: selection(), body: body() },
    async () => {
      redirects++;
      return new Response(null, { status: 302, headers: { location: "https://example.invalid/" } });
    },
  );
  expect(redirects).toBe(1);
  expect(redirectResult).toMatchObject({ status: "rejected", error: { kind: "redirect" } });
  const unauthorized = await requestBedrockConverse(
    { selection: selection(), body: body() },
    async () => new Response("denied", { status: 403 }),
  );
  expect(unauthorized).toMatchObject({
    status: "rejected",
    error: { kind: "unauthorized", status: 403 },
  });

  let sent = 0;
  await expect(
    requestBedrockConverse(
      { selection: { ...selection(), region: "us-gov-west-1" }, body: body() },
      async () => {
        sent++;
        return new Response(null);
      },
    ),
  ).rejects.toThrow(/commercial AWS region/u);
  await expect(
    requestBedrockConverse(
      { selection: selection(), body: { messages: [], modelId: "other-model" } },
      async () => {
        sent++;
        return new Response(null);
      },
    ),
  ).rejects.toThrow(/native messages/u);
  expect(sent).toBe(0);

  const controller = new AbortController();
  let cancelled = 0;
  const hangingResponse = responseFrom(
    joinFrames([
      eventFrame("messageStart", { role: "assistant" }),
      eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "partial" } }),
    ]),
    { close: false, onCancel: () => cancelled++ },
  );
  const aborted = await requestBedrockConverse(
    {
      selection: selection(),
      body: body(),
      signal: controller.signal,
      onProgress: () => controller.abort(),
    },
    async () => hangingResponse,
  );
  expect(aborted).toMatchObject({
    status: "unknown",
    error: { kind: "cancelled", phase: "stream" },
  });
  expect(cancelled).toBe(1);

  const beforeSend = new AbortController();
  beforeSend.abort();
  const notSent = await requestBedrockConverse(
    { selection: selection(), body: body(), signal: beforeSend.signal },
    async () => {
      sent++;
      return new Response(null);
    },
  );
  expect(notSent).toMatchObject({ status: "cancelled", error: { kind: "cancelled-before-send" } });
  expect(sent).toBe(0);
});
