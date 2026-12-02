import { describe, expect, it } from "vitest";
import { chipsFit, fieldLines } from "../../../../../apps/sypi/src/features/extensions/kit.tsx";

describe("a card row of chips", () => {
  const caps = ["network.request", "presentation.publish"];

  it("stays chips where label and every chip share one row", () => {
    expect(chipsFit("Permissions", caps, 150, 2)).toBe(true);
  });

  it("turns to text where the last chip would sit alone on a second row", () => {
    expect(chipsFit("Permissions", caps, 45, 1)).toBe(false);
    expect(chipsFit("Permissions", caps, 50, 1)).toBe(false);
  });

  it("counts the padding of each chip and the gap before it", () => {
    // 4 + 3 = 7 cells of chip, 2 of label; the card takes 2 + 2 cells per side.
    expect(chipsFit("ab", ["abcd"], 9 + 2 * (1 + 2), 1)).toBe(true);
    expect(chipsFit("ab", ["abcd"], 8 + 2 * (1 + 2), 1)).toBe(false);
  });
});

describe("a text field", () => {
  it("is one row until its value wraps, then grows to show all of it, up to four", () => {
    expect(fieldLines("", 30)).toBe(1);
    expect(fieldLines("a".repeat(29), 30)).toBe(1);
    expect(fieldLines("a".repeat(30), 30)).toBe(2);
    expect(fieldLines("a".repeat(70), 30)).toBe(3);
    expect(fieldLines("a".repeat(500), 30)).toBe(4);
  });
});
