import { defineTheme } from "sytui";
import { withUIThemeGlyphs } from "sytui/ui";

/** A dark semantic theme demonstrates tokens and named utility aliases. */
export const SHOWCASE_THEME = withUIThemeGlyphs(
  defineTheme({
    id: "sytui-showcase",
    mode: "dark",
    colorDepth: "ansi256",
    tokens: {
      canvas: "black",
      surface: "black",
      raised: "bright-black",
      text: "white",
      muted: "bright-black",
      heading: "bright-white",
      brand: "cyan",
      focus: "bright-cyan",
      selection: "blue",
      border: "bright-black",
      success: "green",
      warning: "yellow",
      danger: "red",
    },
    tokenAliases: { accent: "brand" },
    utilityAliases: { card: "col gap-1 p-1 bg-surface border-border" },
    glyphs: {},
  }),
);

/** A light companion theme keeps the catalogue readable on bright terminals. */
export const SHOWCASE_LIGHT_THEME = withUIThemeGlyphs(
  defineTheme({
    ...SHOWCASE_THEME,
    id: "sytui-showcase-light",
    mode: "light",
    tokens: {
      canvas: "white",
      surface: "bright-white",
      raised: "cyan",
      text: "black",
      muted: "blue",
      heading: "black",
      brand: "blue",
      focus: "bright-blue",
      selection: "cyan",
      border: "blue",
      success: "green",
      warning: "yellow",
      danger: "red",
    },
  }),
);

/** Monochrome mode is a first-class theme, not a colour-stripped snapshot. */
export const SHOWCASE_NO_COLOR_THEME = withUIThemeGlyphs(
  defineTheme({
    ...SHOWCASE_THEME,
    id: "sytui-showcase-no-color",
    colorDepth: "monochrome",
  }),
);

export const SHOWCASE_THEMES = Object.freeze({
  dark: SHOWCASE_THEME,
  light: SHOWCASE_LIGHT_THEME,
  "no-color": SHOWCASE_NO_COLOR_THEME,
});
