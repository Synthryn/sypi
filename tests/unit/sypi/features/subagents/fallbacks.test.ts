import { describe, expect, it } from "vitest";
import { subagentsFallbacks } from "../../../../../apps/sypi/src/config/domains/subagents.ts";

describe("fallback chain setting", () => {
  it("accepts an ordered list of models per role", () => {
    const chain = [
      { credential: "work", model: "small" },
      { credential: "home", model: "tiny" },
    ];
    expect(subagentsFallbacks.parse({ review: chain })).toEqual({ value: { review: chain } });
  });

  it.each([
    ["a list instead of a table", [{ credential: "a", model: "b" }]],
    ["a chain that is not a list", { review: "small" }],
    ["a model without its credential", { review: [{ model: "small" }] }],
    ["an empty model", { review: [{ credential: "a", model: "" }] }],
    [
      "more than eight models",
      { review: Array.from({ length: 9 }, () => ({ credential: "a", model: "b" })) },
    ],
  ])("refuses %s", (_name, value) => {
    expect(subagentsFallbacks.parse(value)).toHaveProperty("error");
  });
});
