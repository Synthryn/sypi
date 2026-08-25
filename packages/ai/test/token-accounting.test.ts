import { describe, expect, it } from "vitest";
import { countTokens, describeCount, resolveTokenizer } from "../src/tokens.ts";

describe("token accounting", () => {
  it("selects calibrated families by model and labels unknown models", () => {
    expect(resolveTokenizer("claude-sonnet-4")).toEqual({ family: "claude", calibrated: true });
    expect(resolveTokenizer("gpt-4o")).toEqual({ family: "o200k", calibrated: true });
    expect(resolveTokenizer("vendor/unknown")).toEqual({ family: "cl100k", calibrated: false });
  });

  it("applies only own family overrides before built-in rules", () => {
    const overrides = Object.create({ gpt: "claude" }) as Record<
      string,
      "claude" | "o200k" | "cl100k"
    >;
    overrides.vendor = "o200k";

    expect(resolveTokenizer("vendor/model", overrides)).toEqual({
      family: "o200k",
      calibrated: true,
    });
    expect(resolveTokenizer("gpt-4o", overrides)).toEqual({
      family: "o200k",
      calibrated: true,
    });
  });

  it("uses provider counts before local estimates", () => {
    const reported = countTokens("ignored", { model: "gpt-4o", reported: 17 });
    expect(reported).toMatchObject({ tokens: 17, source: "provider", bound: 0 });
    const unknown = countTokens("input", { model: "vendor/unknown" });
    expect(unknown.worstCase).toBeGreaterThanOrEqual(unknown.tokens);
    expect(describeCount(unknown)).toContain("not calibrated");
  });
});
