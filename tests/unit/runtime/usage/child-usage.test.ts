import { describe, expect, it } from "vitest";
import { createChildUsage } from "../../../../packages/runtime/src/usage/child-usage.ts";

const call = (
  inputTokens: number,
  outputTokens: number,
  cachedInputTokens: number | null = null,
  costUsd: number | null = null,
) => ({ inputTokens, outputTokens, cachedInputTokens, costUsd });

describe("per-child usage", () => {
  it("sums the tokens of every provider call and keeps children apart", () => {
    const usage = createChildUsage();
    usage.record("a", "e1:1", call(10, 2, 4));
    usage.record("a", "e2:1", call(20, 3));
    usage.record("b", "e1:1", call(7, 1));
    expect(usage.of("a")).toEqual({ inputTokens: 30, outputTokens: 5, cachedInputTokens: 4 });
    expect(usage.of("b")).toEqual({ inputTokens: 7, outputTokens: 1, cachedInputTokens: 0 });
    expect(usage.of("nobody")).toBeUndefined();
    expect(usage.field("nobody")).toEqual({});
  });

  it("counts a call once however often it is noted", () => {
    const usage = createChildUsage();
    usage.record("a", "e1:1", call(10, 2));
    usage.record("a", "e1:1", call(10, 2));
    expect(usage.of("a")).toMatchObject({ inputTokens: 10, outputTokens: 2 });
  });

  it("reports a cost only when a call reported one, summed in micro-dollars", () => {
    const usage = createChildUsage();
    usage.record("a", "e1:1", call(1, 1));
    expect(usage.of("a")).not.toHaveProperty("costMicroUsd");
    usage.record("a", "e2:1", call(1, 1, null, 0.0123));
    usage.record("a", "e3:1", call(1, 1));
    usage.record("a", "e4:1", call(1, 1, null, 0.0002));
    expect(usage.of("a")?.costMicroUsd).toBe(12500);
    usage.record("z", "e1:1", call(1, 1, null, 0));
    expect(usage.of("z")?.costMicroUsd).toBe(0);
  });

  it("keeps a child's total readable for good, whatever happens to other children", () => {
    const usage = createChildUsage();
    usage.record("a", "e1:1", call(10, 2, null, 0.01));
    const before = usage.field("a");
    usage.record("b", "e1:1", call(99, 99));
    expect(usage.field("a")).toEqual(before);
    expect(before.usage).toEqual({
      inputTokens: 10,
      outputTokens: 2,
      cachedInputTokens: 0,
      costMicroUsd: 10000,
    });
  });
});
