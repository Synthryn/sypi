import type { ContractResult } from "@sytui/spec";

import {
  createStyleCompiler,
  resolveTheme,
  type ColorDepth,
  type ResolvedStyleEnvironment,
  type ResolvedTheme,
  type StyleCompileInput,
  type StyleCompilation,
  type StyleCompiler,
  type StyleCompilerOptions,
  type StyleEnvironment,
  type StyleTheme,
  type ThemeGlyph,
} from "./style.ts";
import { invalid, validateGlyph, validateIdentifier } from "./style-validation.ts";

/** A token reference that remains assignable to the compiler's string fields. */
declare const THEME_TOKEN: unique symbol;
export type ThemeToken<Name extends string = string> = Name & {
  readonly [THEME_TOKEN]?: Name;
};

/** A semantic glyph identity that remains assignable to JSX string props. */
declare const THEME_GLYPH_NAME: unique symbol;
export type ThemeGlyphName<Name extends string = string> = Name & {
  readonly [THEME_GLYPH_NAME]?: Name;
};

/** Token names available from a literal theme definition. */
export type ThemeTokenName<Theme extends StyleTheme> = keyof Theme["tokens"] & string;

/** Glyph names available from a literal theme definition. */
export type ThemeGlyphNameOf<Theme extends StyleTheme> = keyof Theme["glyphs"] & string;

/** The style input accepted by a provider; the provider supplies its theme. */
export type ThemeProviderCompileInput = Omit<StyleCompileInput, "theme">;

/** A compiler-backed, typed view of one immutable theme. */
export interface ThemeProvider<Theme extends StyleTheme = StyleTheme> {
  readonly theme: Theme;
  readonly compiler: StyleCompiler;
  readonly token: <Name extends ThemeTokenName<Theme>>(name: Name) => ThemeToken<Name>;
  readonly glyph: <Name extends ThemeGlyphNameOf<Theme>>(name: Name) => ThemeGlyphName<Name>;
  readonly compile: (input?: ThemeProviderCompileInput) => ContractResult<StyleCompilation>;
  readonly resolve: (environment?: StyleEnvironment) => ContractResult<ResolvedTheme>;
}

/**
 * Preserve literal token and glyph keys while making a theme immutable.
 * Resolution, validation, aliases, and compilation remain owned by the core
 * semantic compiler; this helper only provides authoring types and a stable
 * value boundary.
 */
export function defineTheme<const Theme extends StyleTheme>(theme: Theme): Theme {
  const cloned = cloneAndFreeze(theme);
  validateThemeGlyphs(cloned);
  return cloned;
}

/**
 * Mark a token reference without adding a second style engine.  The generic
 * preserves a literal name for provider and component authoring helpers.
 */
export function token<const Name extends string>(name: Name): ThemeToken<Name> {
  validateIdentifier(name, "theme token name");
  return name;
}

/** Mark a semantic glyph identity, or build a glyph value for a theme registry. */
export function glyph<const Name extends string>(name: Name): ThemeGlyphName<Name>;
export function glyph(unicode: string, ascii: string): ThemeGlyph;
export function glyph(value: ThemeGlyph): ThemeGlyph;
export function glyph(value: string | ThemeGlyph, ascii?: string): ThemeGlyphName | ThemeGlyph {
  if (typeof value === "string") {
    if (ascii !== undefined) {
      const result = { unicode: value, ascii };
      validateGlyph(result, "theme glyph");
      return Object.freeze(result);
    }
    validateIdentifier(value, "theme glyph name");
    return value;
  }
  validateGlyph(value, "theme glyph");
  return Object.freeze({ unicode: value.unicode, ascii: value.ascii });
}

/**
 * Bind the canonical style compiler to a literal theme.  Provider helpers
 * reject unknown names at runtime while their generic signatures reject them
 * at compile time for themes created with `defineTheme`.
 */
export function createThemeProvider<const Theme extends StyleTheme>(
  theme: Theme,
  options: Omit<StyleCompilerOptions, "theme"> = {},
): ThemeProvider<Theme> {
  // Providers own their theme boundary.  This protects both the compiler and
  // provider helpers when a caller passes a mutable object instead of first
  // using defineTheme.
  const ownedTheme = defineTheme(theme);
  const compiler = createStyleCompiler({ ...options, theme: ownedTheme });
  const providerToken = <Name extends ThemeTokenName<Theme>>(name: Name): ThemeToken<Name> => {
    if (
      !Object.hasOwn(ownedTheme.tokens, name) &&
      !Object.hasOwn(ownedTheme.tokenAliases ?? {}, name)
    ) {
      invalid("a declared theme token name", name);
    }
    return token(name);
  };
  const providerGlyph = <Name extends ThemeGlyphNameOf<Theme>>(
    name: Name,
  ): ThemeGlyphName<Name> => {
    if (!Object.hasOwn(ownedTheme.glyphs, name)) invalid("a declared theme glyph name", name);
    return glyph(name);
  };
  const provider = {
    theme: ownedTheme,
    compiler,
    token: providerToken,
    glyph: providerGlyph,
    compile: (input: ThemeProviderCompileInput = {}): ContractResult<StyleCompilation> =>
      compiler.compile({ ...input, theme: ownedTheme }),
    resolve: (environment: StyleEnvironment = {}): ContractResult<ResolvedTheme> =>
      resolveTheme(ownedTheme, environment),
  } satisfies ThemeProvider<Theme>;
  return Object.freeze(provider);
}

/** Clone the complete authoring value before exposing it to the renderer. */
function cloneAndFreeze<const Value>(value: Value): Value {
  const clone = structuredClone(value);
  freezeValue(clone, new WeakSet<object>());
  return clone;
}

function freezeValue(value: unknown, seen: WeakSet<object>): void {
  if (value === null || typeof value !== "object") return;
  const source = value;
  if (seen.has(source)) return;
  seen.add(source);
  for (const item of Object.values(value)) freezeValue(item, seen);
  Object.freeze(value);
}

function validateThemeGlyphs(theme: StyleTheme): void {
  for (const [name, value] of Object.entries(theme.glyphs)) validateGlyph(value, name);
  for (const branch of Object.values(theme.branches ?? {})) {
    for (const [name, value] of Object.entries(branch?.glyphs ?? {})) {
      validateGlyph(value, name);
    }
  }
}

export type ThemeProviderEnvironment = StyleEnvironment | ResolvedStyleEnvironment;
export type ThemeColorDepth = ColorDepth;
