import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  ConnectDecoder,
  ConnectError,
  FLAG_COMPRESSED,
  FLAG_END_STREAM,
  connectErrorOf,
  frameConnect,
  statusOfConnect,
} from "../../../../../packages/runtime/src/providers/_shared/connect.ts";
import {
  ProtoWriter,
  all,
  doubleOf,
  first,
  numberOf,
  readFields,
  textOf,
} from "../../../../../packages/runtime/src/providers/_shared/protobuf.ts";

describe("protobuf wire subset", () => {
  it("round-trips varints beyond 32 bits, strings, nested messages, doubles and bytes", () => {
    const bytes = new ProtoWriter()
      .varint(1, 2n ** 40n + 5n)
      .string(2, "héllo")
      .message(3, new ProtoWriter().string(1, "inner").varint(2, 7))
      .double(4, -2.5)
      .bytes(5, new Uint8Array([0, 255]))
      .varint(6, true)
      .finish();
    const fields = readFields(bytes);
    expect(first(fields, 1)?.value).toBe(2n ** 40n + 5n);
    expect(textOf(fields, 2)).toBe("héllo");
    const inner = readFields(first(fields, 3)?.bytes ?? new Uint8Array());
    expect([textOf(inner, 1), numberOf(inner, 2)]).toEqual(["inner", 7]);
    expect(doubleOf(fields, 4)).toBe(-2.5);
    expect([...(first(fields, 5)?.bytes ?? [])]).toEqual([0, 255]);
    expect(numberOf(fields, 6)).toBe(1);
  });

  it("keeps repeated fields in order", () => {
    const fields = readFields(
      new ProtoWriter().string(1, "a").string(1, "b").varint(2, 1).string(1, "c").finish(),
    );
    expect(all(fields, 1).map((field) => textOf([field], 1))).toEqual(["a", "b", "c"]);
  });

  it("refuses truncated fields and unknown wire types instead of reading past the end", () => {
    const whole = new ProtoWriter().string(1, "hello").finish();
    expect(() => readFields(whole.subarray(0, whole.length - 2))).toThrow("truncated");
    expect(() => readFields(Uint8Array.from([0x0b]))).toThrow("wire type");
    expect(() => readFields(Uint8Array.from([0x08, 0xff]))).toThrow("truncated");
  });
});

describe("Connect envelope", () => {
  it("decodes frames split at any byte and inflates gzip payloads", () => {
    const plain = new TextEncoder().encode("plain");
    const zipped = new Uint8Array(gzipSync(new TextEncoder().encode("zipped")));
    const wire = Buffer.concat([frameConnect(plain), frameConnect(zipped, FLAG_COMPRESSED)]);
    const decoder = new ConnectDecoder();
    const out: string[] = [];
    for (let at = 0; at < wire.length; at += 3)
      for (const frame of decoder.decode(wire.subarray(at, at + 3)))
        out.push(Buffer.from(frame.payload).toString());
    expect(out).toEqual(["plain", "zipped"]);
    expect(decoder.leftover).toBe(0);
  });

  it("rejects a length prefix above the cap before buffering any of it", () => {
    const decoder = new ConnectDecoder(1024);
    const header = new Uint8Array([0, 0, 0xff, 0xff, 0xff]);
    expect(() => [...decoder.decode(header)]).toThrow(ConnectError);
  });

  it("reports a stream that ends inside a frame", () => {
    const decoder = new ConnectDecoder();
    const frame = frameConnect(new Uint8Array(10));
    expect([...decoder.decode(frame.subarray(0, 8))]).toEqual([]);
    expect(decoder.leftover).toBe(8);
    expect(frame[0]).not.toBe(FLAG_END_STREAM);
  });

  it("reads an error out of a trailer or error body and maps its code to an HTTP status", () => {
    expect(connectErrorOf('{"error":{"code":"unauthenticated","message":"x"}}')?.code).toBe(
      "unauthenticated",
    );
    expect(connectErrorOf('{"code":"unavailable","message":"x"}')?.code).toBe("unavailable");
    expect(connectErrorOf("{}")).toBeUndefined();
    expect(connectErrorOf("not json")).toBeUndefined();
    expect(
      ["unauthenticated", "permission_denied", "resource_exhausted", "unavailable", "internal"].map(
        statusOfConnect,
      ),
    ).toEqual([401, 403, 429, 503, 500]);
  });
});
