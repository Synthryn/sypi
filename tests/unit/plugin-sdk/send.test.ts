import { expect, it } from "vitest";
import type { PluginHostEnvelope } from "../../../packages/protocol/src/plugin-host-contract.ts";
import { hostFrameId, hostSender } from "../../../packages/plugin-sdk/src/send.ts";

const frame = (output: unknown) =>
  ({ jsonrpc: "2.0", id: "r1", result: { output } }) as unknown as PluginHostEnvelope;
const sink = () => {
  const lines: string[] = [];
  return { lines, send: hostSender((line) => lines.push(line)) };
};

it("writes a valid frame as one line", () => {
  const { lines, send } = sink();
  send(frame({ rows: [{ cost: 120 }] }));
  expect(lines).toHaveLength(1);
  expect(lines[0]?.endsWith("\n")).toBe(true);
});

it("names the path of a fraction and writes nothing", () => {
  const { lines, send } = sink();
  expect(() => send(frame({ rows: [{ cost: 1.2 }] }))).toThrow(
    "$.result.output.rows[0].cost=1.2 is not a safe integer",
  );
  expect(lines).toEqual([]);
});

it("refuses unsafe integers, non-finite numbers and undefined-like values", () => {
  const { send } = sink();
  expect(() => send(frame({ a: Number.MAX_SAFE_INTEGER + 2 }))).toThrow("$.result.output.a=");
  expect(() => send(frame({ a: Number.NaN }))).toThrow("$.result.output.a=NaN");
  expect(() => send(frame({ a: () => 1 }))).toThrow("$.result.output.a is function");
});

it("refuses nesting past the limit and oversized frames", () => {
  const lines: string[] = [];
  const send = hostSender(
    (line) => lines.push(line),
    () => ({ frameBytes: 200, nesting: 6 }),
  );
  expect(() => send(frame({ a: { b: { c: { d: {} } } } }))).toThrow("nested deeper than 6");
  expect(() => send(frame("x".repeat(300)))).toThrow("exceeds the 200 byte frame limit");
  expect(lines).toEqual([]);
});

const image = (bytes: number) =>
  frame({
    status: "captured",
    operation: "read-image",
    path: "shot.png",
    mimeType: "image/png",
    data: Buffer.alloc(bytes).toString("base64"),
  });

it("accepts a read-image result within the 64 KiB frame and refuses one over it by name", () => {
  const { lines, send } = sink();
  send(image(40_000));
  expect(lines).toHaveLength(1);
  expect(() => send(image(50_000))).toThrow(
    /read-image result "shot\.png".*65536 byte frame limit/u,
  );
  expect(lines).toHaveLength(1);
});

const channel = (text: string) =>
  ({
    jsonrpc: "2.0",
    method: "plugin.channel.inbound",
    params: { instanceId: "i1", channelId: "slack", sender: "U1", conversation: "C1", text },
  }) as unknown as PluginHostEnvelope;

it("refuses a channel frame the host would refuse, before it is written", () => {
  const { lines, send } = sink();
  send(channel("ok"));
  expect(lines).toHaveLength(1);
  expect(() => send(channel("x".repeat(8193)))).toThrow("plugin.channel.inbound");
  expect(() => send(channel("世".repeat(3000)))).toThrow("plugin.channel.inbound");
  expect(() => send(channel("a\ud83d"))).toThrow("plugin.channel.inbound");
  expect(lines).toHaveLength(1);
});

it("reads a string id from a frame given as text or bytes, and nothing else", () => {
  const line = '{"jsonrpc":"2.0","id":"r7","result":{}}';
  expect(hostFrameId(line)).toBe("r7");
  expect(hostFrameId(Buffer.from(line))).toBe("r7");
  expect(hostFrameId('{"jsonrpc":"2.0","id":7,"result":{}}')).toBeUndefined();
  expect(hostFrameId('{"jsonrpc":"2.0","method":"plugin.ping"}')).toBeUndefined();
  expect(hostFrameId("[1]")).toBeUndefined();
  expect(() => hostFrameId("not json")).toThrow(/JSON/);
});

const reply = (id: string, result: object) =>
  ({ jsonrpc: "2.0", id, result }) as unknown as PluginHostEnvelope;

it("reports a call whose result was too large as finished, not as an unknown outcome", () => {
  const { lines, send } = sink();
  const failed = { status: "failed", effects: "unknown", reason: "too large" };
  expect(() => send(reply("r1", { status: "completed", output: "x".repeat(70_000) }))).toThrow(
    "65536 byte frame limit",
  );
  send(reply("r2", failed));
  send(reply("r1", failed));
  send(reply("r1", failed));
  expect(lines.map((line) => JSON.parse(line).result)).toEqual([
    failed,
    { ...failed, effects: "known", outputLost: true },
    failed,
  ]);
});
