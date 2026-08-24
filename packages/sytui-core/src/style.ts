import {
  contractSuccess,
  type ContractResult,
  type DeclaredStyle,
  type InteractionStyle,
  type LayoutStyle,
  type LengthValue,
  type PaintStyle,
} from "@sytui/spec";

import type { CellFrameStyleInput } from "./frame.ts";

import { DEFAULT_THEME, lowerTerminalColor, resolveTheme } from "./style-theme.ts";
import {
  cloneLength,
  invalid,
  isSupportedTerminalColor,
  styleFailure,
  validateBound,
  validateCompileInput,
  validateCapabilities,
} from "./style-validation.ts";

import {
  applyAuthorStyle,
  applyUtility,
  applyVariants,
  createMutableStyle,
  expandUtilities,
  finalizeStyle,
  resolveRecipe,
} from "./style-utilities.ts";

const MAX_CACHE_ENTRIES = 1024;
const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;

export {
  DARK_THEME,
  DEFAULT_THEME_PROFILE_HASH,
  LIGHT_THEME,
  resolveGlyph,
  resolveStyleEnvironment,
  resolveThemeGlyphText,
  resolveTheme,
} from "./style-theme.ts";
export { DEFAULT_THEME } from "./style-theme.ts";
export type { ResolvedStyleEnvironment } from "./style-theme.ts";

export type StyleAttribute = (typeof STYLE_ATTRIBUTES)[number];
export type ThemeMode = "adaptive" | "dark" | "light";
export type ColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";
export type StyleGlyphProfile = "unicode" | "ascii";

/**
 * The closed, structural part of the Tailwind-like utility vocabulary.
 *
 * Token names and numeric values remain template literals because themes own
 * their names and the runtime boundary enforces the terminal-cell bounds.
 * Keeping the shape here gives editor completion without pretending that a
 * type can validate a caller's custom theme or numeric range.
 */
export type StyleUtilityLeaf<TokenName extends string = string> =
  | "row"
  | "col"
  | "grow"
  | `gap-${number}`
  | `p-${number}`
  | `w-${number}`
  | `h-${number}`
  | `min-w-${number}`
  | `min-h-${number}`
  | "overflow-clip"
  | "overflow-scroll"
  | "overflow-visible"
  | StyleAttribute
  | "truncate"
  | "disabled"
  | `fg-${StyleUtilityName<TokenName>}`
  /** Tailwind-compatible semantic text colour alias. */
  | `text-${StyleUtilityName<TokenName>}`
  | `bg-${StyleUtilityName<TokenName>}`
  | `border-${StyleUtilityName<TokenName>}`;

export type StyleUtilityVariantPrefix =
  | "focus"
  | "focus-within"
  /** Pointer hover is an explicit committed state; it never implies focus. */
  | "hover"
  | "selected"
  | "active"
  | "disabled"
  | "mono"
  | "ansi16"
  | "ansi256"
  | "truecolor"
  | "mouse"
  | "reduced-motion"
  | `@${string}`;

/** Utility separators are structural; a colon cannot be part of a name. */
type StyleUtilityName<Name extends string> = Name extends `${string}:${string}` ? never : Name;

/** A bounded type-level approximation of one utility body. */
type StyleUtilityBody<TokenName extends string, AliasName extends string> =
  | StyleUtilityLeaf<TokenName>
  | StyleUtilityName<AliasName>;

/**
 * Prefixes are intentionally capped at two authoring segments. Runtime
 * expansion remains bounded and accepts longer chains for dynamic callers;
 * static callers keep a useful vocabulary without multiplying every theme
 * token by an unbounded template-literal union.
 */
type StyleUtilityWithVariants<Body extends string> =
  | Body
  | `${StyleUtilityVariantPrefix}:${Body}`
  | `${StyleUtilityVariantPrefix}:${StyleUtilityVariantPrefix}:${Body}`;

/**
 * A bounded type-level approximation of composable utility prefixes.
 *
 * Runtime parsing accepts longer chains, but keeping authoring types to two
 * prefixes avoids multiplying custom theme token unions into an unusable
 * template-literal type. Dynamic chains remain valid through the string
 * compile boundary. The second generic admits aliases declared by a theme;
 * token aliases remain part of `TokenName` because they are used in the
 * `fg-*`, `bg-*`, and `border-*` utility leaves.
 */
export type StyleUtility<
  TokenName extends string = string,
  UtilityAliasName extends string = never,
> = StyleUtilityWithVariants<StyleUtilityBody<TokenName, UtilityAliasName>>;

export interface StyleLayoutPatch {
  readonly direction?: "column" | "row";
  readonly width?: LengthValue;
  readonly height?: LengthValue;
  readonly gap?: number;
  readonly padding?: number;
  readonly overflow?: "clip" | "scroll" | "visible";
  readonly minWidth?: number;
  readonly minHeight?: number;
}

export interface StylePaintPatch {
  readonly foreground?: string;
  readonly background?: string;
  readonly emphasis?: readonly StyleAttribute[];
  readonly border?: string;
  readonly truncate?: boolean;
}

export interface StyleInteractionPatch {
  readonly disabled?: boolean;
  readonly focusable?: boolean;
  readonly pointerEvents?: "auto" | "none";
}

export interface AuthorStyle {
  readonly layout?: StyleLayoutPatch;
  readonly paint?: StylePaintPatch;
  readonly interaction?: StyleInteractionPatch;
  readonly glyphProfile?: StyleGlyphProfile;
}

export interface StyleState {
  readonly focus: boolean;
  readonly focusWithin: boolean;
  /** True only while the pointer is over this node in the committed frame. */
  readonly hover?: boolean;
  readonly selected: boolean;
  readonly active: boolean;
  readonly disabled: boolean;
}

export interface StyleCapabilities {
  readonly colorDepth: ColorDepth;
  readonly mouse: boolean;
  readonly reducedMotion: boolean;
}

export interface StyleEnvironment {
  readonly colorScheme?: "dark" | "light";
  readonly colorDepth?: ColorDepth;
  readonly mouse?: boolean;
  readonly reducedMotion?: boolean;
  readonly noColor?: boolean;
  readonly ascii?: boolean;
}

export interface StylePredicate {
  readonly state?: Readonly<Partial<StyleState>>;
  readonly capabilities?: Readonly<Partial<StyleCapabilities>>;
  readonly conditions?: readonly string[];
}

export interface StyleVariant {
  readonly name?: string;
  readonly when: StylePredicate;
  readonly style: AuthorStyle;
}

export interface StyleCompoundVariant {
  readonly name?: string;
  readonly when: StylePredicate;
  readonly style: AuthorStyle;
}

export interface StyleRecipe {
  readonly base?: AuthorStyle;
  readonly variants?: readonly StyleVariant[];
  readonly compoundVariants?: readonly StyleCompoundVariant[];
}

export interface ThemeGlyph {
  readonly unicode: string;
  readonly ascii: string;
}

export interface ThemeBranch {
  readonly tokens?: Readonly<Record<string, string>>;
  readonly glyphs?: Readonly<Record<string, ThemeGlyph>>;
}

export interface StyleTheme {
  readonly id: string;
  readonly mode: ThemeMode;
  readonly colorDepth: ColorDepth;
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases?: Readonly<Record<string, string>>;
  readonly utilityAliases?: Readonly<Record<string, string>>;
  readonly glyphs: Readonly<Record<string, ThemeGlyph>>;
  readonly branches?: Readonly<{
    readonly dark?: ThemeBranch;
    readonly light?: ThemeBranch;
  }>;
  readonly recipes?: Readonly<Record<string, StyleRecipe>>;
}

export interface ResolvedTheme {
  readonly id: string;
  readonly mode: "dark" | "light";
  readonly colorDepth: ColorDepth;
  readonly noColor: boolean;
  readonly ascii: boolean;
  readonly tokens: Readonly<Record<string, string>>;
  readonly tokenAliases: Readonly<Record<string, string>>;
  readonly utilityAliases: Readonly<Record<string, string>>;
  readonly glyphs: Readonly<Record<string, ThemeGlyph>>;
  readonly recipes: Readonly<Record<string, StyleRecipe>>;
}

export interface StyleLayoutIR extends LayoutStyle {
  readonly minWidth: number | null;
  readonly minHeight: number | null;
}

export interface StylePaintIR extends PaintStyle {
  readonly border: string | null;
  readonly truncate: boolean;
}

export interface DeclaredStyleIR {
  readonly spec: Readonly<{
    readonly contractId: "DeclaredStyleIR";
    readonly revision: "0.1";
  }>;
  readonly layout: StyleLayoutIR;
  readonly paint: StylePaintIR;
  readonly interaction: InteractionStyle;
  readonly glyphProfile: StyleGlyphProfile;
}

export type StyleIR = DeclaredStyleIR;

/**
 * The CellFrame paint table has no geometry.  A renderer therefore chooses
 * whether a style is used for content or for a border span, while this
 * projection keeps the colour and attributes identical to the compiled IR.
 */
export type CellFramePaintRole = "content" | "border";

export function toDeclaredStyle(style: StyleIR): DeclaredStyle {
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: cloneLength(style.layout.width),
      height: cloneLength(style.layout.height),
      gap: style.layout.gap,
      padding: style.layout.padding,
      overflow: style.layout.overflow,
    }),
    paint: Object.freeze({
      foreground: style.paint.foreground,
      background: style.paint.background,
      emphasis: Object.freeze([...style.paint.emphasis]),
    }),
    interaction: Object.freeze({
      disabled: style.interaction.disabled,
      focusable: style.interaction.focusable,
      pointerEvents: style.interaction.pointerEvents,
    }),
  });
}

export function toCellFrameStyleInput(
  style: StyleIR,
  role: CellFramePaintRole = "content",
  id?: string,
): CellFrameStyleInput {
  const foreground =
    role === "border" ? (style.paint.border ?? style.paint.foreground) : style.paint.foreground;
  return Object.freeze({
    ...(id === undefined ? {} : { id }),
    attributes: Object.freeze([...style.paint.emphasis]),
    background: style.paint.background,
    foreground,
  });
}

export interface StyleCompileInput {
  readonly defaults?: AuthorStyle;
  readonly theme?: StyleTheme;
  readonly themeRecipe?: StyleRecipe;
  readonly recipe?: string;
  readonly componentVariant?: AuthorStyle;
  readonly utilities?: string | readonly string[];
  readonly style?: AuthorStyle;
  readonly state?: Partial<StyleState>;
  readonly capabilities?: Partial<StyleCapabilities>;
  readonly conditions?: readonly string[];
  readonly environment?: StyleEnvironment;
}

export interface StyleCompilation {
  readonly ir: DeclaredStyleIR;
  readonly style: DeclaredStyle;
  readonly glyphs: Readonly<Record<string, string>>;
  readonly utilities: readonly string[];
  readonly appliedVariants: readonly string[];
}

export interface StyleCompilerOptions {
  readonly maxCacheEntries?: number;
  readonly theme?: StyleTheme;
}

export function compileStyle(input: StyleCompileInput): ContractResult<StyleCompilation> {
  return new StyleCompiler().compile(input);
}

export function createStyleCompiler(options: StyleCompilerOptions = {}): StyleCompiler {
  return new StyleCompiler(options);
}

export class StyleCompiler {
  readonly #maxCacheEntries: number;
  readonly #defaultTheme: StyleTheme;
  readonly #cache = new Map<string, StyleCompilation>();

  constructor(options: StyleCompilerOptions = {}) {
    const maxCacheEntries = options.maxCacheEntries ?? MAX_CACHE_ENTRIES;
    validateBound(maxCacheEntries, "style cache entries");
    if (maxCacheEntries < 1) invalid("at least one style cache entry", String(maxCacheEntries));
    this.#maxCacheEntries = maxCacheEntries;
    this.#defaultTheme = options.theme ?? DEFAULT_THEME;
  }

  compile(input: StyleCompileInput): ContractResult<StyleCompilation> {
    try {
      validateCompileInput(input);
      // Include the configured default theme in the key.  StyleTheme is a
      // readonly authoring contract, but JavaScript callers can still mutate
      // an object passed to the constructor; a stale cached compilation would
      // otherwise make a custom theme appear nondeterministic.
      const cacheInput =
        input.theme === undefined ? { ...input, theme: this.#defaultTheme } : input;
      const key = JSON.stringify(cacheInput);
      if (key === undefined) invalid("a serializable style input", "undefined");
      const cached = this.#cache.get(key);
      if (cached !== undefined) return contractSuccess(cached);
      const result = compileUncached({ ...input, theme: input.theme ?? this.#defaultTheme });
      if (!result.ok) return result;
      if (this.#cache.size >= this.#maxCacheEntries) {
        const first = this.#cache.keys().next().value;
        if (first !== undefined) this.#cache.delete(first);
      }
      this.#cache.set(key, result.value);
      return result;
    } catch (cause: unknown) {
      return styleFailure(cause);
    }
  }

  get cacheSize(): number {
    return this.#cache.size;
  }

  clear(): void {
    this.#cache.clear();
  }
}

function compileUncached(input: StyleCompileInput): ContractResult<StyleCompilation> {
  const environment = input.environment ?? {};
  const resolvedThemeResult = resolveTheme(input.theme ?? DEFAULT_THEME, environment);
  if (!resolvedThemeResult.ok) return resolvedThemeResult;
  const theme = resolvedThemeResult.value;
  const state = createStyleState(input.state);
  const capabilities: StyleCapabilities = {
    colorDepth: theme.noColor
      ? "monochrome"
      : (input.capabilities?.colorDepth ?? environment.colorDepth ?? theme.colorDepth),
    mouse: input.capabilities?.mouse ?? environment.mouse ?? false,
    reducedMotion: input.capabilities?.reducedMotion ?? environment.reducedMotion ?? false,
  };
  validateCapabilities(capabilities);
  const conditions = new Set<string>();
  for (const condition of input.conditions ?? []) conditions.add(condition);
  const mutable = createMutableStyle();
  const appliedVariants: string[] = [];
  applyAuthorStyle(mutable, input.defaults, "defaults");
  const recipe = resolveRecipe(input, theme);
  if (recipe !== undefined) {
    applyAuthorStyle(mutable, recipe.base, "theme recipe");
    applyVariants(mutable, recipe.variants ?? [], state, capabilities, conditions, appliedVariants);
    applyVariants(
      mutable,
      recipe.compoundVariants ?? [],
      state,
      capabilities,
      conditions,
      appliedVariants,
    );
  }
  applyAuthorStyle(mutable, input.componentVariant, "component variant");
  const utilities = expandUtilities(input.utilities, theme);
  for (const utility of utilities) {
    applyUtility(mutable, utility, state, capabilities, conditions, theme);
  }
  applyAuthorStyle(mutable, input.style, "typed style");
  const compilation = finalizeStyle(
    mutable,
    theme,
    capabilities,
    environment,
    utilities,
    appliedVariants,
  );
  const lowered = lowerCompilationColors(compilation, capabilities, environment);
  return contractSuccess(
    Object.freeze({
      ...lowered,
      style: toDeclaredStyle(lowered.ir),
    }),
  );
}

function createStyleState(input: Partial<StyleState> | undefined): StyleState {
  return {
    focus: input?.focus ?? false,
    focusWithin: input?.focusWithin ?? false,
    hover: input?.hover ?? false,
    selected: input?.selected ?? false,
    active: input?.active ?? false,
    disabled: input?.disabled ?? false,
  };
}

function lowerCompilationColors(
  compilation: StyleCompilation,
  capabilities: StyleCapabilities,
  environment: StyleEnvironment,
): StyleCompilation {
  const noColor = environment.noColor === true || capabilities.colorDepth === "monochrome";
  const lower = (value: string): string => {
    if (noColor) return "default";
    return isSupportedTerminalColor(value)
      ? lowerTerminalColor(value, capabilities.colorDepth)
      : value;
  };
  const paint = Object.freeze({
    ...compilation.ir.paint,
    foreground: lower(compilation.ir.paint.foreground),
    background: lower(compilation.ir.paint.background),
    border: compilation.ir.paint.border === null ? null : lower(compilation.ir.paint.border),
  });
  return Object.freeze({
    ...compilation,
    ir: Object.freeze({ ...compilation.ir, paint }),
  });
}
