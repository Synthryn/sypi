import { describe, expect, it } from "vitest";
import { contrast, parseHex } from "../../../../../apps/sypi/src/theme/color.ts";
import { CELL_COLOR_ROLES, resolveTheme } from "../../../../../apps/sypi/src/theme/derive.ts";
import { builtinThemes } from "../../../../../apps/sypi/src/theme/themes/builtin.ts";
import { COLOR_ROLES } from "../../../../../apps/sypi/src/theme/tokens.ts";
import {
  deriveFromAccent,
  FLAT,
  GROUPS,
  nudge,
  normalizeHex,
  pairsOf,
  warned,
} from "../../../../../apps/sypi/src/features/themes/model.ts";

const specs = new Map(builtinThemes().map((spec) => [spec.id, spec]));
const synthryn = resolveTheme("synthryn", specs);
const lightness = (hex: string): number => {
  const { r, g, b } = parseHex(hex);
  return (Math.max(r, g, b) + Math.min(r, g, b)) / 510;
};

describe("colour entry", () => {
  it("accepts short, bare, upper case and alpha forms and refuses what is no colour", () => {
    expect(normalizeHex("#ABC")).toBe("#aabbcc");
    expect(normalizeHex(" f16a46 ")).toBe("#f16a46");
    expect(normalizeHex("#ffffff1a")).toBe("#ffffff1a");
    for (const bad of ["", "#12", "#12345", "red", "#gggggg"])
      expect(normalizeHex(bad)).toBeUndefined();
  });
});

describe("nudging a colour", () => {
  it("lightens and darkens by the asked percent and stops at black and white", () => {
    expect(lightness(nudge("#808080", { lightness: 10 }))).toBeCloseTo(
      lightness("#808080") + 0.1,
      1,
    );
    expect(lightness(nudge("#808080", { lightness: -10 }))).toBeLessThan(lightness("#808080"));
    expect(nudge("#fafafa", { lightness: 50 })).toBe("#ffffff");
    expect(nudge("#050505", { lightness: -50 })).toBe("#000000");
  });

  it("turns the hue without changing how light it is, and keeps a translucent colour's alpha", () => {
    const turned = nudge("#f16a46", { hue: 120 });
    expect(turned).not.toBe("#f16a46");
    expect(lightness(turned)).toBeCloseTo(lightness("#f16a46"), 1);
    expect(nudge("#ffffff1a", { lightness: -20 })).toMatch(/^#[0-9a-f]{6}1a$/u);
    expect(nudge("#336699", { hue: 360 })).toBe("#336699");
  });
});

describe("deriving a theme from an accent", () => {
  it("builds a dark or a light ladder around the accent, which stays as given", () => {
    const dark = deriveFromAccent("#2a9d8f", "dark");
    const light = deriveFromAccent("#2a9d8f", "light");
    expect(dark.accent).toBe("#2a9d8f");
    expect(lightness(dark.canvas ?? "")).toBeLessThan(lightness(dark.surface ?? ""));
    expect(lightness(dark.surface ?? "")).toBeLessThan(lightness(dark.raised ?? ""));
    expect(lightness(light.canvas ?? "")).toBeLessThan(lightness(light.surface ?? ""));
    expect(lightness(dark.canvas ?? "")).toBeLessThan(0.5);
    expect(lightness(light.canvas ?? "")).toBeGreaterThan(0.5);
  });

  it("resolves into a theme whose derived text reaches AA on every surface", () => {
    for (const scheme of ["dark", "light"] as const) {
      const edits = deriveFromAccent("#7b61ff", scheme);
      const theme = resolveTheme(
        "mine",
        new Map(specs).set("mine", {
          id: "mine",
          name: "Mine",
          extends: "synthryn",
          scheme,
          colors: edits,
        }),
      );
      // The accent is text too: it is nudged until it reaches AA on the page and its cards.
      for (const ground of [theme.colors.canvas, theme.colors.surface]) {
        expect(contrast(theme.colors.accent, ground)).toBeGreaterThanOrEqual(4.5);
      }
      for (const ground of [theme.colors.canvas, theme.colors.surface, theme.colors.raised]) {
        expect(contrast(theme.colors.ink, ground)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(theme.colors.subtle, ground)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("contrast of a token", () => {
  it("lists the pairs a token sits in, worst first, and flags both sides of a failing pair", () => {
    expect(warned(synthryn).size).toBe(0);
    const washed = resolveTheme(
      "washed",
      new Map(specs).set("washed", {
        id: "washed",
        name: "Washed",
        extends: "synthryn",
        colors: { ink: "#2a2a2a" },
      }),
    );
    const pairs = pairsOf(washed, "ink");
    expect(pairs.length).toBeGreaterThan(3);
    expect(pairs[0]?.ratio).toBeLessThan(4.5);
    expect(pairs.map((p) => p.ratio)).toEqual(pairs.map((p) => p.ratio).toSorted((a, b) => a - b));
    expect(warned(washed).has("ink")).toBe(true);
    expect(warned(washed).has("canvas")).toBe(true);
    expect(pairsOf(synthryn, "border")).toEqual([]);
  });
});

describe("the token groups", () => {
  it("cover every authored colour role, so nothing in a theme is out of reach", () => {
    // Cell roles are always blended from the others against the canvas; no theme authors them.
    const derived = new Set<string>(CELL_COLOR_ROLES);
    const reachable = new Set(FLAT.map((entry) => entry.role));
    expect(COLOR_ROLES.filter((role) => !derived.has(role) && !reachable.has(role))).toEqual([]);
    expect(GROUPS.map((g) => g.id)).toEqual([
      "surface",
      "text",
      "accent",
      "status",
      "syntax",
      "diff",
    ]);
  });
});
