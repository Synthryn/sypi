import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  encodeRpcNotification,
  encodeRpcRequest,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { createLegacySseTransport } from "../../../../packages/runtime/src/mcp/legacy-sse-transport.ts";
import { openMcpStdioTransport } from "../../../../packages/runtime/src/mcp/stdio-transport.ts";
import { createStatelessHttpTransport } from "../../../../packages/runtime/src/mcp/streamable-http-transport.ts";

let now = 0;
beforeEach(() => {
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => vi.restoreAllMocks());

// Log and progress notices are bounded by bytes alone, so the frame counts use another notice.
const note = encodeRpcNotification("notifications/resources/updated", { uri: "file:///tick" });
const event = `data: ${new TextDecoder().decode(note).trimEnd()}\n\n`;
const LIMITS = {
  maxResponseBytes: 4096,
  maxSseEventBytes: 4096,
  maxSseLineBytes: 4096,
  maxQueuedFrames: 8,
  maxQueuedBytes: 4096,
  maxReceivedFrames: 4096,
  maxReceivedBytes: 4096,
  maxActiveRequests: 4,
  maxLifetimeMs: 60_000,
};

async function stdio() {
  let push!: (chunk: Buffer) => void;
  const transport = openMcpStdioTransport({
    launch: async (onStdout) => {
      push = onStdout;
      return {
        write: async () => {},
        closeInput: () => {},
        stop: async () => {},
        exited: new Promise(() => {}),
        completed: new Promise(() => {}),
      } as never;
    },
  });
  await transport.ready;
  return { transport, push: (bytes: Uint8Array) => push(Buffer.from(bytes)) };
}

it("stdio receive allowances renew over time but still stop a flood", async () => {
  const { transport, push } = await stdio();
  const receive = async (count: number) => {
    for (let index = 0; index < count; index++) {
      push(note);
      await transport.receive();
    }
  };
  await receive(16_384);
  now += 60_000;
  await receive(16_384);
  push(note);
  await expect(transport.receive()).rejects.toThrow("frame count exceeded");
});

it("stdio byte allowance renews over time", async () => {
  const { transport, push } = await stdio();
  const large = encodeRpcNotification("notifications/message", { data: "x".repeat(1_000_000) });
  for (let index = 0; index < 80; index++) {
    now += 2_000;
    push(large);
    await expect(transport.receive()).resolves.toHaveLength(large.length);
  }
});

it("stdio failure names what the peer did wrong", async () => {
  const { transport, push } = await stdio();
  push(Buffer.from("{}\n"));
  await expect(transport.receive()).rejects.toThrow(
    /invalid or excessive protocol output: invalid JSON-RPC envelope/,
  );
});

function stream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
  });
  return {
    response: new Response(body, { headers: { "content-type": "text/event-stream" } }),
    push: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
  };
}

it.each([
  ["received frames", { maxReceivedFrames: 2 }],
  ["received bytes", { maxReceivedBytes: note.length * 2 }],
  ["stream bytes", { maxResponseBytes: event.length * 2 }],
])("HTTP listener %s renew over time", async (_name, limit) => {
  const peer = stream();
  const transport = createStatelessHttpTransport({
    protocolVersion: "2025-11-25",
    endpoint: "https://mcp.example/rpc",
    fetch: async () => peer.response,
    signal: new AbortController().signal,
    isCurrentAuthority: () => true,
    limits: { ...LIMITS, ...limit },
  });
  try {
    await transport.listen?.();
    for (let index = 0; index < 6; index++) {
      if (index % 2 === 0) now += 60_000;
      peer.push(event);
      await expect(transport.receive()).resolves.toBeInstanceOf(Uint8Array);
    }
    peer.push(event.repeat(3));
    await expect(
      (async () => {
        for (;;) await transport.receive();
      })(),
    ).rejects.toThrow(/budget|byte limit/);
  } finally {
    transport.close();
  }
});

it.each([
  ["frames", { maxReceivedFrames: 3 }],
  ["bytes", { maxReceivedBytes: 200 + event.length * 2 }],
])("legacy SSE receive %s renew over time", async (_name, limit) => {
  const peer = stream();
  peer.push("event: endpoint\ndata: /messages\n\n");
  const transport = await createLegacySseTransport({
    protocolVersion: "2024-11-05",
    endpoint: "https://mcp.example/sse",
    fetch: async () => peer.response,
    signal: new AbortController().signal,
    isCurrentAuthority: () => true,
    limits: { ...LIMITS, ...limit },
  });
  try {
    for (let index = 0; index < 6; index++) {
      if (index % 2 === 0) now += 60_000;
      peer.push(event);
      await expect(transport.receive()).resolves.toBeInstanceOf(Uint8Array);
    }
  } finally {
    transport.close();
  }
});

it("modern subscription stream bytes renew over time", async () => {
  const peer = stream();
  const transport = createStatelessHttpTransport({
    protocolVersion: "2026-07-28",
    endpoint: "https://mcp.example/rpc",
    fetch: async () => peer.response,
    signal: new AbortController().signal,
    isCurrentAuthority: () => true,
    limits: { ...LIMITS, maxResponseBytes: event.length * 2 },
  });
  try {
    await transport.send(
      encodeRpcRequest("subscriptions/listen", "listen", {
        notifications: {},
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      }),
    );
    for (let index = 0; index < 6; index++) {
      if (index % 2 === 0) now += 60_000;
      peer.push(event);
      await expect(transport.receive()).resolves.toBeInstanceOf(Uint8Array);
    }
  } finally {
    transport.close();
  }
});
