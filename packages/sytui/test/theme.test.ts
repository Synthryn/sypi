import { describe, expect, it } from "vitest";

import {
  createThemeProvider,
  cx,
  defineTheme,
  glyph,
  token,
  type ThemeRecipeName,
  type ThemeResult,
  type ThemeProvider,
  type ThemeProviderCompileInput,
  type SytuiStyleClassName,
  type ThemeTokenName,
  type ThemeUtilityAliasName,
} from "../src/index.ts";

const theme = defineTheme({
  id: "facade-theme-test",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: {
    accent: "cyan",
    canvas: "black",
  },
  tokenAliases: { brand: "accent" },
  utilityAliases: { card: "col gap-1 p-1 bg-canvas border-brand" },
  glyphs: {
    marker: glyph("◆", "+"),
  },
  recipes: {
    card: {
      base: { layout: { direction: "column", padding: 1 }, paint: { foreground: "brand" } },
      variants: [
        {
          name: "focus",
          when: { state: { focus: true } },
          style: { paint: { emphasis: ["bold"] } },
        },
        {
          name: "hover",
          when: { state: { hover: true } },
          style: { paint: { background: "canvas" } },
        },
      ],
    },
  },
});

function resultValue<Value>(result: ThemeResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("public theme authoring", () => {
  it("composes Tailwind-like class values through the facade", () => {
    const hoverClassName: SytuiStyleClassName = "hover:bg-accent";
    expect(cx("col", false, ["gap-1", null, "bg-surface", hoverClassName])).toBe(
      "col gap-1 bg-surface hover:bg-accent",
    );
  });

  it("freezes a literal theme and preserves typed references", () => {
    const provider = createThemeProvider(theme);

    expect(Object.isFrozen(theme)).toBe(true);
    expect(Object.isFrozen(theme.tokens)).toBe(true);
    expect(provider.theme).toStrictEqual(theme);
    expect(Object.isFrozen(provider.theme)).toBe(true);
    expect(provider.token("accent")).toBe("accent");
    expect(provider.glyph("marker")).toBe("marker");
    expect(token("accent")).toBe("accent");
  });

  it("preserves typed aliases, utility aliases, and recipes at the public boundary", () => {
    const provider: ThemeProvider<typeof theme> = createThemeProvider(theme);
    const tokenName: ThemeTokenName<typeof theme> = "brand";
    const utilityAlias: ThemeUtilityAliasName<typeof theme> = "card";
    const recipeName: ThemeRecipeName<typeof theme> = "card";
    const compileInput: ThemeProviderCompileInput<typeof theme> = { recipe: recipeName };
    expect(provider.token(tokenName)).toBe("brand");
    expect(utilityAlias).toBe("card");
    const compiled = provider.compile({
      ...compileInput,
      utilities: utilityAlias,
      state: { focus: true, hover: true },
    });

    expect(compiled).toMatchObject({ ok: true });
    expect(resultValue(compiled).style.paint.foreground).toBe("cyan");
    expect(resultValue(compiled).style.paint.emphasis).toEqual(["bold"]);
    expect(resultValue(compiled).style.paint.background).toBe("black");
  });

  it("delegates compilation and resolution to the canonical compiler", () => {
    const provider: ThemeProvider<typeof theme> = createThemeProvider(theme);
    const compiled = provider.compile({
      style: { paint: { foreground: provider.token("accent") } },
    });
    const resolved = provider.resolve({ ascii: true });

    expect(compiled).toMatchObject({ ok: true });
    expect(resultValue(compiled).style.paint.foreground).toBe("cyan");
    expect(resolved).toMatchObject({ ok: true });
    const resolvedTheme = resultValue(resolved);
    expect(resolvedTheme.id).toBe("facade-theme-test");
    expect(resolvedTheme.ascii).toBe(true);
    expect(resolvedTheme.tokens.accent).toBe("cyan");
    expect(resolvedTheme.tokenAliases.brand).toBe("accent");
    expect(resolvedTheme.recipes.card).toBeDefined();
    expect(resolvedTheme.glyphs.marker).toEqual({ unicode: "◆", ascii: "+" });
  });
});
