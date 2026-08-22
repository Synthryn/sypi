import type { StyleTheme, ThemeGlyph } from "@sytui/core";

/** Stable names used by UI libraries for non-colour visual state. */
export type UIThemeGlyphName = "border" | "selection";

/**
 * A component-level visual cue. Components carry this name through the
 * element tree; the active theme and host decide which terminal glyph it
 * represents.
 */
export interface UIThemeGlyphProps {
  readonly glyph?: UIThemeGlyphName;
}

/**
 * The UI library's semantic glyph additions.  The core renderer owns profile
 * resolution; this package only declares the visual roles and their fallbacks.
 */
export const UI_THEME_GLYPHS: Readonly<Record<UIThemeGlyphName, ThemeGlyph>> = Object.freeze({
  border: Object.freeze({ unicode: "─", ascii: "-" }),
  selection: Object.freeze({ unicode: "▸", ascii: ">" }),
});

/** Return a theme with the UI roles available to core's glyph resolver. */
export function withUIThemeGlyphs(theme: StyleTheme): StyleTheme {
  return Object.freeze({
    ...theme,
    glyphs: Object.freeze({ ...UI_THEME_GLYPHS, ...theme.glyphs }),
  });
}
