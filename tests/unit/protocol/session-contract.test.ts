import { expect, it, vi } from "vitest";
import {
  dispatchControlFrame,
  MAX_CONTROL_FRAME_BYTES,
  MAX_CONTROL_NESTING,
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../packages/protocol/src/session-contract.ts";

function line(json: string): Uint8Array {
  return new TextEncoder().encode(`${json}\n`);
}

function jsonFrameOfBytes(byteLength: number): Uint8Array {
  const prefix = '{"payload":"';
  const suffix = '"}\n';
  const valueLength = byteLength - prefix.length - suffix.length;
  return new TextEncoder().encode(`${prefix}${"x".repeat(valueLength)}${suffix}`);
}

function isControlArray(value: ControlValue): value is readonly ControlValue[] {
  return Array.isArray(value);
}

function object(value: ControlValue): ControlObject {
  if (value === null || typeof value !== "object" || isControlArray(value)) {
    throw new TypeError("expected JSON object");
  }
  return value;
}

function field(value: ControlValue, name: string): ControlValue {
  const found = object(value)[name];
  if (found === undefined) throw new TypeError(`missing field ${name}`);
  return found;
}

it("ambiguous control values fail before dispatch with identical logical identities", () => {
  const dispatched: { value: ControlValue; logicalIdentity: string }[] = [];
  const dispatch = (value: ControlValue, logicalIdentity: string) => {
    dispatched.push({ value, logicalIdentity });
    return logicalIdentity;
  };

  const tooDeep = `${"[".repeat(MAX_CONTROL_NESTING + 1)}null${"]".repeat(MAX_CONTROL_NESTING + 1)}`;
  const withinLimitFrame = jsonFrameOfBytes(MAX_CONTROL_FRAME_BYTES);
  const oversizedValidFrame = jsonFrameOfBytes(MAX_CONTROL_FRAME_BYTES + 1);
  expect(withinLimitFrame.byteLength).toBe(MAX_CONTROL_FRAME_BYTES);
  expect(oversizedValidFrame.byteLength).toBe(MAX_CONTROL_FRAME_BYTES + 1);
  expect(oversizedValidFrame[oversizedValidFrame.length - 1]).toBe(0x0a);
  const invalidFrames = [
    line('{"params":{"name":"first","na\\u006de":"second"}}'),
    line('{"id":9007199254740993}'),
    line('{"text":"\\uD800"}'),
    line('{"text":"bad\u0001control"}'),
    Uint8Array.from([0x7b, 0x22, 0x76, 0x22, 0x3a, 0xff, 0x7d, 0x0a]),
    oversizedValidFrame,
    line(tooDeep),
    new TextEncoder().encode("{}\n{}\n"),
    new TextEncoder().encode("{}"),
  ];

  for (const frame of invalidFrames) {
    expect(() => dispatchControlFrame(frame, dispatch)).toThrow(SyntaxError);
  }
  expect(dispatched).toHaveLength(0);
  expect(typeof dispatchControlFrame(withinLimitFrame, dispatch)).toBe("string");
  expect(dispatched).toHaveLength(1);

  const firstBytes = line(
    '{"jsonrpc":"2.0","method":"probe","params":{"sequence":"9007199254740993","payload":{"a":1,"b":2}}}',
  );
  const reorderedBytes = line(
    '{"params":{"payload":{"b":2,"a":1},"sequence":"9007199254740993"},"method":"probe","jsonrpc":"2.0"}',
  );
  const first = parseControlFrame(firstBytes);
  const reordered = parseControlFrame(reorderedBytes);
  expect(JSON.stringify(first.value)).toContain('"sequence":"9007199254740993"');
  expect(first.logicalIdentity).toBe(reordered.logicalIdentity);

  const changed = parseControlFrame(
    line(
      '{"jsonrpc":"2.0","method":"probe","params":{"sequence":"9007199254740993","payload":{"a":1,"b":3}}}',
    ),
  );
  expect(first.logicalIdentity).not.toBe(changed.logicalIdentity);

  const absent = parseControlFrame(line('{"method":"probe","params":{}}'));
  const explicitNull = parseControlFrame(line('{"method":"probe","params":{"target":null}}'));
  expect(Object.hasOwn(object(field(absent.value, "params")), "target")).toBe(false);
  expect(Object.hasOwn(object(field(explicitNull.value, "params")), "target")).toBe(true);
  expect(absent.logicalIdentity).not.toBe(explicitNull.logicalIdentity);

  expect(dispatchControlFrame(firstBytes, dispatch)).toBe(first.logicalIdentity);
  expect(dispatched).toHaveLength(2);
  expect(dispatched[1]?.logicalIdentity).toBe(first.logicalIdentity);

  const fetch = vi.fn<() => void>();
  vi.stubGlobal("fetch", fetch);
  try {
    const inert = parseControlFrame(
      line(
        '{"payload":{"$ref":"https://example.invalid/schema","data":{"__proto__":{"polluted":true}}}}',
      ),
    );
    const payload = object(field(inert.value, "payload"));
    const data = object(field(payload, "data"));
    expect(Object.getPrototypeOf(payload)).toBeNull();
    expect(Object.getPrototypeOf(data)).toBeNull();
    expect(Object.hasOwn(data, "__proto__")).toBe(true);
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
