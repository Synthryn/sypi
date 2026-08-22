import { describe, expect, it } from "vitest";

import {
  createThemeProvider,
  defineTheme,
  glyph,
  token,
  type ThemeResult,
  type ThemeProvider,
} from "../src/index.ts";

const theme = defineTheme({
  id: "facade-theme-test",
  mode: "dark",
  colorDepth: "ansi16",
  tokens: {
    accent: "cyan",
    canvas: "black",
  },
  glyphs: {
    marker: glyph("◆", "+"),
  },
});

function resultValue<Value>(result: ThemeResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("public theme authoring", () => {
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
    expect(resolvedTheme.glyphs.marker).toEqual({ unicode: "◆", ascii: "+" });
  });
});
