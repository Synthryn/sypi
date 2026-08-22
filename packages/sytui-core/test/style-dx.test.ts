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
    brand: token("accent"),
  },
  glyphs: {
    ...DEFAULT_THEME.glyphs,
    marker: glyph("◆", "+"),
  },
} satisfies StyleTheme);

function requireCompilation(
  result: ReturnType<ReturnType<typeof createThemeProvider>["compile"]>,
): StyleCompilation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("typed theme authoring helpers", () => {
  it("preserves immutable theme data and semantic references", () => {
    expect(Object.isFrozen(theme)).toBe(true);
    expect(Object.isFrozen(theme.tokens)).toBe(true);
    expect(Object.isFrozen(theme.glyphs.marker)).toBe(true);
    expect(token("brand")).toBe("brand");
    expect(glyph("marker")).toBe("marker");
  });

  it("binds token and glyph names to the canonical compiler", () => {
    const provider = createThemeProvider(theme);
    const compilation = requireCompilation(
      provider.compile({
        utilities: `fg-${provider.token("accent")} bg-surface`,
      }),
    );

    expect(provider.theme).toBe(theme);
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
