import { compileStyle, DEFAULT_THEME } from "@sytui/core";
import { describe, expect, it } from "vitest";

import { UI_THEME_GLYPHS, withUIThemeGlyphs } from "../src/index.ts";

function requireCompilation(result: ReturnType<typeof compileStyle>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("@sytui/ui semantic theme glyphs", () => {
  it("declares border and selection roles with core ASCII fallbacks", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const unicode = requireCompilation(compileStyle({ theme }));
    const ascii = requireCompilation(compileStyle({ theme, environment: { ascii: true } }));

    expect(UI_THEME_GLYPHS).toEqual({
      border: { unicode: "─", ascii: "-" },
      selection: { unicode: "▸", ascii: ">" },
    });
    expect(unicode.glyphs).toMatchObject({ border: "─", selection: "▸" });
    expect(ascii.glyphs).toMatchObject({ border: "-", selection: ">" });
  });
});
