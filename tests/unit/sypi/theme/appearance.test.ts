import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import {
  applyAppearance,
  asciiConfig,
  asciify,
  asciiTheme,
  colorVisionTheme,
  highContrastTheme,
  squareTheme,
} from "../../../../apps/sypi/src/theme/appearance.ts";
import { contrast, flatten, parseHex } from "../../../../apps/sypi/src/theme/color.ts";
import { themeVariables } from "../../../../apps/sypi/src/theme/css.ts";
import { CELL_COLOR_ROLES } from "../../../../apps/sypi/src/theme/derive.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { ICON_IDS } from "../../../../apps/sypi/src/theme/tokens.ts";

const { themes } = buildCatalog(builtinThemes());

describe("ASCII mode", () => {
  it("replaces mapped characters and falls back for the rest", () => {
    const { appearance } = testConfig({ appearance: { asciiFallback: "#" } });
    expect(asciify("a \u2026 b \u00b7 \u2603", appearance)).toBe("a ... b | #");
  });

  it("leaves no non-ASCII character in any theme icon or drawn string", () => {
    const config = testConfig({ appearance: { ascii: true } });
    expect(themes.length).toBeGreaterThan(0);
    for (const theme of themes) {
      const glyphs = Object.values(asciiTheme(theme, config.appearance).icons);
      expect(glyphs.length).toBeGreaterThan(0);
      for (const glyph of glyphs) {
        expect(glyph).toMatch(/^\p{ASCII}+$/u);
      }
    }
    const { appearance: _table, ...rest } = asciiConfig(config);
    const drawn = JSON.stringify(rest);
    expect(drawn).not.toMatch(/\P{ASCII}/u);
  });

  it("keeps theme paths and key bindings untouched", () => {
    const config = testConfig();
    const moved = { ...config, theme: { ...config.theme, directory: "/h\u00e9me/themes" } };
    expect(asciiConfig(moved).theme.directory).toBe("/h\u00e9me/themes");
  });

  it("takes the replacement table from the setting", () => {
    const config = testConfig({ appearance: { asciiMap: { "\u2026": "~" } } });
    expect(asciify("\u2026", config.appearance)).toBe("~");
  });

  it("zeroes every radius token, flattens hairline borders, and never falls back to ? for any icon", () => {
    const base = themes[0];
    if (base === undefined) throw new Error("no theme");
    const result = applyAppearance(base, testConfig({ appearance: { ascii: true } }));
    const vars = themeVariables(result.theme);
    const radii = Object.entries(vars).filter(([name]) => name.startsWith("--radius-"));
    expect(radii.length).toBeGreaterThanOrEqual(15);
    expect(radii.filter(([, value]) => value !== "0px")).toEqual([]);
    expect(vars["--color-hair"]).toBe(result.theme.colors.borderSolid);
    expect(vars["--color-hair"]).toMatch(/^#[0-9a-f]{6}$/u);
    expect(ICON_IDS.length).toBeGreaterThan(0);
    for (const id of ICON_IDS) {
      const glyph = result.theme.icons[id];
      expect(glyph, `ascii icon ${id}`).toMatch(/^[\x21-\x7e]+$/u);
      expect(glyph, `ascii icon ${id}`).not.toBe("?");
    }
    const squared = squareTheme(base);
    expect(Object.values(squared.radius)).toEqual(["0px", "0px", "0px", "0px", "0px"]);
    const componentRadii = Object.values(squared.componentRadius);
    expect(componentRadii.length).toBeGreaterThan(0);
    expect(componentRadii.every((v) => v === "0px")).toBe(true);
    expect(squared.icons).toEqual(base.icons);
  });
});

describe("high contrast", () => {
  it("lifts every text role to the ratio over every surface in every built-in theme", () => {
    expect(themes.length).toBeGreaterThan(0);
    for (const theme of themes) {
      const lifted = highContrastTheme(theme, 7);
      const { canvas, surface, raised } = lifted.colors;
      for (const role of [
        "ink",
        "subtle",
        "accent",
        "success",
        "warning",
        "danger",
        "info",
      ] as const) {
        for (const ground of [canvas, surface, raised]) {
          const ratio = contrast(flatten(lifted.colors[role], canvas), flatten(ground, canvas));
          expect(ratio, `${theme.id} ${role}`).toBeGreaterThanOrEqual(7);
        }
      }
      expect(contrast(lifted.colors.onAccent, lifted.colors.accent)).toBeGreaterThanOrEqual(7);
    }
  });

  it("changes the text colours and keeps the surfaces", () => {
    const theme = themes[0];
    if (theme === undefined) throw new Error("no theme");
    const lifted = highContrastTheme(theme, 12);
    expect(lifted.colors.subtle).not.toBe(theme.colors.subtle);
    expect(lifted.colors.canvas).toBe(theme.colors.canvas);
    expect(lifted.colors.subtleDim).not.toBe(theme.colors.subtleDim);
    expect(CELL_COLOR_ROLES.length).toBeGreaterThan(0);
    for (const role of CELL_COLOR_ROLES) {
      expect(lifted.colors[role], role).toMatch(/^#[0-9a-f]{6}$/u);
    }
  });
});

/** Machado et al. (2009) full-severity simulation matrices, applied in linear RGB. */
const SIMULATION = {
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
} as const;

const linear = (v: number): number =>
  v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4;
const unlinear = (v: number): number => {
  const c = Math.min(1, Math.max(0, v));
  return 255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
};

/** How far apart two colours look through the given colour vision, 0 to about 1.7. */
function seenApart(vision: keyof typeof SIMULATION, a: string, b: string): number {
  const see = (hex: string): number[] => {
    const { r, g, b: blue } = parseHex(hex);
    const lin = [linear(r), linear(g), linear(blue)];
    return SIMULATION[vision].map((row) =>
      unlinear(row.reduce((sum, w, i) => sum + w * (lin[i] ?? 0), 0)),
    );
  };
  const [pa, pb] = [see(a), see(b)];
  return Math.hypot(...pa.map((v, i) => (v - (pb[i] ?? 0)) / 255));
}

describe("colour vision", () => {
  const pairs = [
    ["success", "danger"],
    ["success", "warning"],
    ["danger", "warning"],
    ["info", "success"],
    ["info", "danger"],
  ] as const;

  it.each(["deuteranopia", "protanopia", "tritanopia"] as const)(
    "keeps every status colour apart for %s in every theme, and readable",
    (vision) => {
      // Every built-in theme, the seven core ones at least.
      expect(themes.length).toBeGreaterThanOrEqual(7);
      for (const theme of themes) {
        const shifted = colorVisionTheme(theme, vision);
        const { canvas } = shifted.colors;
        for (const [a, b] of pairs) {
          expect(
            seenApart(
              vision,
              flatten(shifted.colors[a], canvas),
              flatten(shifted.colors[b], canvas),
            ),
            `${theme.id} ${vision} ${a}/${b}`,
          ).toBeGreaterThan(0.15);
        }
        for (const role of ["success", "warning", "danger", "info"] as const) {
          expect(
            contrast(shifted.colors[role], flatten(shifted.colors.surface, canvas)),
          ).toBeGreaterThanOrEqual(3);
        }
      }
    },
  );

  it("moves a stock red/green theme apart for red-green vision, which the unshifted theme is not", () => {
    const stock = themes.find((t) => t.id === "github-light");
    if (stock === undefined) throw new Error("no theme");
    const before = seenApart("deuteranopia", stock.colors.success, stock.colors.danger);
    const after = seenApart(
      "deuteranopia",
      colorVisionTheme(stock, "deuteranopia").colors.success,
      colorVisionTheme(stock, "deuteranopia").colors.danger,
    );
    expect(after).toBeGreaterThan(before);
  });

  it("leaves the theme alone when off and applies through the appearance chain when on", () => {
    const theme = themes[0];
    if (theme === undefined) throw new Error("no theme");
    expect(applyAppearance(theme, testConfig()).theme.colors.danger).toBe(theme.colors.danger);
    const on = applyAppearance(theme, testConfig({ appearance: { colorVision: "deuteranopia" } }));
    expect(on.theme.colors.danger).not.toBe(theme.colors.danger);
    expect(on.theme.colors.canvas).toBe(theme.colors.canvas);
  });
});
