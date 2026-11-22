import { describe, expect, it } from "vitest";
import { contrast, flatten } from "./color.ts";
import { auditContrast, resolveTheme } from "./derive.ts";
import { buildCatalog } from "./registry.ts";
import { BUILTIN_THEMES } from "./themes/builtin.ts";
import type { ThemeSpec } from "./tokens.ts";

const AA = 4.5;
const catalog = buildCatalog(BUILTIN_THEMES);

describe("theme token derivation", () => {
  it("resolves all seven shipped themes without problems", () => {
    expect(catalog.problems).toEqual([]);
    expect(catalog.themes.map((theme) => theme.id)).toEqual([
      "synthryn",
      "paper",
      "midnight",
      "mono",
      "forest",
      "ember",
      "slate",
    ]);
  });

  it.each(catalog.themes.map((theme) => [theme.id, theme] as const))(
    "%s: body, secondary and semantic text reach WCAG AA on every surface",
    (_id, theme) => {
      const c = theme.colors;
      for (const ground of [c.canvas, c.surface, c.raised]) {
        for (const text of [c.ink, c.subtle, c.success, c.warning, c.danger, c.info]) {
          expect(contrast(flatten(text, ground), ground)).toBeGreaterThanOrEqual(AA);
        }
      }
      expect(contrast(c.onAccent, c.accent)).toBeGreaterThanOrEqual(AA);
    },
  );

  it("derives the colour scheme from the canvas when no theme states one", () => {
    expect(catalog.get("midnight")?.scheme).toBe("dark");
    expect(catalog.get("paper")?.scheme).toBe("light");
  });

  it("lifts a derived semantic colour on a light canvas until it is readable", () => {
    const light: ThemeSpec = {
      id: "daylight",
      name: "Daylight",
      colors: { canvas: "#ffffff", surface: "#f4f4f4", accent: "#0b57d0" },
    };
    const theme = resolveTheme("daylight", new Map([[light.id, light]]));
    expect(theme.scheme).toBe("light");
    expect(contrast(theme.colors.warning, theme.colors.surface)).toBeGreaterThanOrEqual(AA);
  });

  it("reports an authored pair below AA and accepts a sound one", () => {
    const base = {
      id: "t",
      name: "T",
      colors: { canvas: "#101010", surface: "#181818", accent: "#f16a46" },
    };
    const weak = resolveTheme(
      "t",
      new Map([["t", { ...base, colors: { ...base.colors, ink: "#202020" } }]]),
    );
    const sound = resolveTheme("t", new Map([["t", base]]));
    expect(auditContrast(weak).some((line) => line.startsWith("ink on surface"))).toBe(true);
    expect(auditContrast(sound)).toEqual([]);
  });
});
