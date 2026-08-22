import { contractSuccess, sha256Text, type ContractResult, type PaintStyle } from "@sytui/spec";

import type {
  ColorDepth,
  ResolvedTheme,
  StyleEnvironment,
  StyleTheme,
  ThemeGlyph,
} from "./style.ts";
import {
  StyleInputError,
  invalid,
  styleFailure,
  isSupportedTerminalColor,
  validateColorReference,
  validateEnvironment,
  validateGlyph,
  validateIdentifier,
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
    border: Object.freeze({ unicode: "─", ascii: "-" }),
    selection: Object.freeze({ unicode: "▸", ascii: ">" }),
  }),
  branches: Object.freeze({
    dark: Object.freeze({
      tokens: Object.freeze({ text: "dark-text", muted: "dark-muted", accent: "dark-accent" }),
    }),
    light: Object.freeze({
      tokens: Object.freeze({
        canvas: "light-canvas",
        surface: "light-surface",
        raised: "light-raised",
        text: "light-text",
        muted: "light-muted",
        heading: "light-heading",
        accent: "light-accent",
        focus: "light-focus",
        selection: "light-selection",
        border: "light-border",
        success: "light-success",
        warning: "light-warning",
        danger: "light-danger",
      }),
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
const MAX_THEME_ALIAS_DEPTH = 32;
const DEFAULT_THEME_TERMINAL_COLORS: Readonly<Record<string, string>> = Object.freeze({
  canvas: "default",
  surface: "black",
  raised: "blue",
  text: "white",
  muted: "cyan",
  heading: "white",
  accent: "cyan",
  focus: "yellow",
  selection: "blue",
  border: "blue",
  success: "green",
  warning: "yellow",
  danger: "red",
  "light-canvas": "white",
  "light-surface": "white",
  "light-raised": "cyan",
  "dark-text": "white",
  "dark-muted": "cyan",
  "dark-accent": "cyan",
  "light-text": "black",
  "light-muted": "blue",
  "light-heading": "black",
  "light-accent": "blue",
  "light-focus": "blue",
  "light-selection": "cyan",
  "light-border": "blue",
  "light-success": "green",
  "light-warning": "yellow",
  "light-danger": "red",
});
const DEFAULT_THEME_PROFILE_ENVIRONMENT = Object.freeze({
  ascii: false,
  colorDepth: "truecolor" as const,
  colorScheme: "dark" as const,
  mouse: false,
  noColor: false,
  reducedMotion: false,
});
export const DEFAULT_THEME_PROFILE_HASH = defaultThemeProfileHash();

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
  fallbackColorDepth: ColorDepth = DEFAULT_THEME.colorDepth,
): ContractResult<ResolvedStyleEnvironment> {
  try {
    validateEnvironment(environment);
    validateEnvironment({ colorDepth: fallbackColorDepth });
    const colorDepth =
      environment.noColor === true ? "monochrome" : (environment.colorDepth ?? fallbackColorDepth);
    const resolved = Object.freeze({
      colorScheme: environment.colorScheme ?? "dark",
      colorDepth,
      mouse: environment.mouse ?? false,
      reducedMotion: environment.reducedMotion ?? false,
      noColor: environment.noColor === true || colorDepth === "monochrome",
      ascii: environment.ascii === true,
    });
    return contractSuccess(resolved);
  } catch (cause: unknown) {
    return styleFailure(cause);
  }
}

/** Applies the renderer's colour capability without changing authored emphasis. */
export function resolveStylePaint(
  paint: PaintStyle,
  environment: ResolvedStyleEnvironment,
  theme?: ResolvedTheme,
): PaintStyle {
  if (theme !== undefined) return resolveThemePaint(paint, environment, theme);
  if (!environment.noColor) return paint;
  return Object.freeze({ ...paint, foreground: "default", background: "default" });
}

export function styleEnvironmentProfileHash(
  environment: ResolvedStyleEnvironment,
  theme?: ResolvedTheme,
): string {
  const activeTheme = theme ?? requireResolvedTheme(DEFAULT_THEME, environment);
  return resolvedThemeProfileHash(activeTheme, environment);
}

/** Resolve one authored paint value against the active theme. */
export function resolveThemeColor(value: string, theme: ResolvedTheme): string {
  const literal = terminalColorLiteral(value);
  if (literal !== null) return literal;
  let current = value;
  const visited = new Set<string>();
  for (let depth = 0; depth < MAX_THEME_ALIAS_DEPTH; depth += 1) {
    if (visited.has(current)) {
      throw new StyleInputError(
        "SYTUI_BOUNDARY_CYCLE",
        "an acyclic theme token alias graph",
        current,
        "remove the theme token alias cycle and retry",
      );
    }
    visited.add(current);

    const alias = theme.tokenAliases[current];
    if (alias !== undefined) {
      validateIdentifier(alias, "theme token alias target");
      current = alias;
      continue;
    }

    const token = theme.tokens[current];
    if (token !== undefined) {
      validateColorReference(token, "theme color value");
      const tokenLiteral = terminalColorLiteral(token);
      if (tokenLiteral !== null) return tokenLiteral;
      const semanticColor = DEFAULT_THEME_TERMINAL_COLORS[token];
      if (semanticColor !== undefined) return semanticColor;
      current = token;
      continue;
    }

    const currentLiteral = terminalColorLiteral(current);
    if (currentLiteral !== null) return currentLiteral;
    const semanticColor = DEFAULT_THEME_TERMINAL_COLORS[current];
    if (semanticColor !== undefined) return semanticColor;
    throw new StyleInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      "a declared theme color token, alias, or terminal color",
      current,
      "declare the paint value in the active theme and retry",
    );
  }
  throw new StyleInputError(
    "SYTUI_BOUNDARY_CYCLE",
    "a bounded theme token alias graph",
    value,
    "shorten the theme token alias chain and retry",
  );
}

function terminalColorLiteral(value: string): string | null {
  if (value === "default") return value;
  return isSupportedTerminalColor(value) ? value.toLowerCase() : null;
}

/** Resolve scene paint before it enters the CellFrame style table. */
export function resolveThemePaint(
  paint: PaintStyle,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
): PaintStyle {
  // Validate before applying NO_COLOR so an invalid token cannot be hidden by
  // the terminal's lack of colour support.
  const foreground = resolveThemeColor(paint.foreground, theme);
  const background = resolveThemeColor(paint.background, theme);
  if (environment.noColor) {
    return Object.freeze({ ...paint, foreground: "default", background: "default" });
  }
  return Object.freeze({ ...paint, foreground, background });
}

/** Hash the complete resolved theme and environment with stable key order. */
export function resolvedThemeProfileHash(
  theme: ResolvedTheme,
  environment: ResolvedStyleEnvironment,
): string {
  return sha256Text(
    `${DEFAULT_THEME_PROFILE_ID}:${canonicalJson(theme)}:${canonicalJson(environment)}`,
  );
}

export function resolveTheme(
  theme: StyleTheme = DEFAULT_THEME,
  environment: StyleEnvironment = {},
): ContractResult<ResolvedTheme> {
  try {
    validateEnvironment(environment);
    validateTheme(theme);
    validateThemeBranchTokens(theme);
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

function validateThemeBranchTokens(theme: StyleTheme): void {
  for (const [mode, branch] of Object.entries(theme.branches ?? {})) {
    for (const [name, value] of Object.entries(branch?.tokens ?? {})) {
      validateIdentifier(name, `${mode} theme token name`);
      validateColorReference(value, `${mode} theme color value`);
    }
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
 * Resolves text explicitly marked with a theme glyph identity against the
 * active registry. Unmarked text is authored content and must not be inferred
 * as a theme glyph merely because its code points happen to match one. UI
 * components use the default Unicode spelling as their stable scene value, so
 * that spelling is also rewritten when a theme supplies a custom glyph.
 * The caller supplies the already validated registry selected for the current
 * render; an unknown identity is rejected rather than silently rendered as
 * authored text.
 */
export function resolveThemeGlyphText(
  text: string,
  ascii: boolean,
  glyphName: string | null | undefined,
  glyphs?: Readonly<Record<string, ThemeGlyph>>,
): string {
  if (glyphName === undefined || glyphName === null) return text;
  if (glyphs === undefined) invalid("a validated theme glyph registry", "missing");
  const glyph = glyphs[glyphName];
  if (glyph === undefined) invalid("a declared theme glyph name", glyphName);
  validateGlyph(glyph, glyphName);
  if (text === "") return text;

  const resolved = ascii ? glyph.ascii : glyph.unicode;
  const activeUnicode = glyph.unicode;
  let output = text.split(activeUnicode).join(resolved);
  const defaultGlyph = DEFAULT_THEME.glyphs[glyphName];
  if (defaultGlyph !== undefined && defaultGlyph.unicode !== activeUnicode) {
    output = output.split(defaultGlyph.unicode).join(resolved);
  }
  return output;
}

function defaultThemeProfileHash(): string {
  return resolvedThemeProfileHash(
    requireResolvedTheme(DEFAULT_THEME, DEFAULT_THEME_PROFILE_ENVIRONMENT),
    DEFAULT_THEME_PROFILE_ENVIRONMENT,
  );
}

function requireResolvedTheme(
  theme: StyleTheme,
  environment: StyleEnvironment | ResolvedStyleEnvironment,
): ResolvedTheme {
  const result = resolveTheme(theme, environment);
  if (!result.ok) throw new Error(`default theme failed to resolve: ${result.error.code}`);
  return result.value;
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  if (isRecord(value)) {
    const record = value;
    return `{${Object.keys(record)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return "null";
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
