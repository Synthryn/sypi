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
  parseTerminalColor,
  type Ansi16ColorName,
  type ParsedTerminalColor,
  validateColorReference,
  validateEnvironment,
  validateGlyph,
  validateIdentifier,
  validateThemeTokenName,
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

const ANSI16_PALETTE: Readonly<
  Record<
    Ansi16ColorName,
    Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>
  >
> = Object.freeze({
  black: Object.freeze({ red: 0, green: 0, blue: 0 }),
  red: Object.freeze({ red: 128, green: 0, blue: 0 }),
  green: Object.freeze({ red: 0, green: 128, blue: 0 }),
  yellow: Object.freeze({ red: 128, green: 128, blue: 0 }),
  blue: Object.freeze({ red: 0, green: 0, blue: 128 }),
  magenta: Object.freeze({ red: 128, green: 0, blue: 128 }),
  cyan: Object.freeze({ red: 0, green: 128, blue: 128 }),
  white: Object.freeze({ red: 192, green: 192, blue: 192 }),
  "bright-black": Object.freeze({ red: 128, green: 128, blue: 128 }),
  "bright-red": Object.freeze({ red: 255, green: 0, blue: 0 }),
  "bright-green": Object.freeze({ red: 0, green: 255, blue: 0 }),
  "bright-yellow": Object.freeze({ red: 255, green: 255, blue: 0 }),
  "bright-blue": Object.freeze({ red: 92, green: 92, blue: 255 }),
  "bright-magenta": Object.freeze({ red: 255, green: 0, blue: 255 }),
  "bright-cyan": Object.freeze({ red: 0, green: 255, blue: 255 }),
  "bright-white": Object.freeze({ red: 255, green: 255, blue: 255 }),
});
const ANSI16_NAMES: readonly Ansi16ColorName[] = Object.keys(ANSI16_PALETTE).filter(
  (name): name is Ansi16ColorName => name in ANSI16_PALETTE,
);
const XTERM_CUBE_LEVELS = [0, 95, 135, 175, 215, 255] as const;
const XTERM_GRAYSCALE_START = 8;
const XTERM_GRAYSCALE_STEP = 10;

/** The immutable environment used by the renderer after boundary validation. */
export interface ResolvedStyleEnvironment {
  readonly colorScheme: "dark" | "light";
  readonly colorDepth: ColorDepth;
  readonly mouse: boolean;
  readonly reducedMotion: boolean;
  readonly noColor: boolean;
  readonly ascii: boolean;
}

/** Per-render cache for expensive truecolor and ANSI256 palette lowering. */
export interface StyleColorLoweringCache {
  readonly values: Map<string, string>;
}

export function createStyleColorLoweringCache(): StyleColorLoweringCache {
  return { values: new Map<string, string>() };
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

/**
 * Lower a terminal color value to the strongest representation the route can
 * actually emit. The identifier-safe `ansi256:<index>` and
 * `truecolor:<rrggbb>` forms keep the immutable CellFrame contract JSON-only.
 */
export function lowerTerminalColor(
  value: string,
  colorDepth: ColorDepth,
  cache?: StyleColorLoweringCache,
): string {
  const cacheKey = `${colorDepth}\u0000${value}`;
  const cached = cache?.values.get(cacheKey);
  if (cached !== undefined) return cached;
  const parsed = parseTerminalColor(value);
  if (parsed === null) {
    throw new StyleInputError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      "a supported terminal color literal",
      value,
      "use default, an ANSI16 name, ansi256:<0-255>, or truecolor:<rrggbb>",
    );
  }
  const lowered = serializeTerminalColor(lowerParsedColor(parsed, colorDepth));
  cache?.values.set(cacheKey, lowered);
  return lowered;
}

function lowerParsedColor(
  parsed: ParsedTerminalColor,
  colorDepth: ColorDepth,
): ParsedTerminalColor {
  if (colorDepth === "monochrome" || parsed.kind === "default") {
    return Object.freeze({ kind: "default" });
  }
  if (parsed.kind === "ansi16") return parsed;
  if (parsed.kind === "ansi256") {
    return colorDepth === "ansi16"
      ? Object.freeze({ kind: "ansi16", name: nearestAnsi16Name(xtermColor(parsed.index)) })
      : parsed;
  }
  if (colorDepth === "truecolor") return parsed;
  if (colorDepth === "ansi256") {
    return Object.freeze({ kind: "ansi256", index: nearestAnsi256Index(parsed) });
  }
  return Object.freeze({ kind: "ansi16", name: nearestAnsi16Name(parsed) });
}

function serializeTerminalColor(parsed: ParsedTerminalColor): string {
  if (parsed.kind === "default") return "default";
  if (parsed.kind === "ansi16") return parsed.name;
  if (parsed.kind === "ansi256") return `ansi256:${String(parsed.index)}`;
  return `truecolor:${toHex(parsed.red)}${toHex(parsed.green)}${toHex(parsed.blue)}`;
}

function nearestAnsi16Name(
  color: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
): Ansi16ColorName {
  let closest = ANSI16_NAMES[0] ?? "white";
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const name of ANSI16_NAMES) {
    const candidate = ANSI16_PALETTE[name];
    const distance = colorDistance(color, candidate);
    if (distance < closestDistance) {
      closest = name;
      closestDistance = distance;
    }
  }
  return closest;
}

function nearestAnsi256Index(
  color: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
): number {
  let closest = 16;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (let index = 16; index <= 255; index += 1) {
    const candidate = xtermColor(index);
    const distance = colorDistance(color, candidate);
    if (distance < closestDistance) {
      closest = index;
      closestDistance = distance;
    }
  }
  return closest;
}

function xtermColor(
  index: number,
): Readonly<{ readonly red: number; readonly green: number; readonly blue: number }> {
  if (index < 16) {
    const name = ANSI16_NAMES[index];
    if (name !== undefined) return ANSI16_PALETTE[name];
  }
  if (index < 232) {
    const cubeIndex = index - 16;
    const red = XTERM_CUBE_LEVELS[Math.floor(cubeIndex / 36)];
    const green = XTERM_CUBE_LEVELS[Math.floor((cubeIndex % 36) / 6)];
    const blue = XTERM_CUBE_LEVELS[cubeIndex % 6];
    if (red !== undefined && green !== undefined && blue !== undefined) {
      return Object.freeze({ red, green, blue });
    }
  }
  const gray =
    XTERM_GRAYSCALE_START + (Math.max(232, Math.min(index, 255)) - 232) * XTERM_GRAYSCALE_STEP;
  return Object.freeze({ red: gray, green: gray, blue: gray });
}

function colorDistance(
  left: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
  right: Readonly<{ readonly red: number; readonly green: number; readonly blue: number }>,
): number {
  const red = left.red - right.red;
  const green = left.green - right.green;
  const blue = left.blue - right.blue;
  return red * red + green * green + blue * blue;
}

function toHex(value: number): string {
  return value.toString(16).padStart(2, "0");
}

/** Applies the renderer's colour capability without changing authored emphasis. */
export function resolveStylePaint(
  paint: PaintStyle,
  environment: ResolvedStyleEnvironment,
  theme?: ResolvedTheme,
  cache?: StyleColorLoweringCache,
): PaintStyle {
  if (theme !== undefined) return resolveThemePaint(paint, environment, theme, cache);
  if (environment.noColor) {
    return Object.freeze({ ...paint, foreground: "default", background: "default" });
  }
  return Object.freeze({
    ...paint,
    foreground: lowerPaintValue(paint.foreground, environment.colorDepth, cache),
    background: lowerPaintValue(paint.background, environment.colorDepth, cache),
  });
}

function lowerPaintValue(
  value: string,
  colorDepth: ColorDepth,
  cache?: StyleColorLoweringCache,
): string {
  if (isSupportedTerminalColor(value)) return lowerTerminalColor(value, colorDepth, cache);
  if (/^(?:#|ansi16[:-]|ansi256[:-]|truecolor[:-]|rgb[:-])/iu.test(value)) {
    return lowerTerminalColor(value, colorDepth, cache);
  }
  return value;
}

export function styleEnvironmentProfileHash(
  environment: ResolvedStyleEnvironment,
  theme?: ResolvedTheme,
): string {
  const activeTheme = theme ?? requireResolvedTheme(DEFAULT_THEME, environment);
  return resolvedThemeProfileHash(activeTheme, environment);
}

/** Resolve one authored paint value against the active theme. */
export function resolveThemeColor(
  value: string,
  theme: ResolvedTheme,
  colorDepth: ColorDepth = theme.colorDepth,
  cache?: StyleColorLoweringCache,
): string {
  const literal = terminalColorLiteral(value);
  if (literal !== null) return lowerTerminalColor(literal, colorDepth, cache);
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

    const alias = Object.hasOwn(theme.tokenAliases, current)
      ? theme.tokenAliases[current]
      : undefined;
    if (alias !== undefined) {
      validateIdentifier(alias, "theme token alias target");
      current = alias;
      continue;
    }

    const token = Object.hasOwn(theme.tokens, current) ? theme.tokens[current] : undefined;
    if (token !== undefined) {
      validateColorReference(token, "theme color value");
      const tokenLiteral = terminalColorLiteral(token);
      if (tokenLiteral !== null) return lowerTerminalColor(tokenLiteral, colorDepth, cache);
      if (token === current) {
        const semanticColor = DEFAULT_THEME_TERMINAL_COLORS[current];
        if (semanticColor !== undefined) {
          return lowerTerminalColor(semanticColor, colorDepth, cache);
        }
      }
      current = token;
      continue;
    }

    const currentLiteral = terminalColorLiteral(current);
    if (currentLiteral !== null) return lowerTerminalColor(currentLiteral, colorDepth, cache);
    const semanticColor = DEFAULT_THEME_TERMINAL_COLORS[current];
    if (semanticColor !== undefined) return lowerTerminalColor(semanticColor, colorDepth, cache);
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
  if (!isSupportedTerminalColor(value)) return null;
  const parsed = parseTerminalColor(value);
  if (parsed === null) return null;
  return serializeTerminalColor(parsed);
}

/** Resolve scene paint before it enters the CellFrame style table. */
export function resolveThemePaint(
  paint: PaintStyle,
  environment: ResolvedStyleEnvironment,
  theme: ResolvedTheme,
  cache?: StyleColorLoweringCache,
): PaintStyle {
  // Validate before applying NO_COLOR so an invalid token cannot be hidden by
  // the terminal's lack of colour support.
  const foreground = resolveThemeColor(paint.foreground, theme, environment.colorDepth, cache);
  const background = resolveThemeColor(paint.background, theme, environment.colorDepth, cache);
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
    const rawTokens = { ...theme.tokens, ...branch?.tokens };
    const tokens = Object.freeze(
      Object.fromEntries(
        Object.entries(rawTokens).map(([name, value]) => [
          name,
          terminalColorLiteral(value) ?? value,
        ]),
      ) as Record<string, string>,
    );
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
      validateThemeTokenName(name, `${mode} theme token name`);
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
    const glyph = Object.hasOwn(theme.glyphs, name) ? theme.glyphs[name] : undefined;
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
