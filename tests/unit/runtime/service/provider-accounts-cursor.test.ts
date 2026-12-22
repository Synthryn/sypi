import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import {
  FLAG_END_STREAM,
  frameConnect,
} from "../../../../packages/runtime/src/providers/_shared/connect.ts";
import {
  ProtoWriter,
  all,
  first,
  numberOf,
  readFields,
  textOf,
} from "../../../../packages/runtime/src/providers/_shared/protobuf.ts";
import {
  decodeValue,
  encodeValue,
} from "../../../../packages/runtime/src/providers/cursor/wire.ts";
import { setup, signIn, type Box, type Seen } from "./host-accounts-fixtures.ts";

const KEY = "crsr_synthetic0123456789abcdef";
const RUN = "https://api2.cursor.sh/agent.v1.AgentService/RunSSE";
const APPEND = "https://api2.cursor.sh/aiserver.v1.BidiService/BidiAppend";
const SYSTEM_BLOB = JSON.stringify({ role: "system", content: "Be brief." });
const digest = (value: string) => createHash("sha256").update(value).digest();

// AgentServerMessage: 1 interaction update, 2 exec request, 4 key-value request.
const update = (field: number, body: ProtoWriter) =>
  new ProtoWriter().message(1, new ProtoWriter().message(field, body));
const textDelta = (value: string) => update(1, new ProtoWriter().string(1, value));
const thinkingDelta = (value: string) => update(4, new ProtoWriter().string(1, value));
const listed = (count: number) => update(27, new ProtoWriter().varint(1, count));
const ended = (input: number, output: number) =>
  update(14, new ProtoWriter().varint(1, input).varint(2, output));
const getBlob = (id: number, blob: Uint8Array) =>
  new ProtoWriter().message(
    4,
    new ProtoWriter().varint(1, id).message(2, new ProtoWriter().bytes(1, blob)),
  );
const setBlob = (id: number, blob: Uint8Array, data: Uint8Array) =>
  new ProtoWriter().message(
    4,
    new ProtoWriter().varint(1, id).message(3, new ProtoWriter().bytes(1, blob).bytes(2, data)),
  );
const contextRequest = (id: number) =>
  new ProtoWriter().message(
    2,
    new ProtoWriter().varint(1, id).string(15, "exec-1").message(10, new ProtoWriter()),
  );
const mcpCall = (id: number, callId: string, name: string, args: Record<string, unknown>) => {
  const call = new ProtoWriter().string(1, `pi-${name}`).string(3, callId).string(5, name);
  for (const [key, value] of Object.entries(args))
    call.message(2, new ProtoWriter().string(1, key).bytes(2, encodeValue(value).finish()));
  return new ProtoWriter().message(
    2,
    new ProtoWriter().varint(1, id).string(15, `exec-${id}`).message(11, call),
  );
};
const frames = (messages: ProtoWriter[], trailer?: string) =>
  Buffer.concat([
    ...messages.map((message) => frameConnect(message.finish())),
    ...(trailer === undefined
      ? []
      : [frameConnect(new TextEncoder().encode(trailer), FLAG_END_STREAM)]),
  ]);

const TOOLS = [
  {
    type: "function",
    function: {
      name: "read",
      description: "Read a file",
      parameters: { type: "object", properties: { path: { type: "string" } } },
    },
  },
];
const MESSAGES = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "Read the note." },
  {
    role: "assistant",
    content: "Looking.",
    tool_calls: [
      { id: "call|1", type: "function", function: { name: "read", arguments: '{"path":"a"}' } },
    ],
  },
  { role: "tool", tool_call_id: "call|1", content: "A" },
  { role: "user", content: "Now b." },
];

function send(box: Box, messages: unknown[] = MESSAGES) {
  signIn(
    box,
    { provider: "cursor", accountId: "cursor-main", model: "composer-2.5" },
    { type: "api-key", apiKey: KEY },
  );
  const provider = box.accounts.providers().at(-1);
  if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
  return requestChatCompletions(
    { ...provider, body: { messages, tools: TOOLS } as never },
    provider.fetcher,
  );
}
const appends = (box: Box) => box.seen.filter((seen) => seen.url === APPEND);
const bytesOf = (seen: Seen | undefined) => new Uint8Array(Buffer.from(seen?.body ?? "", "base64"));
/** One BidiAppend request: its sequence number and the client message it carries. */
const appended = (seen: Seen | undefined) => {
  const fields = readFields(bytesOf(seen));
  return {
    id: textOf(readFields(first(fields, 2)?.bytes ?? new Uint8Array()), 1),
    seqno: numberOf(fields, 3),
    message: readFields(first(fields, 4)?.bytes ?? new Uint8Array()),
  };
};
function host(script: () => Buffer | Response, onAppend?: () => Response) {
  return (seen: Seen) => {
    if (seen.url !== RUN) return onAppend?.() ?? new Response(null, { status: 200 });
    const reply = script();
    return reply instanceof Response ? reply : new Response(reply);
  };
}

afterEach(() => vi.useRealTimers());

/** A run stream that stays open after its first messages until `finish` supplies the rest. */
function heldStream(opening: ProtoWriter[]) {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(opened) {
      controller = opened;
      opened.enqueue(new Uint8Array(frames(opening)));
    },
  });
  return {
    stream,
    finish(rest: ProtoWriter[]) {
      controller?.enqueue(new Uint8Array(frames(rest)));
      controller?.close();
    },
  };
}

describe("Cursor account", () => {
  it("answers the service's blob, context and tool requests, then hands each tool call back to the runtime", async () => {
    const stored = new Uint8Array([1, 2, 3]);
    const box = setup(
      host(() =>
        frames([
          getBlob(7, digest(SYSTEM_BLOB)),
          setBlob(8, digest("new"), stored),
          contextRequest(9),
          thinkingDelta("Hmm."),
          textDelta("Hello "),
          textDelta("world"),
          listed(1),
          mcpCall(10, "call_9", "read", { path: "note.txt" }),
        ]),
      ),
    );
    const result = await send(box);
    expect(result).toMatchObject({
      status: "completed",
      text: "Hello world",
      toolCalls: [{ callId: "call_9", name: "read", arguments: '{"path":"note.txt"}' }],
    });
    expect(JSON.stringify(result)).toContain("Hmm.");
    expect(box.seen[0]).toMatchObject({ url: RUN, method: "POST" });
    expect(box.seen[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(box.seen[0]?.headers.get("x-cursor-client-type")).toBe("cli");
    expect(box.seen[0]?.headers.get("x-cursor-agent-allowed-tools")).toBe(
      "mcp_tool_call,get_mcp_tools_tool_call",
    );

    const sent = appends(box).map(appended);
    expect(sent.map((entry) => entry.seqno)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(sent.map((entry) => entry.id)).size).toBe(1);
    // The run request carries history as blobs and the newest user message as the action.
    const run = readFields(first(sent[0]?.message ?? [], 1)?.bytes ?? new Uint8Array());
    const state = readFields(first(run, 1)?.bytes ?? new Uint8Array());
    expect(all(state, 1)).toHaveLength(5);
    expect(
      textOf(
        readFields(
          first(
            readFields(
              first(readFields(first(run, 2)?.bytes ?? new Uint8Array()), 1)?.bytes ??
                new Uint8Array(),
            ),
            1,
          )?.bytes ?? new Uint8Array(),
        ),
        1,
      ),
    ).toBe("Now b.");
    expect(textOf(readFields(first(run, 3)?.bytes ?? new Uint8Array()), 1)).toBe("composer-2.5");
    // The blob the service asked for comes back byte for byte.
    const blobAnswer = readFields(first(sent[1]?.message ?? [], 3)?.bytes ?? new Uint8Array());
    expect(
      Buffer.from(
        first(readFields(first(blobAnswer, 2)?.bytes ?? new Uint8Array()), 1)?.bytes ?? [],
      ).toString(),
    ).toBe(SYSTEM_BLOB);
    expect(numberOf(blobAnswer, 1)).toBe(7);
    // The context answer offers the system prompt as a rule and the runtime's tool as an external tool.
    const context = readFields(
      first(
        readFields(
          first(
            readFields(
              first(readFields(first(sent[3]?.message ?? [], 2)?.bytes ?? new Uint8Array()), 10)
                ?.bytes ?? new Uint8Array(),
            ),
            1,
          )?.bytes ?? new Uint8Array(),
        ),
        1,
      )?.bytes ?? new Uint8Array(),
    );
    expect(textOf(readFields(all(context, 2)[0]?.bytes ?? new Uint8Array()), 2)).toBe("Be brief.");
    const tool = readFields(all(context, 7)[0]?.bytes ?? new Uint8Array());
    expect(textOf(tool, 1)).toBe("read");
    expect(decodeValue(first(tool, 3)?.bytes ?? new Uint8Array())).toMatchObject({
      type: "object",
    });
    // The call is answered with the hand-off notice so the service ends its turn.
    expect(
      JSON.stringify(
        [...(sent[4]?.message ?? [])].map((field) => Buffer.from(field.bytes).toString()),
      ),
    ).toContain("handed off");
  });

  it("replays history as chat messages with tool ids in the service's alphabet", async () => {
    const box = setup(host(() => frames([textDelta("ok"), ended(9, 4)])));
    await send(box);
    const run = readFields(first(appended(appends(box)[0]).message, 1)?.bytes ?? new Uint8Array());
    const state = readFields(first(run, 1)?.bytes ?? new Uint8Array());
    // Every blob id the state names is a blob the transport can serve, in order.
    const served = new Map<string, Uint8Array>();
    const stream = setup(
      host(() => frames(all(state, 1).map((entry, index) => getBlob(index, entry.bytes)))),
    );
    await send(stream).catch(() => undefined);
    for (const entry of appends(stream).map(appended)) {
      const reply = first(entry.message, 3);
      if (reply === undefined) continue;
      const result = readFields(first(readFields(reply.bytes), 2)?.bytes ?? new Uint8Array());
      served.set(
        String(numberOf(readFields(reply.bytes), 1)),
        first(result, 1)?.bytes ?? new Uint8Array(),
      );
    }
    const messages = [...served.values()].map(
      (blob) => JSON.parse(Buffer.from(blob).toString()) as Record<string, unknown>,
    );
    expect(messages.map((message) => message["role"])).toEqual([
      "system",
      "user",
      "user",
      "assistant",
      "tool",
    ]);
    expect(messages[1]?.["content"]).toContain("<rules>");
    expect(JSON.stringify(messages[3])).toContain('"toolCallId":"call_1"');
    expect(JSON.stringify(messages[4])).toContain('"toolName":"read"');
  });

  it("sends the text of a prompt with an image and says the image was left out", async () => {
    const image = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
    const box = setup(host(() => frames([textDelta("ok"), ended(1, 1)])));
    await send(box, [{ role: "user", content: [{ type: "text", text: "What is this?" }, image] }]);
    const sent = Buffer.from(bytesOf(appends(box)[0])).toString();
    expect(sent).toContain("What is this?\n[image not sent: Cursor cannot receive images]");
    expect(sent).not.toContain("base64");
  });

  it("reports text answers with the usage the turn ended with", async () => {
    const box = setup(host(() => frames([textDelta("Hi"), ended(9, 4)])));
    expect(await send(box)).toMatchObject({
      status: "completed",
      text: "Hi",
      toolCalls: [],
      usage: { prompt_tokens: 9, completion_tokens: 4 },
    });
  });

  it("keeps the run alive with a heartbeat while the service is thinking", async () => {
    vi.useFakeTimers();
    const held = heldStream([thinkingDelta("...")]);
    const box = setup(host(() => new Response(held.stream)));
    const pending = send(box);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(
      appends(box)
        .map(appended)
        .some((entry) => first(entry.message, 7) !== undefined),
    ).toBe(true);
    held.finish([textDelta("late"), ended(1, 1)]);
    expect(await pending).toMatchObject({ status: "completed", text: "late" });
  });

  it("classifies a refused run by the status the runtime understands", async () => {
    const outcome = async (reply: () => Response | Buffer) => {
      const result = await send(setup(host(reply)));
      return [result.status, "error" in result ? result.error.kind : ""];
    };
    expect(await outcome(() => new Response("{}", { status: 401 }))).toEqual([
      "rejected",
      "unauthorized",
    ]);
    expect(await outcome(() => new Response("{}", { status: 429 }))).toEqual([
      "rejected",
      "rate-limited",
    ]);
    expect(
      await outcome(() =>
        frames([], '{"error":{"code":"resource_exhausted","message":"usage limit"}}'),
      ),
    ).toEqual(["rejected", "rate-limited"]);
  });

  it("does not report an answer when the run request itself was not accepted", async () => {
    const box = setup(
      host(
        () => frames([textDelta("ghost"), ended(1, 1)]),
        () => new Response("{}", { status: 500 }),
      ),
    );
    const result = await send(box);
    expect(result.status).not.toBe("completed");
  });

  it("round-trips JSON values through the protobuf Value encoding", () => {
    const value = { a: 1.5, b: [true, null, "x"], c: { d: "e" } };
    expect(decodeValue(encodeValue(value).finish())).toEqual(value);
  });
});
