import { describe, expect, it } from "vitest";
import { fieldLines } from "../../../../../apps/sypi/src/features/extensions/kit.tsx";

describe("a text field", () => {
  it("is one row until its value wraps, then grows to show all of it, up to four", () => {
    expect(fieldLines("", 30, 4)).toBe(1);
    expect(fieldLines("a".repeat(29), 30, 4)).toBe(1);
    expect(fieldLines("a".repeat(30), 30, 4)).toBe(2);
    expect(fieldLines("a".repeat(70), 30, 4)).toBe(3);
    expect(fieldLines("a".repeat(500), 30, 4)).toBe(4);
  });
});
