import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
  type DeclaredStyle,
  type InteractionStyle,
  type LayoutStyle,
  type LengthValue,
  type PaintStyle,
} from "@sytui/spec";

const MAX_UTILITY_COUNT = 256;
const MAX_UTILITY_LENGTH = 128;
const MAX_ALIAS_DEPTH = 32;
const MAX_CACHE_ENTRIES = 1024;
const MAX_STYLE_VALUE = 32_768;
const MAX_TOKEN_COUNT = 256;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const UTILITY_NAME_PATTERN = /^[A-Za-z0-9@._/+:-]{1,128}$/u;
const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;

export type StyleAttribute = (typeof STYLE_ATTRIBUTES)[number];
export type ThemeMode = "adaptive" | "dark" | "light";
export type ColorDepth = "monochrome" | "ansi16" | "ansi256" | "truecolor";
export type StyleGlyphProfile = "unicode" | "ascii";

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
      const key = JSON.stringify(input);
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
  const state: StyleState = {
    focus: input.state?.focus ?? false,
    focusWithin: input.state?.focusWithin ?? false,
    selected: input.state?.selected ?? false,
    active: input.state?.active ?? false,
    disabled: input.state?.disabled ?? false,
  };
  const capabilities: StyleCapabilities = {
    colorDepth:
      environment.noColor === true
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
  return contractSuccess(compilation);
}

interface MutableStyle {
  readonly layout: {
    direction: "column" | "row";
    width: LengthValue;
    height: LengthValue;
    gap: number;
    padding: number;
    overflow: "clip" | "scroll" | "visible";
    minWidth: number | null;
    minHeight: number | null;
  };
  readonly paint: {
    foreground: string;
    background: string;
    emphasis: StyleAttribute[];
    border: string | null;
    truncate: boolean;
  };
  readonly interaction: {
    disabled: boolean;
    focusable: boolean;
    pointerEvents: "auto" | "none";
  };
  glyphProfile: StyleGlyphProfile;
  grow: boolean;
}

function createMutableStyle(): MutableStyle {
  return {
    layout: {
      direction: "column",
      width: Object.freeze({ kind: "auto" }),
      height: Object.freeze({ kind: "auto" }),
      gap: 0,
      padding: 0,
      overflow: "visible",
      minWidth: null,
      minHeight: null,
    },
    paint: {
      foreground: "default",
      background: "default",
      emphasis: [],
      border: null,
      truncate: false,
    },
    interaction: {
      disabled: false,
      focusable: false,
      pointerEvents: "auto",
    },
    glyphProfile: "unicode",
    grow: false,
  };
}

function applyAuthorStyle(
  target: MutableStyle,
  patch: AuthorStyle | undefined,
  label: string,
): void {
  if (patch === undefined) return;
  validateAuthorStyle(patch, label);
  if (patch.layout !== undefined) {
    const layout = patch.layout;
    if (layout.direction !== undefined) target.layout.direction = layout.direction;
    if (layout.width !== undefined) target.layout.width = cloneLength(layout.width);
    if (layout.height !== undefined) target.layout.height = cloneLength(layout.height);
    if (layout.gap !== undefined) target.layout.gap = layout.gap;
    if (layout.padding !== undefined) target.layout.padding = layout.padding;
    if (layout.overflow !== undefined) target.layout.overflow = layout.overflow;
    if (layout.minWidth !== undefined) target.layout.minWidth = layout.minWidth;
    if (layout.minHeight !== undefined) target.layout.minHeight = layout.minHeight;
  }
  if (patch.paint !== undefined) {
    const paint = patch.paint;
    if (paint.foreground !== undefined) target.paint.foreground = paint.foreground;
    if (paint.background !== undefined) target.paint.background = paint.background;
    if (paint.emphasis !== undefined) target.paint.emphasis = [...paint.emphasis];
    if (paint.border !== undefined) target.paint.border = paint.border;
    if (paint.truncate !== undefined) {
      target.paint.truncate = paint.truncate;
      if (paint.truncate) target.layout.overflow = "clip";
    }
  }
  if (patch.interaction !== undefined) {
    const interaction = patch.interaction;
    if (interaction.disabled !== undefined) target.interaction.disabled = interaction.disabled;
    if (interaction.focusable !== undefined) target.interaction.focusable = interaction.focusable;
    if (interaction.pointerEvents !== undefined) {
      target.interaction.pointerEvents = interaction.pointerEvents;
    }
  }
  if (patch.glyphProfile !== undefined) target.glyphProfile = patch.glyphProfile;
}

function applyVariants(
  target: MutableStyle,
  variants: readonly StyleVariant[] | readonly StyleCompoundVariant[],
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
  applied: string[],
): void {
  for (const [index, variant] of variants.entries()) {
    if (!predicateMatches(variant.when, state, capabilities, conditions)) continue;
    applyAuthorStyle(target, variant.style, `variant ${index}`);
    applied.push(variant.name ?? String(index));
  }
}

function predicateMatches(
  predicate: StylePredicate,
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
): boolean {
  for (const key of ["focus", "focusWithin", "selected", "active", "disabled"] as const) {
    const expected = predicate.state?.[key];
    if (expected !== undefined && state[key] !== expected) return false;
  }
  for (const key of ["colorDepth", "mouse", "reducedMotion"] as const) {
    const expected = predicate.capabilities?.[key];
    if (expected !== undefined && capabilities[key] !== expected) return false;
  }
  return (predicate.conditions ?? []).every((condition) => conditions.has(condition));
}

function resolveRecipe(input: StyleCompileInput, theme: ResolvedTheme): StyleRecipe | undefined {
  if (input.themeRecipe !== undefined) return input.themeRecipe;
  if (typeof input.recipe === "string") {
    const recipe = theme.recipes[input.recipe];
    if (recipe === undefined) invalid("a declared theme recipe", input.recipe);
    return recipe;
  }
  return undefined;
}

function expandUtilities(
  utilities: string | readonly string[] | undefined,
  theme: ResolvedTheme,
): readonly string[] {
  if (utilities === undefined) return Object.freeze([]);
  const values = typeof utilities === "string" ? utilities.split(/\s+/u) : [...utilities];
  const expanded: string[] = [];
  for (const value of values) {
    if (value === "") continue;
    expandUtility(value, theme.utilityAliases, [], expanded);
    if (expanded.length > MAX_UTILITY_COUNT) limit("utility count", expanded.length);
  }
  return Object.freeze(expanded);
}

function expandUtility(
  token: string,
  aliases: Readonly<Record<string, string>>,
  stack: readonly string[],
  output: string[],
): void {
  validateUtilityToken(token);
  const parsed = splitUtility(token);
  const alias = aliases[parsed.utility];
  if (alias === undefined) {
    output.push(token);
    if (output.length > MAX_UTILITY_COUNT) limit("utility alias expansion", output.length);
    return;
  }
  if (stack.length >= MAX_ALIAS_DEPTH || stack.includes(parsed.utility)) {
    throw new StyleInputError(
      "SYTUI_BOUNDARY_CYCLE",
      "an acyclic utility alias graph",
      parsed.utility,
      "remove the alias cycle and retry",
    );
  }
  const aliasParts = alias.split(/\s+/u).filter((part) => part !== "");
  if (aliasParts.length > MAX_UTILITY_COUNT) limit("utility alias expansion", aliasParts.length);
  for (const aliasPart of aliasParts) {
    const prefixed =
      parsed.prefixes.length === 0 ? aliasPart : `${parsed.prefixes.join(":")}:${aliasPart}`;
    expandUtility(prefixed, aliases, [...stack, parsed.utility], output);
  }
}

function applyUtility(
  target: MutableStyle,
  token: string,
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
  theme: ResolvedTheme,
): void {
  const parsed = splitUtility(token);
  if (!matchesUtilityVariants(parsed.prefixes, state, capabilities, conditions)) return;
  const utility = parsed.utility;
  if (utility === "row" || utility === "col") {
    target.layout.direction = utility === "row" ? "row" : "column";
    return;
  }
  if (utility === "grow") {
    target.grow = true;
    return;
  }
  const gap = utilityValue(utility, "gap");
  if (gap !== undefined) {
    target.layout.gap = boundedUtilityNumber(gap, "gap");
    return;
  }
  const padding = utilityValue(utility, "p");
  if (padding !== undefined) {
    target.layout.padding = boundedUtilityNumber(padding, "padding");
    return;
  }
  const width = utilityValue(utility, "w");
  if (width !== undefined) {
    target.layout.width = Object.freeze({
      kind: "cells",
      value: boundedUtilityNumber(width, "width"),
    });
    return;
  }
  const minimumWidth = utilityValue(utility, "min-w");
  if (minimumWidth !== undefined) {
    target.layout.minWidth = boundedUtilityNumber(minimumWidth, "minimum width");
    return;
  }
  if (
    utility === "bold" ||
    utility === "dim" ||
    utility === "inverse" ||
    utility === "italic" ||
    utility === "underline"
  ) {
    addAttribute(target.paint.emphasis, utility);
    return;
  }
  if (utility === "truncate") {
    target.paint.truncate = true;
    target.layout.overflow = "clip";
    return;
  }
  if (utility === "disabled") {
    target.interaction.disabled = true;
    return;
  }
  const foreground = utilityValue(utility, "fg");
  if (foreground !== undefined) {
    if (theme.tokens[foreground] === undefined && theme.tokenAliases[foreground] === undefined) {
      invalid("a declared theme color token", foreground);
    }
    target.paint.foreground = foreground;
    return;
  }
  const background = utilityValue(utility, "bg");
  if (background !== undefined) {
    if (theme.tokens[background] === undefined && theme.tokenAliases[background] === undefined) {
      invalid("a declared theme color token", background);
    }
    target.paint.background = background;
    return;
  }
  const border = utilityValue(utility, "border");
  if (border !== undefined) {
    if (theme.tokens[border] === undefined && theme.tokenAliases[border] === undefined) {
      invalid("a declared theme color token", border);
    }
    target.paint.border = border;
    return;
  }
  invalid("a recognized SyTUI utility", utility);
}

function matchesUtilityVariants(
  prefixes: readonly string[],
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
): boolean {
  for (const prefix of prefixes) {
    const stateKey = stateVariantKey(prefix);
    if (stateKey !== undefined) {
      if (!state[stateKey]) return false;
      continue;
    }
    if (
      prefix === "mono" ||
      prefix === "ansi16" ||
      prefix === "ansi256" ||
      prefix === "truecolor"
    ) {
      if (capabilities.colorDepth !== (prefix === "mono" ? "monochrome" : prefix)) {
        unavailable(`the ${prefix} color capability`);
      }
      continue;
    }
    if (prefix === "mouse") {
      if (!capabilities.mouse) unavailable("mouse capability");
      continue;
    }
    if (prefix === "reduced-motion") {
      if (!capabilities.reducedMotion) return false;
      continue;
    }
    if (prefix.startsWith("@")) {
      if (!conditions.has(prefix.slice(1))) return false;
      continue;
    }
    invalid("a recognized utility variant", prefix);
  }
  return true;
}

function stateVariantKey(prefix: string): keyof StyleState | undefined {
  switch (prefix) {
    case "focus":
      return "focus";
    case "focus-within":
      return "focusWithin";
    case "selected":
      return "selected";
    case "active":
      return "active";
    case "disabled":
      return "disabled";
    default:
      return undefined;
  }
}

function splitUtility(token: string): {
  readonly prefixes: readonly string[];
  readonly utility: string;
} {
  const parts = token.split(":");
  const utility = parts.pop();
  if (utility === undefined || utility === "") invalid("a utility name after variants", token);
  if (parts.some((part) => part === "")) invalid("non-empty utility variants", token);
  return Object.freeze({ prefixes: Object.freeze(parts), utility });
}

function utilityValue(utility: string, prefix: string): string | undefined {
  const marker = `${prefix}-`;
  return utility.startsWith(marker) ? utility.slice(marker.length) : undefined;
}

function boundedUtilityNumber(value: string, label: string): number {
  if (!/^\d+$/u.test(value)) invalid(`a non-negative integer ${label}`, value);
  const number = Number(value);
  validateBound(number, label);
  return number;
}

function addAttribute(attributes: StyleAttribute[], attribute: StyleAttribute): void {
  if (!attributes.includes(attribute)) attributes.push(attribute);
}

function finalizeStyle(
  mutable: MutableStyle,
  theme: ResolvedTheme,
  capabilities: StyleCapabilities,
  environment: StyleEnvironment,
  utilities: readonly string[],
  appliedVariants: readonly string[],
): StyleCompilation {
  if (mutable.grow) {
    if (mutable.layout.direction === "row" && mutable.layout.width.kind === "auto") {
      mutable.layout.width = Object.freeze({ kind: "fraction", weight: 1 });
    }
    if (mutable.layout.direction === "column" && mutable.layout.height.kind === "auto") {
      mutable.layout.height = Object.freeze({ kind: "fraction", weight: 1 });
    }
  }
  const noColor = environment.noColor === true || capabilities.colorDepth === "monochrome";
  const foreground = noColor ? "default" : resolveColorName(mutable.paint.foreground, theme, true);
  const background = noColor ? "default" : resolveColorName(mutable.paint.background, theme, true);
  const border =
    mutable.paint.border === null ? null : resolveColorName(mutable.paint.border, theme, true);
  const interaction = Object.freeze({
    disabled: mutable.interaction.disabled,
    focusable: mutable.interaction.focusable,
    pointerEvents: mutable.interaction.disabled ? "none" : mutable.interaction.pointerEvents,
  });
  const layout = Object.freeze({
    direction: mutable.layout.direction,
    width: cloneLength(mutable.layout.width),
    height: cloneLength(mutable.layout.height),
    gap: mutable.layout.gap,
    padding: mutable.layout.padding,
    overflow: mutable.layout.overflow,
    minWidth: mutable.layout.minWidth,
    minHeight: mutable.layout.minHeight,
  });
  const paint = Object.freeze({
    foreground,
    background,
    emphasis: Object.freeze([...mutable.paint.emphasis]),
    border,
    truncate: mutable.paint.truncate,
  });
  const ir = Object.freeze({
    spec: Object.freeze({ contractId: "DeclaredStyleIR" as const, revision: "0.1" as const }),
    layout,
    paint,
    interaction,
    glyphProfile: environment.ascii === true ? "ascii" : mutable.glyphProfile,
  });
  const style = Object.freeze({
    layout: Object.freeze({
      direction: layout.direction,
      width: layout.width,
      height: layout.height,
      gap: layout.gap,
      padding: layout.padding,
      overflow: layout.overflow,
    }),
    paint: Object.freeze({
      foreground,
      background,
      emphasis: paint.emphasis,
    }),
    interaction,
  });
  const glyphs = Object.freeze(
    Object.fromEntries(
      Object.entries(theme.glyphs).map(([name, glyph]) => [
        name,
        environment.ascii === true || theme.ascii ? glyph.ascii : glyph.unicode,
      ]),
    ) as Record<string, string>,
  );
  return Object.freeze({
    ir,
    style,
    glyphs,
    utilities: Object.freeze([...utilities]),
    appliedVariants: Object.freeze([...appliedVariants]),
  });
}

function resolveColorName(value: string, theme: ResolvedTheme, allowLiteral = false): string {
  if (value === "default") return value;
  if (theme.tokens[value] === undefined && theme.tokenAliases[value] === undefined) {
    if (allowLiteral) {
      validateIdentifier(value, "theme color value");
      return value;
    }
    invalid("a declared theme color token", value);
  }
  const aliases = theme.tokenAliases;
  let current = value;
  const visited = new Set<string>();
  for (let depth = 0; depth < MAX_ALIAS_DEPTH; depth += 1) {
    if (visited.has(current)) {
      throw new StyleInputError(
        "SYTUI_BOUNDARY_CYCLE",
        "an acyclic theme token alias graph",
        current,
        "remove the token alias cycle and retry",
      );
    }
    visited.add(current);
    const alias = aliases[current];
    if (alias === undefined) {
      const resolved = theme.tokens[current];
      if (resolved === undefined) {
        if (allowLiteral) {
          validateIdentifier(current, "theme color value");
          return current;
        }
        invalid("a declared theme color token", current);
      }
      validateIdentifier(resolved, "theme color value");
      return resolved;
    }
    validateIdentifier(alias, "theme token alias");
    current = alias;
  }
  throw new StyleInputError(
    "SYTUI_BOUNDARY_CYCLE",
    "a bounded theme token alias graph",
    value,
    "shorten the token alias chain and retry",
  );
}

function validateCompileInput(input: StyleCompileInput): void {
  if (input === null || typeof input !== "object")
    invalid("a style compile input object", "non-object");
  const utilities = input.utilities;
  if (typeof utilities === "string" && utilities.length > MAX_UTILITY_COUNT * MAX_UTILITY_LENGTH) {
    limit("utility source length", utilities.length);
  }
  if (Array.isArray(utilities) && utilities.length > MAX_UTILITY_COUNT) {
    limit("utility count", utilities.length);
  }
  if ((input.conditions ?? []).length > MAX_TOKEN_COUNT)
    limit("style condition count", (input.conditions ?? []).length);
  for (const condition of input.conditions ?? []) validateIdentifier(condition, "style condition");
}

function validateAuthorStyle(style: AuthorStyle, label: string): void {
  if (style.layout !== undefined) {
    const layout = style.layout;
    if (layout.gap !== undefined) validateBound(layout.gap, `${label} gap`);
    if (layout.padding !== undefined) validateBound(layout.padding, `${label} padding`);
    if (layout.minWidth !== undefined) validateBound(layout.minWidth, `${label} minWidth`);
    if (layout.minHeight !== undefined) validateBound(layout.minHeight, `${label} minHeight`);
    if (layout.width !== undefined) validateLength(layout.width, `${label} width`);
    if (layout.height !== undefined) validateLength(layout.height, `${label} height`);
  }
  if (style.paint !== undefined) {
    const paint = style.paint;
    if (paint.foreground !== undefined) validateIdentifier(paint.foreground, `${label} foreground`);
    if (paint.background !== undefined) validateIdentifier(paint.background, `${label} background`);
    if (paint.border !== undefined) validateIdentifier(paint.border, `${label} border`);
    if (paint.emphasis !== undefined) validateAttributes(paint.emphasis, label);
  }
}

function validateEnvironment(environment: StyleEnvironment): void {
  if (environment.colorDepth !== undefined) validateColorDepth(environment.colorDepth);
  if (
    environment.colorScheme !== undefined &&
    environment.colorScheme !== "dark" &&
    environment.colorScheme !== "light"
  ) {
    invalid("a supported terminal color scheme", environment.colorScheme);
  }
  if (environment.mouse !== undefined && typeof environment.mouse !== "boolean") {
    invalid("a boolean mouse environment value", "invalid");
  }
  if (environment.reducedMotion !== undefined && typeof environment.reducedMotion !== "boolean") {
    invalid("a boolean reduced-motion environment value", "invalid");
  }
  if (environment.noColor !== undefined && typeof environment.noColor !== "boolean") {
    invalid("a boolean NO_COLOR environment value", "invalid");
  }
  if (environment.ascii !== undefined && typeof environment.ascii !== "boolean") {
    invalid("a boolean ASCII environment value", "invalid");
  }
}

function validateTheme(theme: StyleTheme): void {
  validateIdentifier(theme.id, "theme ID");
  validateColorDepth(theme.colorDepth);
  for (const [name, value] of Object.entries(theme.tokens)) {
    validateIdentifier(name, "theme token name");
    validateIdentifier(value, "theme color value");
  }
  for (const [name, value] of Object.entries(theme.tokenAliases ?? {})) {
    validateIdentifier(name, "theme token alias");
    validateIdentifier(value, "theme token alias target");
  }
  for (const [name, value] of Object.entries(theme.utilityAliases ?? {})) {
    validateIdentifier(name, "utility alias name");
    if (value.length > MAX_UTILITY_COUNT * MAX_UTILITY_LENGTH) {
      limit("utility alias length", value.length);
    }
  }
  for (const [name, glyph] of Object.entries(theme.glyphs)) validateGlyph(glyph, name);
}

function validateGlyph(glyph: ThemeGlyph, name: string): void {
  if (glyph.unicode.length === 0 || glyph.ascii.length === 0) invalid("a non-empty glyph", name);
  if (containsTerminalControl(glyph.unicode) || containsTerminalControl(glyph.ascii)) {
    invalid("a glyph without terminal control characters", name);
  }
  if (glyph.unicode.length > MAX_UTILITY_LENGTH || glyph.ascii.length > MAX_UTILITY_LENGTH) {
    limit("glyph length", name.length);
  }
}

function containsTerminalControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function validateAttributes(attributes: readonly StyleAttribute[], label: string): void {
  if (attributes.length > STYLE_ATTRIBUTES.length)
    limit(`${label} emphasis count`, attributes.length);
  const unique = new Set<string>();
  for (const attribute of attributes) {
    if (!STYLE_ATTRIBUTES.includes(attribute)) invalid("a known style attribute", attribute);
    if (unique.has(attribute)) invalid("unique style attributes", attribute);
    unique.add(attribute);
  }
}

function validateCapabilities(capabilities: StyleCapabilities): void {
  validateColorDepth(capabilities.colorDepth);
  if (typeof capabilities.mouse !== "boolean") invalid("a boolean mouse capability", "invalid");
  if (typeof capabilities.reducedMotion !== "boolean") {
    invalid("a boolean reduced-motion capability", "invalid");
  }
}

function validateColorDepth(value: string): void {
  if (
    value !== "monochrome" &&
    value !== "ansi16" &&
    value !== "ansi256" &&
    value !== "truecolor"
  ) {
    invalid("a supported terminal color depth", value);
  }
}

function validateLength(value: LengthValue, label: string): void {
  if (value.kind === "auto") return;
  if (value.kind === "cells") {
    validateBound(value.value, `${label} cells`);
    return;
  }
  if (value.kind === "percent") {
    if (
      !Number.isSafeInteger(value.basisPoints) ||
      value.basisPoints < 0 ||
      value.basisPoints > 100_000
    ) {
      unsafe(label, value.basisPoints);
    }
    return;
  }
  if (value.kind === "fraction") {
    if (!Number.isSafeInteger(value.weight) || value.weight < 1 || value.weight > 1_000_000) {
      unsafe(label, value.weight);
    }
    return;
  }
  invalid("a supported style length", label);
}

function cloneLength(value: LengthValue): LengthValue {
  if (value.kind === "auto") return Object.freeze({ kind: "auto" });
  if (value.kind === "cells") return Object.freeze({ kind: "cells", value: value.value });
  if (value.kind === "percent")
    return Object.freeze({ kind: "percent", basisPoints: value.basisPoints });
  return Object.freeze({ kind: "fraction", weight: value.weight });
}

function validateUtilityToken(token: string): void {
  if (
    token.length === 0 ||
    token.length > MAX_UTILITY_LENGTH ||
    !UTILITY_NAME_PATTERN.test(token)
  ) {
    invalid("a bounded utility token", token);
  }
}

function validateIdentifier(value: string, label: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
}

function validateBound(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_STYLE_VALUE) limit(label, value);
}

type StyleFailureCode =
  | "SYTUI_BOUNDARY_CYCLE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER"
  | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE";

class StyleInputError extends Error {
  readonly code: StyleFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: StyleFailureCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "StyleInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

function invalid(expected: string, received: string): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    expected,
    received,
    "repair the style value and retry",
  );
}

function unsafe(label: string, received: number): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_UNSAFE_NUMBER",
    `${label} as a bounded safe integer`,
    `${label}=${String(received)}`,
    "replace the value with a bounded terminal-cell measurement",
  );
}

function limit(label: string, received: number): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the SyTUI style limit`,
    `${label}=${String(received)}`,
    "reduce the style input or configured cache limit and retry",
  );
}

function unavailable(feature: string): never {
  throw new StyleInputError(
    "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    feature,
    "unsupported",
    "remove the required capability variant or select a supported terminal profile",
  );
}

function styleFailure(cause: unknown): ContractResult<never> {
  if (cause instanceof StyleInputError) {
    return contractFailure({
      code: cause.code,
      class:
        cause.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
          ? "resource-limit"
          : cause.code === "SYTUI_REQUIRED_FEATURE_UNAVAILABLE"
            ? "unavailable-capability"
            : "invalid-input",
      operation: "boundary.parse",
      expected: [cause.expected],
      received: [cause.received],
      remedy: cause.remedy,
      context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
    });
  }
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a valid immutable style compilation"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the complete style input and retry",
    context: contractErrorContext({ contractId: "sytui.core", contractRevision: "0.2" }),
  });
}
