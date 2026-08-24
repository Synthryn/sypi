import type { StyleRecipe, StyleTheme, ThemeGlyph } from "@sytui/core";
import type { ComposedClassName } from "@sytui/jsx";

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
  | "ui-surface"
  | "ui-panel"
  | "ui-dialog"
  | "ui-menu"
  | "ui-table"
  | "ui-status"
  | "ui-error"
  | "ui-loading"
  | "ui-disabled"
  | "ui-button"
  | "ui-input"
  | "ui-radio"
  | "ui-checkbox"
  | "ui-switch"
  | "ui-status-empty"
  | "ui-status-loading"
  | "ui-status-failure";

/** Stable recipe names third-party component libraries can use directly. */
export const UI_THEME_RECIPE_NAMES: readonly UIThemeRecipeName[] = Object.freeze([
  "ui-surface",
  "ui-panel",
  "ui-dialog",
  "ui-menu",
  "ui-table",
  "ui-status",
  "ui-error",
  "ui-loading",
  "ui-disabled",
  "ui-button",
  "ui-input",
  "ui-radio",
  "ui-checkbox",
  "ui-switch",
  "ui-status-empty",
  "ui-status-loading",
  "ui-status-failure",
]);

/**
 * Stable utility compositions used by the catalogue's built-in surfaces.
 * They deliberately use semantic tokens and state variants, so a caller's
 * theme controls the colours while NO_COLOR still retains emphasis cues.
 */
export const UI_THEME_CLASS_NAMES: Readonly<Record<UIThemeRecipeName, string>> = Object.freeze({
  "ui-surface": "col p-1 bg-surface fg-text",
  "ui-panel": "col gap-1 p-1 bg-surface fg-text border-border",
  "ui-dialog":
    "col gap-1 p-1 bg-raised fg-text border-accent focus:border-focus focus:inverse disabled:dim disabled:fg-muted",
  "ui-menu":
    "col p-1 bg-surface fg-text border-border focus:border-focus focus:inverse hover:border-focus hover:inverse disabled:dim disabled:fg-muted",
  "ui-table": "col bg-surface fg-text border-border selected:bg-selection",
  "ui-status": "row gap-1 p-1 bg-surface fg-text border-border",
  "ui-error": "col gap-1 p-1 bg-surface fg-danger border-danger bold",
  "ui-loading": "col gap-1 p-1 bg-surface fg-accent border-accent dim",
  "ui-disabled": "dim fg-muted",
  "ui-button":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse focus:fg-text hover:border-focus hover:inverse disabled:dim disabled:fg-muted",
  "ui-input":
    "p-1 fg-text bg-surface border-border focus:border-focus focus:inverse hover:border-focus hover:inverse disabled:dim disabled:fg-muted",
  "ui-radio":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse hover:border-focus hover:inverse disabled:dim disabled:fg-muted",
  "ui-checkbox":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse hover:border-focus hover:inverse disabled:dim disabled:fg-muted",
  "ui-switch":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse hover:border-focus hover:inverse disabled:dim disabled:fg-muted",
  "ui-status-empty": "col gap-1 p-1 border-border",
  "ui-status-loading": "col gap-1 p-1 border-accent",
  "ui-status-failure": "col gap-1 p-1 border-danger",
});

/**
 * Theme recipes expose the same visual contract to third-party components
 * that use `style.recipe` instead of the catalogue primitives.
 */
export const UI_THEME_RECIPES: Readonly<Record<UIThemeRecipeName, StyleRecipe>> = Object.freeze({
  "ui-surface": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface" },
    },
    variants: [
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-panel": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-dialog": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "raised", border: "accent" },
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
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-menu": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-table": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-status": {
    base: {
      layout: { direction: "row", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
  },
  "ui-error": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "danger", background: "surface", border: "danger", emphasis: ["bold"] },
    },
    variants: [
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-loading": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "accent", background: "surface", border: "accent", emphasis: ["dim"] },
    },
    variants: [
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-disabled": {
    base: { paint: { foreground: "muted", emphasis: ["dim"] } },
  },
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
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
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
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { emphasis: ["dim"], foreground: "muted" } },
      },
    ],
  },
  "ui-radio": {
    base: {
      layout: { direction: "row", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-checkbox": {
    base: {
      layout: { direction: "row", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-switch": {
    base: {
      layout: { direction: "row", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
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
): ComposedClassName | undefined;
export function mergeUIClassName(
  defaults: string | undefined,
  source: string | undefined,
): unknown {
  const defaultValue = defaults?.trim() ?? "";
  const sourceValue = source?.trim() ?? "";
  if (defaultValue.length === 0) {
    if (sourceValue.length === 0) return undefined;
    return sourceValue;
  }
  if (sourceValue.length === 0) return defaultValue;
  return [defaultValue, sourceValue].join(" ");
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
