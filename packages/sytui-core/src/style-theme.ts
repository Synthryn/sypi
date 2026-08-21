import { contractSuccess, sha256Text, type ContractResult, type PaintStyle } from "@sytui/spec";

import type {
  ColorDepth,
  ResolvedTheme,
  StyleEnvironment,
  StyleTheme,
  ThemeGlyph,
} from "./style.ts";
import {
  invalid,
  styleFailure,
  validateEnvironment,
  validateGlyph,
  validateTheme,
} from "./style-validation.ts";

export const DEFAULT_THEME: StyleTheme = Object.freeze({
  id: "adaptive-terminal-default",
  mode: "adaptive",
  colorDepth: "truecolor",
  tokens: Object.freeze({
    default: "default",
    canvas: "canvas",
    surface: "surface",
    raised: "raised",
    text: "text",
    muted: "muted",
    heading: "heading",
    accent: "accent",
    focus: "focus",
    selection: "selection",
    border: "border",
    success: "success",
    warning: "warning",
    danger: "danger",
  }),
  glyphs: Object.freeze({
    horizontal: Object.freeze({ unicode: "─", ascii: "-" }),
    vertical: Object.freeze({ unicode: "│", ascii: "|" }),
    corner: Object.freeze({ unicode: "└", ascii: "+" }),
    bullet: Object.freeze({ unicode: "•", ascii: "*" }),
  }),
  branches: Object.freeze({
    dark: Object.freeze({
      tokens: Object.freeze({ text: "dark-text", muted: "dark-muted", accent: "dark-accent" }),
    }),
    light: Object.freeze({
      tokens: Object.freeze({ text: "light-text", muted: "light-muted", accent: "light-accent" }),
    }),
  }),
});

export const DARK_THEME: StyleTheme = Object.freeze({
  ...DEFAULT_THEME,
  id: "dark-terminal",
  mode: "dark",
});

export const LIGHT_THEME: StyleTheme = Object.freeze({
  ...DEFAULT_THEME,
  id: "light-terminal",
  mode: "light",
});

const DEFAULT_THEME_PROFILE_ID = "sytui.theme.adaptive-terminal-default";
export const DEFAULT_THEME_PROFILE_HASH = sha256Text(DEFAULT_THEME_PROFILE_ID);

/** The immutable environment used by the renderer after boundary validation. */
export interface ResolvedStyleEnvironment {
  readonly colorScheme: "dark" | "light";
  readonly colorDepth: ColorDepth;
  readonly mouse: boolean;
  readonly reducedMotion: boolean;
  readonly noColor: boolean;
  readonly ascii: boolean;
}

export function resolveStyleEnvironment(
  environment: StyleEnvironment = {},
): ContractResult<ResolvedStyleEnvironment> {
  try {
    validateEnvironment(environment);
    const colorDepth =
      environment.noColor === true
        ? "monochrome"
        : (environment.colorDepth ?? DEFAULT_THEME.colorDepth);
    return contractSuccess(
      Object.freeze({
        colorScheme: environment.colorScheme ?? "dark",
        colorDepth,
        mouse: environment.mouse ?? false,
        reducedMotion: environment.reducedMotion ?? false,
        noColor: environment.noColor === true || colorDepth === "monochrome",
        ascii: environment.ascii === true,
      }),
    );
  } catch (cause: unknown) {
    return styleFailure(cause);
  }
}

/** Applies the renderer's colour capability without changing authored emphasis. */
export function resolveStylePaint(
  paint: PaintStyle,
  environment: ResolvedStyleEnvironment,
): PaintStyle {
  if (!environment.noColor) return paint;
  return Object.freeze({ ...paint, foreground: "default", background: "default" });
}

export function styleEnvironmentProfileHash(environment: ResolvedStyleEnvironment): string {
  if (
    environment.colorScheme === "dark" &&
    environment.colorDepth === "truecolor" &&
    !environment.mouse &&
    !environment.reducedMotion &&
    !environment.noColor &&
    !environment.ascii
  ) {
    return DEFAULT_THEME_PROFILE_HASH;
  }
  return sha256Text(`${DEFAULT_THEME_PROFILE_ID}:${JSON.stringify(environment)}`);
}

export function resolveTheme(
  theme: StyleTheme = DEFAULT_THEME,
  environment: StyleEnvironment = {},
): ContractResult<ResolvedTheme> {
  try {
    validateEnvironment(environment);
    validateTheme(theme);
    const mode = theme.mode === "adaptive" ? (environment.colorScheme ?? "dark") : theme.mode;
    const branch = theme.branches?.[mode];
    const tokens = Object.freeze({ ...theme.tokens, ...branch?.tokens });
    const glyphs = freezeGlyphs({ ...theme.glyphs, ...branch?.glyphs });
    const colorDepth =
      environment.noColor === true ? "monochrome" : (environment.colorDepth ?? theme.colorDepth);
    const noColor = environment.noColor === true || colorDepth === "monochrome";
    const ascii = environment.ascii === true;
    return contractSuccess(
      Object.freeze({
        id: theme.id,
        mode,
        colorDepth,
        noColor,
        ascii,
        tokens,
        tokenAliases: Object.freeze({ ...theme.tokenAliases }),
        utilityAliases: Object.freeze({ ...theme.utilityAliases }),
        glyphs,
        recipes: Object.freeze({ ...theme.recipes }),
      }),
    );
  } catch (cause: unknown) {
    return styleFailure(cause);
  }
}

export function resolveGlyph(
  theme: ResolvedTheme,
  name: string,
  ascii = theme.ascii,
): ContractResult<string> {
  try {
    const glyph = theme.glyphs[name];
    if (glyph === undefined) invalid("a declared glyph name", name);
    validateGlyph(glyph, name);
    return contractSuccess(ascii ? glyph.ascii : glyph.unicode);
  } catch (cause: unknown) {
    return styleFailure(cause);
  }
}

/**
 * Lowers a complete run of declared theme glyphs for an ASCII terminal.
 *
 * Text that contains any non-theme character is returned unchanged. This
 * keeps authored Unicode content intact while allowing semantic UI runs such
 * as a border or marker row to use the portable profile.
 */
export function resolveThemeGlyphText(
  text: string,
  ascii: boolean,
  glyphs: Readonly<Record<string, ThemeGlyph>> = DEFAULT_THEME.glyphs,
): string {
  if (!ascii || text === "") return text;

  const entries = Object.values(glyphs)
    .filter((glyph) => glyph.unicode !== glyph.ascii)
    .toSorted((left, right) => right.unicode.length - left.unicode.length);
  if (entries.length === 0) return text;

  let offset = 0;
  let output = "";
  while (offset < text.length) {
    const entry = entries.find(({ unicode }) => text.startsWith(unicode, offset));
    if (entry === undefined) return text;
    output += entry.ascii;
    offset += entry.unicode.length;
  }
  return output;
}

function freezeGlyphs(
  glyphs: Readonly<Record<string, ThemeGlyph>>,
): Readonly<Record<string, ThemeGlyph>> {
  const frozen: Record<string, ThemeGlyph> = {};
  for (const [name, glyph] of Object.entries(glyphs)) {
    frozen[name] = Object.freeze({ unicode: glyph.unicode, ascii: glyph.ascii });
  }
  return Object.freeze(frozen);
}
