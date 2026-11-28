import { expect, it } from "vitest";
import type { PluginHostEnvelope } from "../../protocol/src/plugin-host-contract.ts";
import { hostSender } from "./send.ts";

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
