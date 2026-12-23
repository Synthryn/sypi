import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  encodePublicRequest,
  encodePublicResult,
  encodePublicFailure,
  negotiatePublicHandshake,
  parsePublicRequest,
  parsePublicResult,
  parsePublicFailure,
  PUBLIC_BOOTSTRAP_LIMITS,
} from "../../../packages/plugin-sdk/src/protocol.ts";

interface Control {
  name: string;
  operation: "request" | "replay" | "failure" | "handshake";
  accepted: boolean;
  raw?: string;
  hex?: string;
  padding?: number;
  major?: number;
  requiredFeatures?: string[];
}

const check = (control: Control) => {
  if (control.operation === "handshake") {
    const params = {
      protocols: [{ major: control.major ?? 1, minor: 0 }],
      applicationVersion: { major: 0, minor: 1, patch: 0 },
      peer: { kind: "client" as const, declaredId: "client" },
      requiredFeatures: control.requiredFeatures ?? [],
      optionalFeatures: [],
      requiredInteractions: [],
      optionalInteractions: [],
      limits: PUBLIC_BOOTSTRAP_LIMITS,
    };
    const decoded = parsePublicRequest(encodePublicRequest("client.handshake", "request", params));
    if (decoded.method !== "client.handshake") throw new Error("expected handshake");
    const protocol = negotiatePublicHandshake(decoded.params).protocol;
    return {
      decoded: protocol,
      expected: () => ({ major: 1, minor: 0 }),
      roundtrip: () => protocol,
    };
  }
  const frame = control.hex
    ? Buffer.from(control.hex, "hex")
    : Buffer.from(`${" ".repeat(control.padding ?? 0)}${control.raw ?? ""}`);
  const limits = { ...PUBLIC_BOOTSTRAP_LIMITS, frameBytes: 1024 };
  if (control.operation === "request") {
    const decoded = parsePublicRequest(frame, limits);
    return {
      decoded,
      expected: (): unknown => JSON.parse(control.raw ?? ""),
      roundtrip: (): unknown =>
        parsePublicRequest(encodePublicRequest(decoded.method, decoded.id, decoded.params)),
    };
  } else if (control.operation === "replay") {
    const decoded = parsePublicResult("client.session.replay", frame, "request", limits);
    return {
      decoded,
      expected: (): unknown => JSON.parse(control.raw ?? "").result,
      roundtrip: (): unknown =>
        parsePublicResult(
          "client.session.replay",
          encodePublicResult("client.session.replay", "request", decoded),
          "request",
        ),
    };
  } else {
    const decoded = parsePublicFailure(frame, limits);
    return {
      decoded,
      expected: (): unknown => JSON.parse(control.raw ?? ""),
      roundtrip: (): unknown => parsePublicFailure(encodePublicFailure(decoded.id, decoded.error)),
    };
  }
};
it("source SDK codecs preserve the shared control corpus framing", () => {
  const controls = JSON.parse(
    readFileSync(
      new URL("../../fixtures/protocol-peer/control-values.json", import.meta.url),
      "utf8",
    ),
  ) as Control[];
  const accepted = controls.filter((item) => item.accepted);
  const rejected = controls.filter((item) => !item.accepted);
  expect(accepted.length).toBeGreaterThan(0);
  expect(rejected.length).toBeGreaterThan(0);
  for (const control of accepted) {
    const result = check(control);
    expect(result.decoded, control.name).toEqual(result.expected());
    expect(result.roundtrip(), control.name).toEqual(result.decoded);
  }
  for (const control of rejected) {
    expect(() => check(control), control.name).toThrow(Error);
  }
});
