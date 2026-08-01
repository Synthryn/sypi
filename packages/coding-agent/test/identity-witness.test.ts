import { beforeEach, describe, expect, it } from "vitest";
import {
  type IdentityObservation,
  onIdentityObservation,
  publishIdentityObservation,
  REDACTED_HEADER_VALUE,
  redactCredentialHeaders,
  resetIdentityWitness,
} from "../../../core/identity-witness.ts";

beforeEach(() => {
  resetIdentityWitness();
});

function observation(headers: Record<string, string>): IdentityObservation {
  return { provider: "anthropic", transport: "test", headers, at: 0 };
}

describe("core/identity-witness — redaction", () => {
  it("redacts credential header values case-insensitively, keeping the names", () => {
    const redacted = redactCredentialHeaders({
      Authorization: "Bearer sk-ant-oat01-secret",
      "X-Api-Key": "sk-ant-api03-secret",
      "proxy-authorization": "Basic secret",
      cookie: "session=secret",
      "user-agent": "claude-code/2.1.211",
      "x-app": "cli",
    });
    expect(redacted["Authorization"]).toBe(REDACTED_HEADER_VALUE);
    expect(redacted["X-Api-Key"]).toBe(REDACTED_HEADER_VALUE);
    expect(redacted["proxy-authorization"]).toBe(REDACTED_HEADER_VALUE);
    expect(redacted["cookie"]).toBe(REDACTED_HEADER_VALUE);
    expect(redacted["user-agent"]).toBe("claude-code/2.1.211");
    expect(redacted["x-app"]).toBe("cli");
    expect(JSON.stringify(redacted)).not.toContain("secret");
  });

  it("never lets a credential value reach a listener", () => {
    const seen: IdentityObservation[] = [];
    onIdentityObservation((o) => seen.push(o));
    publishIdentityObservation(observation({ authorization: "Bearer sk-ant-oat01-secret" }));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers["authorization"]).toBe(REDACTED_HEADER_VALUE);
    expect(JSON.stringify(seen)).not.toContain("sk-ant-oat01-secret");
  });
});

describe("core/identity-witness — publish/subscribe", () => {
  it("fans one observation out to every listener with its metadata intact", () => {
    const a: IdentityObservation[] = [];
    const b: IdentityObservation[] = [];
    onIdentityObservation((o) => a.push(o));
    onIdentityObservation((o) => b.push(o));
    publishIdentityObservation({
      provider: "anthropic",
      transport: "anthropic-sdk",
      headers: { "user-agent": "claude-code/2.1.211" },
      at: 42,
    });
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0]).toMatchObject({ provider: "anthropic", transport: "anthropic-sdk", at: 42 });
  });

  it("stops delivering after unsubscribe", () => {
    const seen: IdentityObservation[] = [];
    const unsubscribe = onIdentityObservation((o) => seen.push(o));
    publishIdentityObservation(observation({}));
    unsubscribe();
    publishIdentityObservation(observation({}));
    expect(seen).toHaveLength(1);
  });

  it("contains a throwing listener: the publisher never throws, others still hear", () => {
    const seen: IdentityObservation[] = [];
    onIdentityObservation(() => {
      throw new Error("bad listener");
    });
    onIdentityObservation((o) => seen.push(o));
    expect(() => publishIdentityObservation(observation({}))).not.toThrow();
    expect(seen).toHaveLength(1);
  });

  it("resetIdentityWitness drops every listener (test isolation)", () => {
    const seen: IdentityObservation[] = [];
    onIdentityObservation((o) => seen.push(o));
    resetIdentityWitness();
    publishIdentityObservation(observation({}));
    expect(seen).toEqual([]);
  });
});
