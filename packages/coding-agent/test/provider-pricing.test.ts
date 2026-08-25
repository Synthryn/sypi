import { describe, expect, it } from "vitest";
import {
  getProviderPricingNotice,
  getProviderPricingStatus,
} from "../src/core/provider-pricing.ts";

const deepSeekFlash = { provider: "deepseek", id: "deepseek-v4-flash" } as const;

function atUtc(time: string): Date {
  return new Date(`2026-08-13T${time}:00.000Z`);
}

describe("provider pricing schedules", () => {
  it("detects DeepSeek peak windows at their UTC boundaries", () => {
    expect(getProviderPricingStatus(deepSeekFlash, atUtc("00:59"))).toBeUndefined();
    expect(getProviderPricingStatus(deepSeekFlash, atUtc("01:00"))?.window).toEqual({
      start: "01:00",
      end: "04:00",
    });
    expect(getProviderPricingStatus(deepSeekFlash, atUtc("03:59"))?.windowIndex).toBe(0);
    expect(getProviderPricingStatus(deepSeekFlash, atUtc("04:00"))).toBeUndefined();
    expect(getProviderPricingStatus(deepSeekFlash, atUtc("05:59"))).toBeUndefined();
    expect(getProviderPricingStatus(deepSeekFlash, atUtc("06:00"))?.windowIndex).toBe(1);
    expect(getProviderPricingStatus(deepSeekFlash, atUtc("09:59"))?.windowIndex).toBe(1);
    expect(getProviderPricingStatus(deepSeekFlash, atUtc("10:00"))).toBeUndefined();
  });

  it("only applies a model-specific schedule to its declared models", () => {
    expect(
      getProviderPricingStatus({ provider: "deepseek", id: "deepseek-other" }, atUtc("02:00")),
    ).toBeUndefined();
    expect(
      getProviderPricingStatus({ provider: "other-provider", id: "any-model" }, atUtc("02:00")),
    ).toBeUndefined();
  });

  it("formats an actionable peak pricing notice", () => {
    expect(getProviderPricingNotice(deepSeekFlash, atUtc("02:00"))).toMatchObject({
      key: "deepseek/deepseek-v4-flash:2026-08-13:0",
      message:
        "pricing: deepseek/deepseek-v4-flash is in peak hours (01:00–04:00, 06:00–10:00 UTC); requests may cost more",
    });
  });
});
