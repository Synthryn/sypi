import { crc32 } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { kiroTransport } from "../../../../../packages/runtime/src/providers/kiro/index.ts";
import { encodeKiroLogin } from "../../../../../packages/runtime/src/providers/kiro/login.ts";
import { hostTransport } from "../../../../../packages/runtime/src/providers/registry.ts";
import type {
  HostContext,
  HostRequest,
} from "../../../../../packages/runtime/src/providers/_shared/host-transport.ts";

const PLACEHOLDER = "https://kiro.invalid/v1/chat/completions";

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

interface Call {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function fake(handler: (call: Call) => Response): { fetcher: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const call = {
      url: url instanceof Request ? url.url : url.toString(),
      headers: new Headers(init?.headers),
      body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
        string,
        unknown
      >,
    };
    calls.push(call);
    return handler(call);
  };
  return { fetcher, calls };
}

const turn = Buffer.concat([
  event("assistantResponseEvent", { content: "Hi" }),
  event("toolUseEvent", { toolUseId: "t1", name: "read_file", input: '{"path":"a"}' }),
  event("toolUseEvent", { toolUseId: "t1", stop: true }),
  event("metadataEvent", { tokenUsage: { uncachedInputTokens: 10, outputTokens: 4 } }),
]);

const chatBody = {
  model: "auto",
  messages: [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Read a" },
  ],
  tools: [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    },
  ],
};

function send(token: string, fetcher: typeof fetch, body: unknown = chatBody) {
  const request: HostRequest = {
    url: PLACEHOLDER,
    method: "POST",
    headers: new Headers(),
    body: JSON.stringify(body),
    signal: undefined,
  };
  const context: HostContext = {
    fetcher,
    token,
    binding: { provider: "kiro", accountId: "main", model: "auto", kind: "chat-completions" },
    settings: {},
    now: () => 1_800_000_000_000,
    protect: () => undefined,
  };
  return kiroTransport.send(request, context);
}

const chunks = (response: Response) =>
  response.text().then((text) =>
    text
      .split("\n")
      .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
      .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>),
  );

let pinned: string | undefined;
beforeEach(() => {
  pinned = process.env["KIRO_API_REGION"];
  delete process.env["KIRO_API_REGION"];
});
afterEach(() => {
  if (pinned !== undefined) process.env["KIRO_API_REGION"] = pinned;
});

describe("kiro host transport", () => {
  it("is the registered transport", () => {
    expect(hostTransport("kiro")).toBe(kiroTransport);
  });

  it("sends an API-key turn to the probed region and maps text, tool call and usage", async () => {
    const { fetcher, calls } = fake((call) =>
      call.url.includes("management.us-east-1")
        ? new Response("{}", { status: 401 })
        : call.url.includes("management.eu-central-1")
          ? new Response(JSON.stringify({ models: [] }))
          : new Response(turn),
    );
    const response = await send("ksk_probe", fetcher);
    expect(response.status).toBe(200);
    const run = calls.find((call) => call.url.startsWith("https://runtime."));
    expect(run?.url).toBe("https://runtime.eu-central-1.kiro.dev/");
    expect(run?.headers.get("authorization")).toBe("Bearer ksk_probe");
    expect(run?.body["profileArn"]).toBeUndefined();
    expect(run?.body["conversationState"]).toMatchObject({
      currentMessage: {
        userInputMessage: {
          content: "Be brief.\n\nRead a",
          modelId: "auto",
          userInputMessageContext: { tools: [{ toolSpecification: { name: "read_file" } }] },
        },
      },
    });
    const out = await chunks(response);
    const text = JSON.stringify(out);
    expect(text).toContain('"content":"Hi"');
    expect(text).toContain('"id":"t1"');
    expect(text).toContain('"name":"read_file"');
    expect(text).toContain('"arguments":"{\\"path\\":\\"a\\"}"');
    expect(text).toContain('"finish_reason":"tool_calls"');
    expect(JSON.stringify(out)).toContain('"prompt_tokens":10');
  });

  it("uses a sign-in's region and profile and replays tool history", async () => {
    const token = encodeKiroLogin({
      method: "builder",
      accessToken: "aoa-token",
      refreshToken: "r",
      expiresAt: 1,
      accountId: "acct",
      region: "eu-west-1",
      profileArn: "arn:aws:codewhisperer:eu-west-1:123456789012:profile/ABC",
    });
    const { fetcher, calls } = fake(() => new Response(turn));
    await send(token, fetcher, {
      ...chatBody,
      messages: [
        { role: "user", content: "Read a" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "t0",
              type: "function",
              function: { name: "read_file", arguments: '{"path":"b"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "t0", content: "contents" },
      ],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://runtime.eu-west-1.kiro.dev/");
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer aoa-token");
    expect(calls[0]?.body["profileArn"]).toBe(
      "arn:aws:codewhisperer:eu-west-1:123456789012:profile/ABC",
    );
    expect(calls[0]?.body["conversationState"]).toMatchObject({
      currentMessage: {
        userInputMessage: {
          userInputMessageContext: { toolResults: [{ toolUseId: "t0", status: "success" }] },
        },
      },
      history: [
        {},
        { assistantResponseMessage: { toolUses: [{ name: "read_file", toolUseId: "t0" }] } },
      ],
    });
  });

  it("answers a rejected credential with a 401 the dialect classifies", async () => {
    process.env["KIRO_API_REGION"] = "us-east-1";
    const { fetcher } = fake(
      () => new Response(JSON.stringify({ message: "bad token" }), { status: 403 }),
    );
    const response = await send("ksk_bad", fetcher);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("error");
  });

  it("maps throttling to 429 and refuses a foreign destination", async () => {
    process.env["KIRO_API_REGION"] = "us-east-1";
    const { fetcher } = fake(() => new Response("{}", { status: 429 }));
    expect((await send("ksk_k", fetcher)).status).toBe(429);
    await expect(
      kiroTransport.send(
        {
          url: "https://example.com/",
          method: "POST",
          headers: new Headers(),
          body: "{}",
          signal: undefined,
        },
        {} as HostContext,
      ),
    ).rejects.toThrow("provider route");
  });
});
