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

  it("adds UI recipes without replacing application recipes", () => {
    const applicationRecipe = {
      base: { paint: { foreground: "success" } },
    };
    const theme = withUIThemeGlyphs({
      ...DEFAULT_THEME,
      id: "ui-recipe-theme",
      recipes: { "ui-button": applicationRecipe },
    });

    expect(theme.recipes?.["ui-input"]).toBeDefined();
    expect(theme.recipes?.["ui-status-failure"]).toBeDefined();
    expect(theme.recipes?.["ui-button"]).toBe(applicationRecipe);

    const compilation = requireCompilation(
      compileStyle({ theme, recipe: "ui-button", state: { focus: true } }),
    );
    expect(compilation.ir.paint.foreground).toBe("success");
    expect(compilation.ir.paint.background).toBe("default");
  });

  it("keeps recipe emphasis as a no-color focus and disabled fallback", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const focused = requireCompilation(
      compileStyle({
        theme,
        recipe: "ui-button",
        state: { focus: true },
        environment: { ascii: true, noColor: true },
      }),
    );
    const disabled = requireCompilation(
      compileStyle({
        theme,
        recipe: "ui-button",
        state: { disabled: true },
        environment: { ascii: true, noColor: true },
      }),
    );

    expect(focused.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      border: "default",
      emphasis: ["inverse"],
    });
    expect(disabled.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      border: "default",
      emphasis: ["dim"],
    });
    expect(focused.ir.glyphProfile).toBe("ascii");
  });
});
