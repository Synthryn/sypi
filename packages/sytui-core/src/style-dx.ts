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
  const branches = theme.branches;
  const frozenBranches =
    branches === undefined
      ? undefined
      : Object.freeze({
          ...(branches.dark === undefined ? {} : { dark: freezeThemeBranch(branches.dark) }),
          ...(branches.light === undefined ? {} : { light: freezeThemeBranch(branches.light) }),
        });
  const recipes = theme.recipes === undefined ? undefined : Object.freeze({ ...theme.recipes });
  const result = {
    ...theme,
    tokens: Object.freeze({ ...theme.tokens }),
    ...(theme.tokenAliases === undefined
      ? {}
      : { tokenAliases: Object.freeze({ ...theme.tokenAliases }) }),
    ...(theme.utilityAliases === undefined
      ? {}
      : { utilityAliases: Object.freeze({ ...theme.utilityAliases }) }),
    glyphs: freezeGlyphMap(theme.glyphs),
    ...(frozenBranches === undefined ? {} : { branches: frozenBranches }),
    ...(recipes === undefined ? {} : { recipes }),
  } as Theme;
  return Object.freeze(result);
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
  const compiler = createStyleCompiler({ ...options, theme });
  const providerToken = <Name extends ThemeTokenName<Theme>>(name: Name): ThemeToken<Name> => {
    if (!Object.hasOwn(theme.tokens, name) && !Object.hasOwn(theme.tokenAliases ?? {}, name)) {
      invalid("a declared theme token name", name);
    }
    return token(name);
  };
  const providerGlyph = <Name extends ThemeGlyphNameOf<Theme>>(
    name: Name,
  ): ThemeGlyphName<Name> => {
    if (!Object.hasOwn(theme.glyphs, name)) invalid("a declared theme glyph name", name);
    return glyph(name);
  };
  const provider = {
    theme,
    compiler,
    token: providerToken,
    glyph: providerGlyph,
    compile: (input: ThemeProviderCompileInput = {}): ContractResult<StyleCompilation> =>
      compiler.compile({ ...input, theme }),
    resolve: (environment: StyleEnvironment = {}): ContractResult<ResolvedTheme> =>
      resolveTheme(theme, environment),
  } satisfies ThemeProvider<Theme>;
  return Object.freeze(provider);
}

function freezeGlyphMap(
  glyphs: Readonly<Record<string, ThemeGlyph>>,
): Readonly<Record<string, ThemeGlyph>> {
  const frozen: Record<string, ThemeGlyph> = {};
  for (const [name, value] of Object.entries(glyphs)) {
    validateGlyph(value, name);
    frozen[name] = Object.freeze({ unicode: value.unicode, ascii: value.ascii });
  }
  return Object.freeze(frozen);
}

function freezeThemeBranch(
  branch: NonNullable<StyleTheme["branches"]>["dark"],
): NonNullable<StyleTheme["branches"]>["dark"] {
  if (branch === undefined) return undefined;
  return Object.freeze({
    ...(branch.tokens === undefined ? {} : { tokens: Object.freeze({ ...branch.tokens }) }),
    ...(branch.glyphs === undefined ? {} : { glyphs: freezeGlyphMap(branch.glyphs) }),
  });
}

export type ThemeProviderEnvironment = StyleEnvironment | ResolvedStyleEnvironment;
export type ThemeColorDepth = ColorDepth;
