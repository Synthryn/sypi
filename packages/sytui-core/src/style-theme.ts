import { contractSuccess, type ContractResult } from "@sytui/spec";

import type { ResolvedTheme, StyleEnvironment, StyleTheme, ThemeGlyph } from "./style.ts";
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

function freezeGlyphs(
  glyphs: Readonly<Record<string, ThemeGlyph>>,
): Readonly<Record<string, ThemeGlyph>> {
  const frozen: Record<string, ThemeGlyph> = {};
  for (const [name, glyph] of Object.entries(glyphs)) {
    frozen[name] = Object.freeze({ unicode: glyph.unicode, ascii: glyph.ascii });
  }
  return Object.freeze(frozen);
}
