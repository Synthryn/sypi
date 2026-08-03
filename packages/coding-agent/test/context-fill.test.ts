import { describe, expect, it } from "vitest";
import {
  CONTEXT_RED_PCT,
  CONTEXT_WARN_PCT,
  contextFillLevel,
  contextFillPercent,
} from "../src/core/context-fill.ts";

describe("context fill", () => {
  it("classifies warning boundaries", () => {
    expect(contextFillLevel(CONTEXT_WARN_PCT - 1)).toBe("ok");
    expect(contextFillLevel(CONTEXT_WARN_PCT)).toBe("warn");
    expect(contextFillLevel(CONTEXT_RED_PCT)).toBe("red");
  });

  it("prefers host-reported percentage", () => {
    expect(contextFillPercent({ tokens: 100, contextWindow: 1_000, percent: 42 })).toBe(42);
  });

  it("derives percentage only from a valid window", () => {
    expect(contextFillPercent({ tokens: 850, contextWindow: 1_000, percent: null })).toBe(85);
    expect(contextFillPercent({ tokens: 850, contextWindow: 0, percent: null })).toBeUndefined();
    expect(
      contextFillPercent({ tokens: null, contextWindow: 1_000, percent: null }),
    ).toBeUndefined();
    expect(contextFillPercent(undefined)).toBeUndefined();
  });
});
