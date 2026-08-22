import { describe, expect, it } from "vitest";
import { DEFAULT_THEME } from "@sytui/core";

import { createThemeProvider, defineTheme, glyph, Text, token, jsx } from "../src/index.ts";

const theme = defineTheme({
  ...DEFAULT_THEME,
  id: "jsx-dx-test-theme",
});

describe("JSX theme authoring exports", () => {
  it("re-exports the core helpers without a second compiler", () => {
    const provider = createThemeProvider(theme);
    const compiled = provider.compile({ utilities: `fg-${provider.token("accent")}` });

    expect(compiled).toMatchObject({ ok: true });
    expect(token("accent")).toBe("accent");
    expect(glyph("selection")).toBe("selection");
  });

  it("accepts typed provider references in semantic JSX props", () => {
    const provider = createThemeProvider(theme);
    const element = jsx(Text, {
      glyph: provider.glyph("selection"),
      style: { paint: { foreground: provider.token("accent") } },
      text: provider.glyph("selection"),
    });

    expect(element.props).toMatchObject({ glyph: "selection", text: "selection" });
  });
});
