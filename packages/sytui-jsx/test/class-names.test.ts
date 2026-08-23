import { describe, expect, it } from "vitest";

import { cx, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS } from "../src/index.ts";

describe("cx", () => {
  it("composes conditional and nested utility values in order", () => {
    expect(cx("row", false, ["p-1", undefined, ["bg-surface", "fg-text"]])).toBe(
      "row p-1 bg-surface fg-text",
    );
  });

  it("keeps runtime theme aliases available to the canonical compiler", () => {
    expect(cx("card", "focus:border-accent")).toBe("card focus:border-accent");
  });

  it("rejects oversized composition before scene admission", () => {
    expect(() => cx(Array.from({ length: MAX_CLASS_NAME_TOKENS + 1 }, () => "row"))).toThrow(
      /at most 256 utility tokens/u,
    );
    expect(() => cx("x".repeat(MAX_CLASS_NAME_LENGTH + 1))).toThrow(/at most 16384 characters/u);
  });
});
