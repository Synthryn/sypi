import { type LengthValue } from "@sytui/spec";

import type {
  AuthorStyle,
  ResolvedTheme,
  StyleAttribute,
  StyleCapabilities,
  StyleCompilation,
  StyleCompileInput,
  StyleEnvironment,
  StylePredicate,
  StyleGlyphProfile,
  StyleRecipe,
  StyleState,
  StyleVariant,
  StyleCompoundVariant,
} from "./style.ts";
import {
  StyleInputError,
  cloneLength,
  invalid,
  isSupportedTerminalColor,
  limit,
  unavailable,
  validateAuthorStyle,
  validateBound,
  validateIdentifier,
  validateThemeTokenReference,
  validateUtilityToken,
} from "./style-validation.ts";

const MAX_UTILITY_COUNT = 256;
const MAX_ALIAS_DEPTH = 32;

export interface MutableStyle {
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

export function createMutableStyle(): MutableStyle {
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

export function applyAuthorStyle(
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

export function applyVariants(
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

export function resolveRecipe(
  input: StyleCompileInput,
  theme: ResolvedTheme,
): StyleRecipe | undefined {
  if (input.themeRecipe !== undefined) return input.themeRecipe;
  if (typeof input.recipe === "string") {
    const recipe = Object.hasOwn(theme.recipes, input.recipe)
      ? theme.recipes[input.recipe]
      : undefined;
    if (recipe === undefined) invalid("a declared theme recipe", input.recipe);
    return recipe;
  }
  return undefined;
}

export function expandUtilities(
  utilities: string | readonly string[] | undefined,
  theme: ResolvedTheme,
): readonly string[] {
  if (utilities === undefined) return Object.freeze([]);
  const values = typeof utilities === "string" ? utilities.split(/\s+/u) : [...utilities];
  const expanded: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") invalid("a string utility token", String(value));
    for (const token of value.split(/\s+/u)) {
      if (token === "") continue;
      expandUtility(token, theme.utilityAliases, [], expanded);
      if (expanded.length > MAX_UTILITY_COUNT) limit("utility count", expanded.length);
    }
  }
  // Expansion is a canonical admission boundary. Validate every leaf before
  // any state or capability predicate can skip its application.
  for (const token of expanded) validateExpandedUtility(token, theme);
  return Object.freeze(expanded);
}

function validateExpandedUtility(token: string, theme: ResolvedTheme): void {
  const parsed = splitUtility(token);
  validateUtilityVariantPrefixes(parsed.prefixes);
  validateUtility(parsed.utility, theme);
}

function expandUtility(
  token: string,
  aliases: Readonly<Record<string, string>>,
  stack: readonly string[],
  output: string[],
): void {
  validateUtilityToken(token);
  const parsed = splitUtility(token);
  const alias = Object.hasOwn(aliases, parsed.utility) ? aliases[parsed.utility] : undefined;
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
  if (aliasParts.length === 0) invalid("a non-empty utility alias expansion", parsed.utility);
  if (aliasParts.length > MAX_UTILITY_COUNT) limit("utility alias expansion", aliasParts.length);
  for (const aliasPart of aliasParts) {
    const prefixed =
      parsed.prefixes.length === 0 ? aliasPart : `${parsed.prefixes.join(":")}:${aliasPart}`;
    expandUtility(prefixed, aliases, [...stack, parsed.utility], output);
  }
}

export function applyUtility(
  target: MutableStyle,
  token: string,
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
  theme: ResolvedTheme,
): void {
  // Keep direct callers on the same bounded boundary as canonical expansion.
  validateUtilityToken(token);
  const parsed = splitUtility(token);
  validateUtility(parsed.utility, theme);
  if (!matchesUtilityVariants(parsed.prefixes, state, capabilities, conditions)) return;
  const utility = parsed.utility;
  if (applyLayoutUtility(target, utility)) return;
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
  const foreground = utilityValue(utility, "fg") ?? utilityValue(utility, "text");
  if (foreground !== undefined) {
    target.paint.foreground = foreground;
    return;
  }
  const background = utilityValue(utility, "bg");
  if (background !== undefined) {
    target.paint.background = background;
    return;
  }
  const border = utilityValue(utility, "border");
  if (border !== undefined) {
    target.paint.border = border;
    return;
  }
  invalid("a recognized SyTUI utility", utility);
}

/** Validate the utility body before state predicates can skip its application. */
function validateUtility(utility: string, theme: ResolvedTheme): void {
  if (utility === "row" || utility === "col" || utility === "grow") return;
  const gap = utilityValue(utility, "gap");
  if (gap !== undefined) {
    boundedUtilityNumber(gap, "gap");
    return;
  }
  const padding = utilityValue(utility, "p");
  if (padding !== undefined) {
    boundedUtilityNumber(padding, "padding");
    return;
  }
  const width = utilityValue(utility, "w");
  if (width !== undefined) {
    boundedUtilityNumber(width, "width");
    return;
  }
  const height = utilityValue(utility, "h");
  if (height !== undefined) {
    boundedUtilityNumber(height, "height");
    return;
  }
  const minimumWidth = utilityValue(utility, "min-w");
  if (minimumWidth !== undefined) {
    boundedUtilityNumber(minimumWidth, "minimum width");
    return;
  }
  const minimumHeight = utilityValue(utility, "min-h");
  if (minimumHeight !== undefined) {
    boundedUtilityNumber(minimumHeight, "minimum height");
    return;
  }
  const overflow = utilityValue(utility, "overflow");
  if (overflow !== undefined) {
    if (overflow !== "clip" && overflow !== "scroll" && overflow !== "visible") {
      invalid("clip, scroll, or visible overflow", overflow);
    }
    return;
  }
  if (
    utility === "bold" ||
    utility === "dim" ||
    utility === "inverse" ||
    utility === "italic" ||
    utility === "underline" ||
    utility === "truncate" ||
    utility === "disabled"
  ) {
    return;
  }
  const foreground = utilityValue(utility, "fg") ?? utilityValue(utility, "text");
  if (foreground !== undefined) {
    validateThemeColorToken(theme, foreground);
    return;
  }
  const background = utilityValue(utility, "bg");
  if (background !== undefined) {
    validateThemeColorToken(theme, background);
    return;
  }
  const border = utilityValue(utility, "border");
  if (border !== undefined) {
    validateThemeColorToken(theme, border);
    return;
  }
  invalid("a recognized SyTUI utility", utility);
}

function validateThemeColorToken(theme: ResolvedTheme, token: string): void {
  let current = token;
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
    if (Object.hasOwn(theme.tokenAliases, current)) {
      const alias = theme.tokenAliases[current];
      if (alias === undefined) invalid("a declared theme color token", current);
      validateThemeTokenReference(alias, "theme token alias target");
      if (isSupportedTerminalColor(alias)) return;
      current = alias;
      continue;
    }
    if (Object.hasOwn(theme.tokens, current) || isSupportedTerminalColor(current)) return;
    invalid("a declared theme color token", current);
  }
  throw new StyleInputError(
    "SYTUI_BOUNDARY_CYCLE",
    "a bounded theme token alias graph",
    token,
    "shorten the token alias chain and retry",
  );
}

function applyLayoutUtility(target: MutableStyle, utility: string): boolean {
  if (utility === "row" || utility === "col") {
    target.layout.direction = utility === "row" ? "row" : "column";
    return true;
  }
  if (utility === "grow") {
    target.grow = true;
    return true;
  }
  const gap = utilityValue(utility, "gap");
  if (gap !== undefined) {
    target.layout.gap = boundedUtilityNumber(gap, "gap");
    return true;
  }
  const padding = utilityValue(utility, "p");
  if (padding !== undefined) {
    target.layout.padding = boundedUtilityNumber(padding, "padding");
    return true;
  }
  const width = utilityValue(utility, "w");
  if (width !== undefined) {
    target.layout.width = Object.freeze({
      kind: "cells",
      value: boundedUtilityNumber(width, "width"),
    });
    return true;
  }
  const height = utilityValue(utility, "h");
  if (height !== undefined) {
    target.layout.height = Object.freeze({
      kind: "cells",
      value: boundedUtilityNumber(height, "height"),
    });
    return true;
  }
  const minimumWidth = utilityValue(utility, "min-w");
  if (minimumWidth !== undefined) {
    target.layout.minWidth = boundedUtilityNumber(minimumWidth, "minimum width");
    return true;
  }
  const minimumHeight = utilityValue(utility, "min-h");
  if (minimumHeight !== undefined) {
    target.layout.minHeight = boundedUtilityNumber(minimumHeight, "minimum height");
    return true;
  }
  const overflow = utilityValue(utility, "overflow");
  if (overflow !== undefined) {
    if (overflow !== "clip" && overflow !== "scroll" && overflow !== "visible") {
      invalid("clip, scroll, or visible overflow", overflow);
    }
    target.layout.overflow = overflow;
    return true;
  }
  return false;
}

function matchesUtilityVariants(
  prefixes: readonly string[],
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
): boolean {
  validateUtilityVariantPrefixes(prefixes);

  // Evaluate state and condition predicates before checking capabilities. An
  // inactive composed utility is a fallback candidate, not a request to use
  // every capability named by its prefixes.
  if (!matchesUtilityPredicates(prefixes, state, capabilities, conditions)) return false;

  return requireUtilityCapabilities(prefixes, capabilities);
}

function validateUtilityVariantPrefixes(prefixes: readonly string[]): void {
  // Validate every prefix before evaluating predicates so a misspelled variant
  // cannot disappear behind an inactive state or condition.
  for (const prefix of prefixes) {
    const stateKey = stateVariantKey(prefix);
    if (stateKey !== undefined) {
      continue;
    }
    if (
      prefix === "mono" ||
      prefix === "ansi16" ||
      prefix === "ansi256" ||
      prefix === "truecolor"
    ) {
      continue;
    }
    if (prefix === "mouse") {
      continue;
    }
    if (prefix === "reduced-motion") {
      continue;
    }
    if (prefix.startsWith("@")) {
      continue;
    }
    invalid("a recognized utility variant", prefix);
  }
}

function matchesUtilityPredicates(
  prefixes: readonly string[],
  state: StyleState,
  capabilities: StyleCapabilities,
  conditions: ReadonlySet<string>,
): boolean {
  // Resolve state first, regardless of prefix order. A false state branch is
  // an intentional fallback and must never reach unavailable capability
  // checks that happen to appear before it in a composed class.
  for (const prefix of prefixes) {
    const stateKey = stateVariantKey(prefix);
    if (stateKey !== undefined) {
      if (!state[stateKey]) return false;
    }
  }
  for (const prefix of prefixes) {
    if (stateVariantKey(prefix) !== undefined) continue;
    if (prefix === "reduced-motion" && !capabilities.reducedMotion) return false;
    if (prefix.startsWith("@") && !conditions.has(prefix.slice(1))) return false;
  }
  return true;
}

function requireUtilityCapabilities(
  prefixes: readonly string[],
  capabilities: StyleCapabilities,
): boolean {
  let unavailableCapability: string | undefined;
  for (const prefix of prefixes) {
    if (
      prefix === "mono" ||
      prefix === "ansi16" ||
      prefix === "ansi256" ||
      prefix === "truecolor"
    ) {
      if (capabilities.colorDepth !== (prefix === "mono" ? "monochrome" : prefix)) {
        unavailableCapability ??= `the ${prefix} color capability`;
      }
      continue;
    }
    if (prefix === "mouse" && !capabilities.mouse) {
      unavailableCapability ??= "mouse capability";
    }
  }
  if (unavailableCapability !== undefined) unavailable(unavailableCapability);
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
  if (parts.some((part) => part === "" || (part.startsWith("@") && part.length === 1))) {
    invalid("non-empty utility variants", token);
  }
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

export function finalizeStyle(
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
    mutable.paint.border === null
      ? null
      : noColor
        ? "default"
        : resolveColorName(mutable.paint.border, theme, true);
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

export function resolveColorName(
  value: string,
  theme: ResolvedTheme,
  allowLiteral = false,
): string {
  if (value === "default") return value;
  if (!Object.hasOwn(theme.tokens, value) && !Object.hasOwn(theme.tokenAliases, value)) {
    if (isSupportedTerminalColor(value)) return value;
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
    const alias = Object.hasOwn(aliases, current) ? aliases[current] : undefined;
    if (alias === undefined) {
      const resolved = Object.hasOwn(theme.tokens, current) ? theme.tokens[current] : undefined;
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
