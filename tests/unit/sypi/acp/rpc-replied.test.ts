import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { RpcPeer } from "../../../../packages/runtime/src/acp/rpc.ts";

it("runs the replied hook only after the reply frame is written", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const events: string[] = [];
  output.on("data", (chunk: Buffer) =>
    events.push(`wrote ${chunk.toString().includes('"result"')}`),
  );
  void new RpcPeer(input, output, {
    request: async () => ({ ok: true }),
    notification: () => undefined,
    closed: () => undefined,
    replied: () => void events.push("replied"),
  });
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "m", params: {} })}\n`);
  await vi.waitFor(() => expect(events).toEqual(["wrote true", "replied"]));
});
