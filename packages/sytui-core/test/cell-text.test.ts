import { describe, expect, it } from "vitest";

import { cellWidth, truncateGraphemes, truncateToCells, wrapToCells } from "../src/index.ts";

const SAMPLES = ["界", "a\u0301", "👩‍💻", "क्ष", "กำ", "ภาษาไทย"] as const;

function lines(value: string): readonly string[] {
  return value.split("\n");
}

describe("cell-safe text helpers", () => {
  it("uses profile-aware grapheme cell widths", () => {
    expect(cellWidth("界")).toBe(2);
    expect(cellWidth("a\u0301")).toBe(1);
    expect(cellWidth("👩‍💻")).toBe(2);
    expect(cellWidth("क्ष")).toBe(1);
    expect(cellWidth("กำ")).toBe(1);
    expect(cellWidth("·")).toBe(1);
    expect(cellWidth("·", { profile: "sytui-unicode-17-cjk-wide-v1" })).toBe(2);
  });

  it("keeps grapheme clusters whole under the historical source-unit limit", () => {
    expect(truncateGraphemes("a\u0301b", 2)).toBe("a\u0301");
    expect(truncateGraphemes("👩‍💻x", 4)).toBe("");
    expect(truncateGraphemes("क्षx", 3)).toBe("क्ष");
  });

  it("preserves the catalogue marker while never exceeding 1-20 cells", () => {
    for (const sample of SAMPLES) {
      const source = `${sample}abcdefghijklmno`;
      for (let columns = 1; columns <= 20; columns += 1) {
        const result = truncateToCells(source, columns);
        expect(cellWidth(result)).toBeLessThanOrEqual(columns);
        expect(result).not.toMatch(/^[\u0300-\u036f\u093e-\u094c]/u);
      }
    }
    expect(truncateToCells("界abcdef", 5)).toBe("界...");
    expect(truncateToCells("a\u0301abcdef", 4)).toBe("a\u0301...");
    expect(truncateToCells("👩‍💻abcdef", 5)).toBe("👩‍💻...");
    expect(truncateToCells("क्षabcdef", 4)).toBe("क्ष...");
    expect(truncateToCells("กำabcdef", 4)).toBe("กำ...");
  });

  it("wraps CJK, combining, ZWJ, Indic, and Thai text at every narrow viewport", () => {
    for (const sample of SAMPLES) {
      const wrapped = wrapToCells(`${sample} ${sample} ${sample}`, 1);
      for (const line of lines(wrapped)) expect(cellWidth(line)).toBeLessThanOrEqual(1);
    }
    expect(wrapToCells("界", 1)).toBe("�");
    expect(wrapToCells("👩‍💻", 1)).toBe("�");
    expect(wrapToCells("a\u0301", 1)).toBe("a\u0301");
    for (let columns = 1; columns <= 20; columns += 1) {
      const wrapped = wrapToCells("ภาษาไทย ภาษาไทย", columns);
      for (const line of lines(wrapped)) expect(cellWidth(line)).toBeLessThanOrEqual(columns);
    }
  });
});
