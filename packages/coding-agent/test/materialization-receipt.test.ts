import { describe, expect, it } from "vitest";
import { isExactMaterializationReceipt } from "../src/core/package-manager.ts";

describe("materialization receipt", () => {
  const request = {
    source: "npm:@synthryn/sypi-theme-pack-ember@0.3.0",
    reason: "missing",
  } as const;
  const requirements = [{ kind: "system-tool", name: "npm" }] as const;

  it("accepts only a complete exact receipt", () => {
    expect(
      isExactMaterializationReceipt(
        {
          request,
          requirements,
          acceptance: { type: "accepted", request, requirements },
        },
        request,
      ),
    ).toBe(true);
  });

  it("refuses mismatched request or acceptance requirements", () => {
    expect(
      isExactMaterializationReceipt(
        {
          request: { ...request, reason: "refresh" },
          requirements,
          acceptance: { type: "accepted", request, requirements },
        },
        request,
      ),
    ).toBe(false);
    expect(
      isExactMaterializationReceipt(
        {
          request,
          requirements,
          acceptance: { type: "accepted", request, requirements: { kind: "unknown" } },
        },
        request,
      ),
    ).toBe(false);
  });
});
