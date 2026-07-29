import { describe, expect, it } from "vitest";
import {
  checkField,
  checkFields,
  formatSummary,
  type IdentityFieldInput,
  type RecordedSample,
} from "./check.ts";
import { parseSamples, sampleKey } from "./samples.ts";

const NOW = Date.parse("2026-07-29T00:00:00.000Z");

function input(overrides: Partial<IdentityFieldInput> = {}): IdentityFieldInput {
  return {
    identity: "anthropic",
    provider: "anthropic",
    field: "client-id",
    presented: "shipped-value",
    installed: undefined,
    sample: undefined,
    noClientReason: undefined,
    ...overrides,
  };
}

function sample(overrides: Partial<RecordedSample> = {}): RecordedSample {
  return {
    value: "shipped-value",
    observedFrom: "the installed client",
    observedAt: "2026-07-01",
    verified: true,
    ...overrides,
  };
}

describe("checkField", () => {
  it("prefers the installed client and reports a match", () => {
    const row = checkField(input({ installed: "shipped-value" }), NOW);
    expect(row.status).toBe("match");
    expect(row.source).toBe("installed-client");
  });

  it("reports drift with both the presented and the installed value", () => {
    const row = checkField(input({ presented: "2.1.97", installed: "2.1.220" }), NOW);
    expect(row.status).toBe("drift");
    expect(row.detail).toContain("2.1.97");
    expect(row.detail).toContain("2.1.220");
  });

  it("lets the installed client outrank a recorded observation", () => {
    const row = checkField(input({ installed: "newer", sample: sample() }), NOW);
    expect(row.source).toBe("installed-client");
    expect(row.status).toBe("drift");
  });

  it("falls back to a verified observation", () => {
    const row = checkField(input({ sample: sample() }), NOW);
    expect(row.status).toBe("match");
    expect(row.source).toBe("recorded");
  });

  it("reports drift when the literal moved away from a verified observation", () => {
    const row = checkField(input({ sample: sample({ value: "other-value" }) }), NOW);
    expect(row.status).toBe("drift");
    expect(row.detail).toContain("other-value");
  });

  it("calls a verified observation stale once it ages past the window", () => {
    const row = checkField(input({ sample: sample({ observedAt: "2026-01-01" }) }), NOW);
    expect(row.status).toBe("stale");
    expect(row.detail).toContain("re-confirm");
  });

  it("treats an unreadable observation date as unchecked", () => {
    const row = checkField(input({ sample: sample({ observedAt: "whenever" }) }), NOW);
    expect(row.status).toBe("unchecked");
  });

  it("keeps an unverified pin visible rather than counting it as confirmation", () => {
    const row = checkField(input({ sample: sample({ verified: false }) }), NOW);
    expect(row.status).toBe("unchecked");
    expect(row.source).toBe("none");
    expect(row.detail).toContain("never confirmed");
  });

  it("still reports an unverified pin that moved, and says not to re-pin it", () => {
    const row = checkField(
      input({ presented: "edited", sample: sample({ verified: false }) }),
      NOW,
    );
    expect(row.status).toBe("drift");
    expect(row.detail).toContain("re-derive");
  });

  it("states why a field could not be checked instead of staying silent", () => {
    const row = checkField(input({ noClientReason: "the client ships closed source" }), NOW);
    expect(row.status).toBe("unchecked");
    expect(row.detail).toBe("the client ships closed source");
  });

  it("never leaves a field without a stated reason", () => {
    const row = checkField(input(), NOW);
    expect(row.status).toBe("unchecked");
    expect(row.detail).not.toBe("");
  });
});

describe("checkFields", () => {
  it("counts every status and fails only on drift", () => {
    const report = checkFields(
      [
        input({ installed: "shipped-value" }),
        input({ field: "user-agent", presented: "a", installed: "b" }),
        input({ field: "beta-flags", sample: sample({ observedAt: "2026-01-01" }) }),
        input({ field: "scope", noClientReason: "closed source" }),
      ],
      NOW,
    );
    expect(report.counts).toEqual({ match: 1, drift: 1, stale: 1, unchecked: 1 });
    expect(report.hasDrift).toBe(true);
    expect(formatSummary(report)).toContain("4 identity field(s)");
  });

  it("has no drift when nothing disagrees", () => {
    const report = checkFields([input({ installed: "shipped-value" })], NOW);
    expect(report.hasDrift).toBe(false);
  });
});

describe("recorded observations", () => {
  it("keys an observation by identity and field", () => {
    expect(sampleKey("anthropic", "client-id")).toBe("anthropic/client-id");
  });

  it("skips malformed entries rather than failing the run", () => {
    const parsed = parseSamples(
      JSON.stringify({
        "a/b": { value: "v", observedFrom: "f", observedAt: "2026-01-01", verified: true },
        "c/d": { value: 7 },
        "e/f": null,
      }),
    );
    expect(Object.keys(parsed)).toEqual(["a/b"]);
  });

  it("treats a missing verified flag as unverified", () => {
    const parsed = parseSamples(
      JSON.stringify({ "a/b": { value: "v", observedFrom: "f", observedAt: "2026-01-01" } }),
    );
    expect(parsed["a/b"]?.verified).toBe(false);
  });
});
