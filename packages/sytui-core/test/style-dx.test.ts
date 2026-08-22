import { describe, expect, it } from "vitest";

import {
  DEFAULT_THEME,
  createThemeProvider,
  defineTheme,
  glyph,
  token,
  type StyleCompilation,
  type StyleTheme,
} from "../src/index.ts";

const theme = defineTheme({
  ...DEFAULT_THEME,
  id: "dx-test-theme",
  tokens: {
    ...DEFAULT_THEME.tokens,
    accent: "accent",
    brand: token("accent"),
  },
  glyphs: {
    ...DEFAULT_THEME.glyphs,
    marker: glyph("◆", "+"),
  },
} satisfies StyleTheme);

const recipeTheme = {
  ...DEFAULT_THEME,
  id: "dx-recipe-theme",
  recipes: {
    card: {
      base: {
        layout: { width: { kind: "cells", value: 12 } },
        paint: { emphasis: ["bold"] },
      },
      variants: [
        {
          name: "selected",
          when: { state: { selected: true }, conditions: ["compact"] },
          style: { paint: { foreground: "accent" } },
        },
      ],
    },
  },
} satisfies StyleTheme;

function requireCompilation(
  result: ReturnType<ReturnType<typeof createThemeProvider>["compile"]>,
): StyleCompilation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function changeCardBase(mutableTheme: typeof recipeTheme): void {
  const base = mutableTheme.recipes?.card?.base;
  if (base === undefined) throw new Error("recipe fixture is missing");
  if (base.paint === undefined) throw new Error("recipe paint fixture is missing");
  base.paint.emphasis = [];
}

describe("typed theme authoring helpers", () => {
  it("preserves immutable theme data and semantic references", () => {
    expect(Object.isFrozen(theme)).toBe(true);
    expect(Object.isFrozen(theme.tokens)).toBe(true);
    expect(Object.isFrozen(theme.glyphs.marker)).toBe(true);
    expect(token("brand")).toBe("brand");
    expect(glyph("marker")).toBe("marker");
  });

  it("deep-clones recipes and nested theme values", () => {
    const provider = createThemeProvider(recipeTheme);
    const recipe = provider.theme.recipes?.card;
    expect(recipe?.base?.layout?.width?.kind).toBe("cells");

    expect(provider.theme).not.toBe(recipeTheme);
    expect(Object.isFrozen(provider.theme)).toBe(true);
    expect(Object.isFrozen(provider.theme.branches?.dark)).toBe(true);
    expect(Object.isFrozen(provider.theme.recipes)).toBe(true);
    expect(Object.isFrozen(recipe)).toBe(true);
    expect(Object.isFrozen(recipe?.base)).toBe(true);
    expect(Object.isFrozen(recipe?.base?.layout)).toBe(true);
    expect(Object.isFrozen(recipe?.base?.layout?.width)).toBe(true);
    expect(Object.isFrozen(recipe?.variants)).toBe(true);
    expect(Object.isFrozen(recipe?.variants?.[0])).toBe(true);
    expect(Object.isFrozen(recipe?.variants?.[0]?.when)).toBe(true);
    expect(Object.isFrozen(recipe?.variants?.[0]?.when.conditions)).toBe(true);
    expect(Object.isFrozen(recipe?.variants?.[0]?.style)).toBe(true);

    const mutableTheme = structuredClone(recipeTheme);
    const mutableProvider = createThemeProvider(mutableTheme);
    changeCardBase(mutableTheme);
    expect(mutableProvider.theme.recipes?.card?.base?.paint?.emphasis).toEqual(["bold"]);
  });

  it("binds token and glyph names to the canonical compiler", () => {
    const provider = createThemeProvider(theme);
    const compilation = requireCompilation(
      provider.compile({
        utilities: `fg-${provider.token("accent")} bg-surface`,
      }),
    );

    expect(provider.theme).toEqual(theme);
    expect(compilation.ir.paint.foreground).toBe("dark-accent");
    expect(provider.glyph("marker")).toBe("marker");
    expect(provider.resolve({ colorScheme: "light" })).toMatchObject({ ok: true });
  });

  it("rejects unknown provider names at the runtime boundary", () => {
    const provider = createThemeProvider<StyleTheme>(theme);
    expect(() => provider.token("missing")).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(() => provider.glyph("missing")).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
  });
});
