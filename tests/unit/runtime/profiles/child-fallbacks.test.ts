import { expect, it } from "vitest";
import {
  resolveChildWork,
  resolveFallbacks,
} from "../../../../packages/runtime/src/profiles/child-work.ts";

const step = { credentialReference: "alt-account", modelReference: "alt-model" };

it("a profile's role may carry an ordered fallback chain, and its absence changes nothing", () => {
  expect(resolveChildWork({ roles: [] }).fallbacks).toBeUndefined();
  expect(resolveChildWork({ roles: [], fallbacks: { review: [step] } }).fallbacks).toEqual({
    review: [step],
  });
});

it.each([
  ["a list instead of a table", [step]],
  ["a chain that is not a list", { review: step }],
  ["a step with extra keys", { review: [{ ...step, effort: "high" }] }],
  ["a step without a model", { review: [{ credentialReference: "a" }] }],
  ["more than eight steps", { review: Array.from({ length: 9 }, () => step) }],
])("refuses %s", (_name, value) => {
  expect(() => resolveFallbacks(value)).toThrow(TypeError);
});
