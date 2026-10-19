import assert from "node:assert/strict";
import { expect, it } from "vitest";
import {
  encodePublicRequest,
  parsePublicFailure,
  PUBLIC_BOOTSTRAP_LIMITS,
  PublicContractError,
  PublicWireError,
} from "../../../protocol/src/public-session-contract.ts";
import { projectPublicFailure } from "./public-failure.ts";

const limits = PUBLIC_BOOTSTRAP_LIMITS;
const line = (value: unknown) => Buffer.from(`${JSON.stringify(value)}\n`);
const request = encodePublicRequest("client.session.detach", "trusted-id", { attachmentId: "a" });

it("public error replies preserve trusted request ids and suppress notification responses", () => {
  const result = projectPublicFailure(request, new PublicContractError("not-authorized"), limits);
  expect(result.close).toBe(false);
  assert.ok(result.reply);
  expect(parsePublicFailure(result.reply)).toEqual({
    jsonrpc: "2.0",
    id: "trusted-id",
    error: { code: -32000, message: "Request unavailable", data: { kind: "not-authorized" } },
  });
  const untrusted = projectPublicFailure(request, new PublicWireError(-32602, "forged-id"), limits);
  assert.ok(untrusted.reply);
  expect(parsePublicFailure(untrusted.reply)).toMatchObject({
    id: "trusted-id",
    error: { code: -32000, data: { kind: "unavailable" } },
  });
  for (const method of ["client.session.detach", "unsupported.method"]) {
    expect(
      projectPublicFailure(line({ jsonrpc: "2.0", method, params: null }), untrusted, limits),
    ).toEqual({ reply: null, close: false });
  }
});

it("public error replies bound malformed input and keep exception accessors opaque", () => {
  let accesses = 0;
  const opaque = Object.create(PublicContractError.prototype, {
    kind: {
      get() {
        accesses++;
        throw new Error("private kind");
      },
    },
    message: {
      get() {
        accesses++;
        throw new Error("private message");
      },
    },
  });
  const proxy = new Proxy(
    {},
    {
      get() {
        accesses++;
        throw new Error("private property");
      },
      getPrototypeOf() {
        accesses++;
        throw new Error("private prototype");
      },
      getOwnPropertyDescriptor() {
        accesses++;
        throw new Error("private descriptor");
      },
    },
  );
  for (const failure of [opaque, proxy, new Error("private token")]) {
    const result = projectPublicFailure(request, failure, limits);
    assert.ok(result.reply);
    expect(parsePublicFailure(result.reply)).toMatchObject({
      id: "trusted-id",
      error: { code: -32000, data: { kind: "unavailable" } },
    });
    expect(Buffer.from(result.reply).toString()).not.toContain("private");
  }
  expect(accesses).toBe(0);
  const malformed = projectPublicFailure(Buffer.from("{\n"), opaque, limits);
  expect(malformed.close).toBe(true);
  assert.ok(malformed.reply);
  expect(parsePublicFailure(malformed.reply)).toMatchObject({ id: null, error: { code: -32700 } });
  for (const frame of [
    Buffer.alloc(limits.frameBytes + 1),
    Buffer.from("{"),
    Buffer.from("{}\n{}\n"),
  ]) {
    expect(projectPublicFailure(frame, opaque, limits)).toEqual({ reply: null, close: true });
  }
  expect(projectPublicFailure(request, opaque, { ...limits, frameBytes: 1 })).toEqual({
    reply: null,
    close: true,
  });
  expect(projectPublicFailure(request, opaque, { ...limits, identifierBytes: 1 })).toEqual({
    reply: null,
    close: true,
  });
});

it("public error replies retain invalid parameter ids without granting unsupported work", () => {
  for (const [method, params, code] of [
    ["client.session.detach", { attachmentId: "a", authority: true }, -32602],
    ["unsupported.method", {}, -32601],
  ] as const) {
    const result = projectPublicFailure(
      line({ jsonrpc: "2.0", id: "correlation", method, params }),
      new PublicContractError("not-authorized"),
      limits,
    );
    expect(result.close).toBe(false);
    assert.ok(result.reply);
    expect(parsePublicFailure(result.reply)).toMatchObject({ id: "correlation", error: { code } });
  }
  const invalid = projectPublicFailure(
    line({ jsonrpc: "2.0", id: "not-trusted", method: 7, params: {} }),
    null,
    limits,
  );
  expect(invalid.close).toBe(true);
  assert.ok(invalid.reply);
  expect(parsePublicFailure(invalid.reply)).toMatchObject({ id: null, error: { code: -32600 } });
  const permitted = projectPublicFailure(
    request,
    new PublicContractError("revision-conflict"),
    limits,
  );
  assert.ok(permitted.reply);
  expect(parsePublicFailure(permitted.reply)).toMatchObject({
    id: "trusted-id",
    error: { code: -32000, data: { kind: "revision-conflict" } },
  });
});
