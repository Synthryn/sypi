import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { KiroError } from "../../../../../packages/runtime/src/providers/kiro/endpoint.ts";
import {
  kiroStreamEvents,
  streamKiro,
  type KiroStreamEvent,
} from "../../../../../packages/runtime/src/providers/kiro/stream.ts";
import type { KiroGenerateRequest } from "../../../../../packages/runtime/src/providers/kiro/request.ts";

function frame(headers: Record<string, string>, payload: unknown): Uint8Array {
  const parts: number[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const n = Buffer.from(name);
    const v = Buffer.from(value);
    parts.push(n.length, ...n, 7, v.length >> 8, v.length & 255, ...v);
  }
  const headerBytes = Buffer.from(parts);
  const body = Buffer.from(JSON.stringify(payload));
  const total = 16 + headerBytes.length + body.length;
  const out = Buffer.alloc(total);
  out.writeUInt32BE(total, 0);
  out.writeUInt32BE(headerBytes.length, 4);
  out.writeUInt32BE(crc32(out.subarray(0, 8)), 8);
  headerBytes.copy(out, 12);
  body.copy(out, 12 + headerBytes.length);
  out.writeUInt32BE(crc32(out.subarray(0, total - 4)), total - 4);
  return out;
}

const event = (type: string, payload: unknown) =>
  frame({ ":message-type": "event", ":event-type": type }, payload);

async function* chunked(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

async function collect(source: AsyncIterable<KiroStreamEvent>): Promise<KiroStreamEvent[]> {
  const out: KiroStreamEvent[] = [];
  for await (const item of source) out.push(item);
  return out;
}

describe("kiro stream mapping", () => {
  it("maps text and tool-use frames split across chunks", async () => {
    const bytes = Buffer.concat([
      event("initial-response", { requestId: "req-1" }),
      event("assistantResponseEvent", { content: "Hel" }),
      event("assistantResponseEvent", { content: "lo" }),
      event("toolUseEvent", { toolUseId: "t1", name: "read_file", input: '{"pa' }),
      event("toolUseEvent", { toolUseId: "t1", input: 'th":"a"}' }),
      event("toolUseEvent", { toolUseId: "t1", stop: true }),
      event("contextUsageEvent", { contextUsagePercentage: 12.5 }),
      event("meteringEvent", { unit: "credit", usage: 0.5 }),
      event("metadataEvent", { tokenUsage: { uncachedInputTokens: 10, outputTokens: 4 } }),
    ]);
    for (const size of [1, 7, bytes.length]) {
      expect(await collect(kiroStreamEvents(chunked(bytes, size)))).toEqual([
        { type: "text", text: "Hel" },
        { type: "text", text: "lo" },
        { type: "tool-call-start", id: "t1", name: "read_file" },
        { type: "tool-call-delta", id: "t1", delta: '{"pa' },
        { type: "tool-call-delta", id: "t1", delta: 'th":"a"}' },
        { type: "tool-call", id: "t1", name: "read_file", arguments: { path: "a" } },
        {
          type: "done",
          finish: "tool-calls",
          responseId: "req-1",
          usage: {
            input: 10,
            output: 4,
            cacheRead: 0,
            cacheWrite: 0,
            contextPercent: 12.5,
            credits: 0.5,
          },
        },
      ]);
    }
  });

  it("drops a tool call cut off by the output limit", async () => {
    const bytes = Buffer.concat([
      event("assistantResponseEvent", { content: "x" }),
      event("toolUseEvent", { toolUseId: "t1", name: "w", input: '{"a":' }),
      event("metadataEvent", { stopReason: "MAX_TOKENS" }),
    ]);
    const events = await collect(kiroStreamEvents(chunked(bytes, 5)));
    expect(events.some((item) => item.type === "tool-call")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "done", finish: "limit" });
  });

  it("maps exception frames to classified errors", async () => {
    const throttled = frame(
      { ":message-type": "exception", ":exception-type": "ThrottlingException" },
      { message: "slow down" },
    );
    await expect(collect(kiroStreamEvents(chunked(throttled, 9)))).rejects.toMatchObject({
      kind: "rate-limit",
      status: 429,
    });
    const capacity = frame(
      { ":message-type": "exception", ":exception-type": "Weird" },
      { reason: "INSUFFICIENT_MODEL_CAPACITY" },
    );
    await expect(collect(kiroStreamEvents(chunked(capacity, 100)))).rejects.toMatchObject({
      kind: "rate-limit",
    });
  });

  it("rejects empty, truncated and filtered turns", async () => {
    await expect(
      collect(kiroStreamEvents(chunked(event("metadataEvent", {}), 100))),
    ).rejects.toThrow(/without visible output/);
    const whole = event("assistantResponseEvent", { content: "x" });
    await expect(
      collect(kiroStreamEvents(chunked(whole.subarray(0, whole.length - 3), 100))),
    ).rejects.toThrow(/inside a frame/);
    const filtered = Buffer.concat([
      event("assistantResponseEvent", { content: "x" }),
      event("metadataEvent", { stopReason: "CONTENT_FILTERED" }),
    ]);
    await expect(collect(kiroStreamEvents(chunked(filtered, 100)))).rejects.toThrow(/Refusal/);
  });
});

describe("kiro http errors", () => {
  const request = { conversationState: {} } as unknown as KiroGenerateRequest;
  const run = (response: Response) =>
    collect(
      streamKiro({
        region: "us-east-1",
        token: "ksk_secret",
        request,
        fetcher: async () => response,
      }),
    );

  it.each([
    [401, "auth"],
    [403, "auth"],
    [429, "rate-limit"],
    [503, "server"],
    [400, "request"],
  ] as const)("maps %i to %s", async (status, kind) => {
    const error = await run(new Response('{"message":"nope"}', { status })).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(KiroError);
    expect(error).toMatchObject({ kind, status });
  });

  it("flags context overflow by body text on any status", async () => {
    await expect(run(new Response("Input is too long.", { status: 400 }))).rejects.toMatchObject({
      kind: "context-overflow",
    });
  });

  it("posts the AWS JSON target with API-key headers to the regional runtime host", async () => {
    let seen: { url: string; headers: Headers } | undefined;
    const ok = event("assistantResponseEvent", { content: "hi" });
    const events = await collect(
      streamKiro({
        region: "eu-central-1",
        token: "ksk_secret",
        request,
        fetcher: async (url, init) => {
          seen = {
            url: url instanceof Request ? url.url : url.toString(),
            headers: new Headers(init?.headers),
          };
          return new Response(ok);
        },
      }),
    );
    expect(events[0]).toEqual({ type: "text", text: "hi" });
    expect(seen?.url).toBe("https://runtime.eu-central-1.kiro.dev/");
    expect(seen?.headers.get("x-amz-target")).toBe(
      "AmazonCodeWhispererStreamingService.GenerateAssistantResponse",
    );
    expect(seen?.headers.get("tokentype")).toBe("API_KEY");
    expect(seen?.headers.get("authorization")).toBe("Bearer ksk_secret");
  });
});
