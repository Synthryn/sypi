import { describe, expect, it } from "vitest";
import { contrast } from "../../../../../../../apps/sypi/src/theme/color.ts";
import {
  LINE_CONTRAST,
  TEXT_CONTRAST,
  tameMermaidStyles,
  tamePalette,
} from "../../../../../../../apps/sypi/src/features/diagrams/engine/contrast.ts";

const muddy = {
  scheme: "dark" as const,
  canvas: "#1a1a1a",
  surface: "#2a2a2a",
  raised: "#333333",
  ink: "#555555",
  subtle: "#2f2f2f",
  border: "#303030",
  accent: "#3a3a3a",
};

describe("diagram contrast", () => {
  it("moves a washed-out theme to readable text and visible lines", () => {
    const p = tamePalette(muddy);
    for (const bg of [p.canvas, p.surface, p.raised])
      expect(contrast(p.ink, bg)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    for (const line of [p.subtle, p.accent, p.border])
      for (const bg of [p.canvas, p.surface])
        expect(contrast(line, bg)).toBeGreaterThanOrEqual(LINE_CONTRAST);
    expect(p.canvas).toBe(muddy.canvas);
  });

  it("leaves a theme that already passes alone", () => {
    const fine = {
      ...muddy,
      ink: "#ffffff",
      subtle: "#ffffff",
      border: "#ffffff",
      accent: "#ffffff",
    };
    expect(tamePalette(fine)).toEqual(fine);
  });

  it("fixes the author's own style colours in Mermaid", () => {
    const out = tameMermaidStyles(
      "flowchart TD\n A-->B\n style A fill:#ffff00,color:#ffffaa,stroke:#222222\n classDef warn fill:#003300\n linkStyle 0 stroke:#1b1b1b",
      muddy,
    );
    const pick = (line: RegExp, key: string) =>
      new RegExp(`${key}:(#[0-9a-f]{6})`).exec(line.exec(out)?.[0] ?? "")?.[1] ?? "";
    expect(contrast(pick(/style A.*/, "color"), "#ffff00")).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    expect(contrast(pick(/style A.*/, "stroke"), muddy.canvas)).toBeGreaterThanOrEqual(
      LINE_CONTRAST,
    );
    expect(contrast(pick(/classDef.*/, "color"), "#003300")).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    expect(contrast(pick(/linkStyle.*/, "stroke"), muddy.canvas)).toBeGreaterThanOrEqual(
      LINE_CONTRAST,
    );
    expect(out).toContain("A-->B");
  });
});
