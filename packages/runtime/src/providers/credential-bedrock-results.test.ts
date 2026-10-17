import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { requestBedrockConverse } from "./bedrock-converse.ts";

const apiKey = 'synthetic-bedrock-"credential';
const selection = {
  accountId: "synthetic-account",
  apiKey,
  region: "us-east-1",
  model: "synthetic-model",
};
const body: ControlObject = { messages: [{ role: "user", content: [{ text: "read notes" }] }] };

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

type Ending = "eof" | "malformed" | "exception" | "transport" | "abort" | "completed";

async function run(
  input: string,
  ending: Ending,
  selectedKey = apiKey,
  malformedDelta?: ControlObject,
) {
  const abort = new AbortController();
  const middle = Math.floor(input.length / 2);
  const frames = [
    eventFrame("messageStart", { role: "assistant", nativeField: "retained" }),
    eventFrame("contentBlockDelta", { contentBlockIndex: 0, delta: { text: "safe partial" } }),
    eventFrame("contentBlockStop", { contentBlockIndex: 0 }),
    eventFrame("contentBlockStart", {
      contentBlockIndex: 1,
      start: { toolUse: { toolUseId: "synthetic-tool", name: "read_file" } },
    }),
    ...[input.slice(0, middle), input.slice(middle)].map((fragment) =>
      eventFrame("contentBlockDelta", {
        contentBlockIndex: 1,
        delta: { toolUse: { input: fragment } },
      }),
    ),
  ];
  if (malformedDelta) frames.push(eventFrame("contentBlockDelta", malformedDelta));
  if (ending === "malformed") frames.push(eventFrame("futureEvent", {}, { data: "{bad" }));
  if (ending === "exception")
    frames.push(
      eventFrame("SyntheticException", { message: "safe failure" }, { messageType: "exception" }),
    );
  if (ending === "completed")
    frames.push(
      eventFrame("contentBlockStop", { contentBlockIndex: 1 }),
      eventFrame("messageStop", { stopReason: "tool_use" }),
      eventFrame("metadata", {
        usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
        metrics: { latencyMs: 1 },
      }),
    );
  let index = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const frame = frames[index++];
          if (frame) controller.enqueue(frame);
          else if (ending === "transport")
            controller.error(new Error("synthetic transport failure"));
          else if (ending === "abort") abort.abort();
          else controller.close();
        },
      },
      { highWaterMark: 0 },
    ),
    { headers: { "content-type": "application/vnd.amazon.eventstream" } },
  );
  return requestBedrockConverse(
    { selection: { ...selection, apiKey: selectedKey }, body, signal: abort.signal },
    async () => response,
  );
}

const encoded = JSON.stringify({ credential: apiKey });
const unicode =
  '{"credential":"' +
  apiKey
    .split("")
    .map((character) => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("") +
  '"}';

for (const ending of ["eof", "malformed", "exception", "transport", "abort"] as const) {
  it(`withholds assembled encoded tool credentials on ${ending} without erasing safe output`, async () => {
    for (const input of [encoded, unicode, unicode.slice(0, -1)]) {
      const result = await run(input, ending);
      expect(result.status).toBe(ending === "exception" ? "failed" : "unknown");
      const expectedErrorKind =
        ending === "exception"
          ? "provider"
          : ending === "transport"
            ? "transport"
            : ending === "abort"
              ? "cancelled"
              : "protocol";
      expect(result).toMatchObject({ error: { kind: expectedErrorKind } });
      expect(result.text).toBe("safe partial");
      expect(result.message).toBeNull();
      expect(result.toolCalls).toEqual([]);
      expect(result.usage).toBeNull();
      expect(result.events.find((event) => event.type === "messageStart")?.payload).toMatchObject({
        nativeField: "retained",
      });
      expect(
        result.events.filter(
          (event) => event.type === "contentBlockDelta" && event.payload["contentBlockIndex"] === 1,
        ),
      ).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(apiKey);
    }
    const literalKey = "synthetic-literal-credential";
    const literalResult = await run(JSON.stringify({ credential: literalKey }), ending, literalKey);
    expect(literalResult.status).toBe(ending === "exception" ? "failed" : "unknown");
    expect(literalResult.text).toBe("safe partial");
    expect(
      literalResult.events.filter(
        (event) => event.type === "contentBlockDelta" && event.payload["contentBlockIndex"] === 1,
      ),
    ).toEqual([]);
    expect(JSON.stringify(literalResult)).not.toContain(literalKey);
    const permitted = await run('{"path":"notes.md"}', ending);
    expect(permitted.status).toBe(ending === "exception" ? "failed" : "unknown");
    expect(permitted.text).toBe("safe partial");
    expect(
      permitted.events.filter(
        (event) => event.type === "contentBlockDelta" && event.payload["contentBlockIndex"] === 1,
      ),
    ).toHaveLength(2);
  });
}

it("preserves completed benign fragmented tools and reported native usage", async () => {
  const result = await run('{"path":"notes.md"}', "completed");
  expect(result).toMatchObject({
    status: "completed",
    text: "safe partial",
    toolCalls: [{ input: { path: "notes.md" } }],
    usage: { totalTokens: 5 },
    metadata: { metrics: { latencyMs: 1 } },
  });
  const refused = await run(unicode, "completed");
  expect(refused).toMatchObject({
    status: "unknown",
    text: "safe partial",
    error: { reason: "credential-reflected-in-response" },
    usage: { totalTokens: 5 },
  });
});

it("refuses selected identity metadata containing a JSON-escaped credential", async () => {
  await expect(
    requestBedrockConverse(
      { selection: { ...selection, accountId: JSON.stringify(apiKey).slice(1, -1) }, body },
      async () => new Response(null, { status: 403 }),
    ),
  ).rejects.toThrow("provider identity must not contain the API key");
});

it("withholds malformed tool deltas retained before native validation", async () => {
  const malformed: readonly ControlObject[] = [
    { contentBlockIndex: "1", delta: { toolUse: { input: unicode } } },
    { delta: { toolUse: { input: unicode } } },
    { contentBlockIndex: -1, delta: { toolUse: { input: unicode } } },
    { contentBlockIndex: 256, delta: { toolUse: { input: unicode } } },
    { contentBlockIndex: 1.5, delta: { toolUse: { input: unicode } } },
    { contentBlockIndex: 1, delta: { toolUse: unicode } },
    { contentBlockIndex: 1, delta: { toolUse: [unicode] } },
    { contentBlockIndex: 1, delta: { toolUse: { input: [unicode] } } },
    { contentBlockIndex: 1, delta: { toolUse: { other: unicode } } },
    { contentBlockIndex: 1, delta: [{ toolUse: { input: unicode } }] },
  ];
  for (const delta of malformed) {
    const result = await run('{"path":"notes.md"}', "eof", apiKey, delta);
    expect(result).toMatchObject({
      status: "unknown",
      error: { kind: "protocol" },
      text: "safe partial",
      usage: null,
    });
    expect(result.events.find((event) => event.type === "messageStart")?.payload).toMatchObject({
      nativeField: "retained",
    });
    const retained = result.events.filter((event) => event.type === "contentBlockDelta");
    expect(retained).toHaveLength(3);
    expect(retained.map((event) => event.payload)).not.toContainEqual(delta);
    expect(JSON.stringify(result)).not.toContain(unicode);
    expect(JSON.stringify(result)).not.toContain(apiKey);
  }
});
