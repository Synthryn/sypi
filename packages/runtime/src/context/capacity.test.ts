import { expect, it } from "vitest";
import { assessContextCapacity, modelContextLimits, UNKNOWN_MODEL_LIMITS } from "./capacity.ts";

const limits = modelContextLimits({
  contextWindow: 1000,
  maxInputTokens: null,
  maxOutputTokens: 200,
  source: "trusted binding fixture",
});
const assess = (tokens: number, status: "known" | "estimated" = "estimated") =>
  assessContextCapacity({
    observation: { tokens, status, source: "fixture" },
    limits,
    outputReserve: 100,
    warningThreshold: 90,
  });

it("warns at the configured boundary and distinguishes estimated from known overflow", () => {
  expect(assess(809).trigger).toBe("none");
  expect(assess(810)).toMatchObject({ trigger: "warning", inputAllowance: 900, ratio: 0.9 });
  expect(assess(901).trigger).toBe("estimated-overflow");
  expect(assess(901, "known").trigger).toBe("known-overflow");
  expect(
    assessContextCapacity({
      observation: { tokens: 1, status: "estimated", source: "fixture" },
      limits,
      outputReserve: 201,
      warningThreshold: 90,
    }).trigger,
  ).toBe("known-overflow");
});

it("keeps requests with unknown model limits usable without inventing a percentage", () => {
  expect(
    assessContextCapacity({
      observation: { tokens: 5000, status: "estimated", source: "fixture" },
      limits: UNKNOWN_MODEL_LIMITS,
      outputReserve: 100,
      warningThreshold: 90,
    }),
  ).toMatchObject({ trigger: "none", ratio: null, inputAllowance: null });
});

it("rejects invalid binding metadata instead of treating it as unknown", () => {
  expect(() => modelContextLimits({ ...limits, contextWindow: -1 })).toThrow(
    "invalid model context limits",
  );
  expect(() => modelContextLimits({ ...limits, maxInputTokens: 1.5 })).toThrow(
    "invalid model context limits",
  );
  expect(() => modelContextLimits({ ...limits, extra: 1 })).toThrow("invalid model context limits");
});
