import type { StyleRecipe, StyleTheme, ThemeGlyph } from "@sytui/core";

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

/** Names of the bounded recipes supplied by the UI component catalogue. */
export type UIThemeRecipeName =
  | "ui-button"
  | "ui-input"
  | "ui-status-empty"
  | "ui-status-loading"
  | "ui-status-failure";

/**
 * Stable utility compositions used by the catalogue's built-in surfaces.
 * They deliberately use semantic tokens and state variants, so a caller's
 * theme controls the colours while NO_COLOR still retains emphasis cues.
 */
export const UI_THEME_CLASS_NAMES: Readonly<Record<UIThemeRecipeName, string>> = Object.freeze({
  "ui-button":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse focus:fg-text disabled:dim disabled:fg-muted",
  "ui-input":
    "p-1 fg-text bg-surface border-border focus:border-focus focus:inverse disabled:dim disabled:fg-muted",
  "ui-status-empty": "col gap-1 p-1 border-border",
  "ui-status-loading": "col gap-1 p-1 border-accent",
  "ui-status-failure": "col gap-1 p-1 border-danger",
});

/**
 * Theme recipes expose the same visual contract to third-party components
 * that use `style.recipe` instead of the catalogue primitives.
 */
export const UI_THEME_RECIPES: Readonly<Record<UIThemeRecipeName, StyleRecipe>> = Object.freeze({
  "ui-button": {
    base: {
      layout: { direction: "row", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "focus", emphasis: ["inverse"], foreground: "text" } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { emphasis: ["dim"], foreground: "muted" } },
      },
    ],
  },
  "ui-input": {
    base: {
      layout: { padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { emphasis: ["dim"], foreground: "muted" } },
      },
    ],
  },
  "ui-status-empty": {
    base: { layout: { direction: "column", gap: 1, padding: 1 }, paint: { border: "border" } },
  },
  "ui-status-loading": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { border: "accent" },
    },
  },
  "ui-status-failure": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { border: "danger" },
    },
  },
});

/** Compose a catalogue default with caller-owned Tailwind-like utilities. */
export function mergeUIClassName(
  defaults: string | undefined,
  source: string | undefined,
): string | undefined {
  const defaultValue = defaults?.trim() ?? "";
  const sourceValue = source?.trim() ?? "";
  if (defaultValue.length === 0) return sourceValue.length === 0 ? undefined : sourceValue;
  if (sourceValue.length === 0) return defaultValue;
  return `${defaultValue} ${sourceValue}`;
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
    recipes: Object.freeze({ ...UI_THEME_RECIPES, ...theme.recipes }),
  });
}
