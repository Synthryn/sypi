import { compileStyle, DEFAULT_THEME } from "@sytui/core";
import { cx, type ComposedClassName } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  UI_THEME_CLASS_NAMES,
  UI_THEME_GLYPHS,
  UI_THEME_RECIPE_NAMES,
  UI_THEME_RECIPES,
  withUIThemeGlyphs,
} from "../src/index.ts";
import { mergeUIClassName } from "../src/theme.ts";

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

  it("ships a complete surface and control recipe catalogue", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);

    expect(UI_THEME_RECIPE_NAMES).toHaveLength(17);
    expect(Object.keys(UI_THEME_RECIPES)).toEqual([...UI_THEME_RECIPE_NAMES]);
    for (const recipe of UI_THEME_RECIPE_NAMES) {
      expect(UI_THEME_CLASS_NAMES[recipe]).toBeTruthy();
      expect(requireCompilation(compileStyle({ theme, recipe })).ir).toBeDefined();
    }
  });

  it("preserves state cues for selected, disabled, and monochrome surfaces", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const selected = requireCompilation(
      compileStyle({ theme, recipe: "ui-menu", state: { selected: true } }),
    );
    expect(selected.ir.paint).toMatchObject({ background: "selection", emphasis: ["inverse"] });

    const disabled = requireCompilation(
      compileStyle({
        theme,
        recipe: "ui-dialog",
        state: { disabled: true },
        environment: { ascii: true, noColor: true },
      }),
    );
    expect(disabled.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      border: "default",
      emphasis: ["dim"],
    });
    expect(disabled.ir.glyphProfile).toBe("ascii");
  });

  it("keeps hover state perceivable without colour", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const hovered = requireCompilation(
      compileStyle({
        theme,
        recipe: "ui-checkbox",
        state: { hover: true },
        environment: { ascii: true, noColor: true },
      }),
    );

    expect(hovered.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      border: "default",
      emphasis: ["inverse"],
    });
    expect(UI_THEME_CLASS_NAMES["ui-checkbox"]).toContain("hover:inverse");
  });

  it("keeps caller aliases when composing catalogue utilities", () => {
    const theme = {
      ...DEFAULT_THEME,
      id: "ui-alias-theme",
      utilityAliases: { card: "bg-danger p-1" },
    };
    const merged = mergeUIClassName(UI_THEME_CLASS_NAMES["ui-button"], "card");
    const compilation = requireCompilation(compileStyle({ theme, utilities: merged }));

    expect(merged).toContain("card");
    expect(compilation.style.paint.background).toBe("danger");
    expect(compilation.ir.layout.padding).toBe(1);
  });

  it("keeps composed aliases branded through recipe compilation", () => {
    const theme = withUIThemeGlyphs({
      ...DEFAULT_THEME,
      id: "ui-composed-alias-theme",
      utilityAliases: { card: "bg-danger p-1" },
    });
    const composed = cx("card", "bold");
    const merged = mergeUIClassName("row", composed);
    const branded: ComposedClassName | undefined = merged;
    const compilation = requireCompilation(
      compileStyle({ theme, recipe: "ui-button", utilities: merged }),
    );

    expect(branded).toBe("row card bold");
    expect(compilation.style.paint.background).toBe("danger");
    expect(compilation.style.paint.emphasis).toContain("bold");
  });
});
