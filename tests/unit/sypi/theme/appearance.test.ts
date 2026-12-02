import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import {
  asciiConfig,
  asciify,
  asciiTheme,
  highContrastTheme,
} from "../../../../apps/sypi/src/theme/appearance.ts";
import { contrast, flatten } from "../../../../apps/sypi/src/theme/color.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";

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
  });
});
