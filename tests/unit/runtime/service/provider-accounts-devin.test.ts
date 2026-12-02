import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { requestChatCompletions } from "../../../../packages/runtime/src/providers/_dialects/chat-completions.ts";
import {
  FLAG_COMPRESSED,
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
import { setup, signIn, type Box, type Seen } from "./host-accounts-fixtures.ts";

const KEY = "devin-api-key-synthetic-0123456789";
const JWT = "user.jwt.synthetic-0123456789";
const CHAT = "https://server.codeium.com/exa.api_server_pb.ApiServerService/GetChatMessage";
const AUTH = "https://server.codeium.com/exa.auth_pb.AuthService/GetUserJwt";

// Cascade's response fields: 3 text, 9 thinking, 6 tool calls (1 id, 2 name, 3 args), 7 usage, 5 stop.
const text = (value: string) => new ProtoWriter().string(3, value);
const thinking = (value: string) => new ProtoWriter().string(9, value);
const call = (id: string, name: string, args: string) =>
  new ProtoWriter().message(6, new ProtoWriter().string(1, id).string(2, name).string(3, args));
const usage = (input: number, output: number) =>
  new ProtoWriter().message(7, new ProtoWriter().varint(2, input).varint(3, output));
const streamOf = (frames: ProtoWriter[], trailer = "{}") => {
  const parts = [
    ...frames.map((frame) => frameConnect(frame.finish())),
    frameConnect(new TextEncoder().encode(trailer), FLAG_END_STREAM),
  ];
  return new Response(Buffer.concat(parts), {
    headers: { "content-type": "application/connect+proto" },
  });
};
const jwtAnswer = () => new Response(new ProtoWriter().string(1, JWT).finish());
const ANSWER = [
  thinking("Thinking."),
  text("Hello "),
  text("world"),
  call("call-1", "read", '{"path":'),
  call("", "", '"note.txt"}'),
  usage(9, 4),
];

function host(chat: () => Response) {
  return (seen: Seen) => (seen.url === AUTH ? jwtAnswer() : chat());
}
const MESSAGES = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "Read the note." },
  {
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "call-0", type: "function", function: { name: "read", arguments: '{"path":"a"}' } },
    ],
  },
  { role: "tool", tool_call_id: "call-0", content: "A" },
  { role: "user", content: "Now b." },
];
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

function send(box: Box, messages: unknown[] = MESSAGES) {
  signIn(
    box,
    { provider: "devin", accountId: "devin-main", model: "claude-sonnet-4-6" },
    { type: "api-key", apiKey: KEY },
  );
  const provider = box.accounts.providers().at(-1);
  if (provider?.kind !== "chat-completions") throw new Error("expected a chat provider");
  return requestChatCompletions(
    { ...provider, body: { messages, tools: TOOLS } as never },
    provider.fetcher,
  );
}
const bytesOf = (seen: Seen | undefined) => new Uint8Array(Buffer.from(seen?.body ?? "", "base64"));
/** The request message inside the single Connect frame the chat call sent. */
const chatRequest = (seen: Seen | undefined) => {
  const frame = bytesOf(seen);
  const length = new DataView(frame.buffer, frame.byteOffset).getUint32(1);
  const payload = frame.subarray(5, 5 + length);
  return {
    flags: frame[0],
    fields: readFields(frame[0] === FLAG_COMPRESSED ? gunzipSync(payload) : payload),
  };
};

describe("Devin account", () => {
  it("exchanges the key for a user token, then sends history, tools and the model as a Cascade request", async () => {
    const box = setup(host(() => streamOf(ANSWER)));
    await send(box);
    const [auth, chat] = box.seen;
    expect(auth?.url).toBe(AUTH);
    expect(auth?.headers.get("content-type")).toBe("application/proto");
    const identity = readFields(first(readFields(bytesOf(auth)), 1)?.bytes ?? new Uint8Array());
    expect(textOf(identity, 3)).toBe(KEY);
    expect(textOf(identity, 28)).toBe("chisel");
    expect(chat?.url).toBe(CHAT);
    expect(chat?.headers.get("content-type")).toBe("application/connect+proto");
    expect(chat?.headers.has("authorization")).toBe(false);
    const { fields } = chatRequest(chat);
    expect(textOf(readFields(first(fields, 1)?.bytes ?? new Uint8Array()), 21)).toBe(JWT);
    expect(textOf(fields, 2)).toBe("Be brief.");
    expect(textOf(fields, 21)).toBe("claude-sonnet-4-6");
    expect(numberOf(fields, 7)).toBe(5);
    const prompts = all(fields, 3).map((entry) => readFields(entry.bytes));
    expect(prompts.map((prompt) => [numberOf(prompt, 2), textOf(prompt, 3)])).toEqual([
      [1, "Read the note."],
      [2, ""],
      [4, "A"],
      [1, "Now b."],
    ]);
    const [replayed] = all(prompts[1] ?? [], 6).map((entry) => readFields(entry.bytes));
    expect([
      textOf(replayed ?? [], 1),
      textOf(replayed ?? [], 2),
      textOf(replayed ?? [], 3),
    ]).toEqual(["call-0", "read", '{"path":"a"}']);
    expect(textOf(prompts[2] ?? [], 7)).toBe("call-0");
    const [tool] = all(fields, 10).map((entry) => readFields(entry.bytes));
    expect(textOf(tool ?? [], 1)).toBe("read");
    expect(JSON.parse(textOf(tool ?? [], 3))).toMatchObject({ type: "object" });
  });

  it("streams reasoning, text, a tool call assembled from fragments, and usage into the result", async () => {
    const box = setup(host(() => streamOf(ANSWER)));
    const result = await send(box);
    expect(result).toMatchObject({
      status: "completed",
      text: "Hello world",
      toolCalls: [{ callId: "call-1", name: "read", arguments: '{"path":"note.txt"}' }],
      usage: { prompt_tokens: 9, completion_tokens: 4 },
    });
    expect(JSON.stringify(result)).toContain("Thinking.");
    expect(JSON.stringify(result)).not.toContain(JWT);
  });

  it("compresses a large request and says so in the envelope", async () => {
    const box = setup(host(() => streamOf(ANSWER)));
    await send(box, [{ role: "user", content: "x".repeat(200_000) }]);
    const chat = box.seen[1];
    expect(chat?.headers.get("connect-content-encoding")).toBe("gzip");
    expect(chatRequest(chat).flags).toBe(FLAG_COMPRESSED);
    expect(textOf(chatRequest(chat).fields, 21)).toBe("claude-sonnet-4-6");
  });

  it("maps a refusal before any output to the status the runtime classifies", async () => {
    const outcome = async (trailer: string) => {
      const box = setup(host(() => streamOf([], trailer)));
      const result = await send(box);
      return [result.status, "error" in result ? result.error.kind : ""];
    };
    expect(await outcome('{"error":{"code":"unauthenticated","message":"expired"}}')).toEqual([
      "rejected",
      "unauthorized",
    ]);
    expect(await outcome('{"error":{"code":"resource_exhausted","message":"quota"}}')).toEqual([
      "rejected",
      "rate-limited",
    ]);
    expect(await outcome('{"error":{"code":"unavailable","message":"busy"}}')).toEqual([
      "unknown",
      "http",
    ]);
  });

  it("maps an HTTP failure of either call and never completes with half an answer", async () => {
    const authFail = setup(() => new Response("", { status: 401 }));
    expect(await send(authFail)).toMatchObject({
      status: "rejected",
      error: { kind: "unauthorized" },
    });
    const chatFail = setup((seen) =>
      seen.url === AUTH ? jwtAnswer() : new Response("", { status: 429 }),
    );
    expect(await send(chatFail)).toMatchObject({
      status: "rejected",
      error: { kind: "rate-limited" },
    });
    const midStream = setup(
      host(() => streamOf([text("partial")], '{"error":{"code":"internal","message":"boom"}}')),
    );
    const result = await send(midStream);
    expect(result).toMatchObject({ status: "unknown", text: "" });
  });

  it("stops the stream at a length-limited stop reason with a length finish", async () => {
    const box = setup(host(() => streamOf([text("cut"), new ProtoWriter().varint(5, 3)])));
    const result = await send(box);
    expect(result).toMatchObject({ status: "incomplete" });
  });

  it("replays tool-call ids the host caps in the alphabet and length it takes", async () => {
    const box = setup(host(() => streamOf(ANSWER)));
    const long = `call|${"x".repeat(60)}`;
    await send(box, [
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: long, type: "function", function: { name: "read", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: long, content: "A" },
      { role: "user", content: "next" },
    ]);
    const prompts = all(chatRequest(box.seen[1]).fields, 3).map((entry) => readFields(entry.bytes));
    const callId = textOf(readFields(all(prompts[1] ?? [], 6)[0]?.bytes ?? new Uint8Array()), 1);
    expect(callId).toMatch(/^[\w-]{1,40}$/u);
    expect(textOf(prompts[2] ?? [], 7)).toBe(callId);
  });
});
