import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  type ContractResult,
  type LengthValue,
} from "@sytui/spec";

import type {
  AuthorStyle,
  StyleCapabilities,
  StyleCompileInput,
  StyleEnvironment,
  StyleTheme,
  StyleAttribute,
  StyleState,
  ThemeGlyph,
} from "./style.ts";

const MAX_UTILITY_COUNT = 256;
const MAX_UTILITY_LENGTH = 128;
const MAX_STYLE_VALUE = 32_768;
const MAX_TOKEN_COUNT = 256;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const UTILITY_NAME_PATTERN = /^[A-Za-z0-9@._/+:-]{1,128}$/u;
const ANSI16_COLOR_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "bright-black",
  "bright-red",
  "bright-green",
  "bright-yellow",
  "bright-blue",
  "bright-magenta",
  "bright-cyan",
  "bright-white",
] as const;
const ANSI16_COLOR_NAME_SET = new Set<string>(ANSI16_COLOR_NAMES);
const COLOR_LITERAL_PREFIXES = [
  "ansi16:",
  "ansi16-",
  "ansi256:",
  "ansi256-",
  "truecolor:",
  "truecolor-",
  "rgb:",
  "rgb-",
] as const;
export const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;

export type Ansi16ColorName = (typeof ANSI16_COLOR_NAMES)[number];

export type ParsedTerminalColor =
  | Readonly<{ readonly kind: "default" }>
  | Readonly<{ readonly kind: "ansi16"; readonly name: Ansi16ColorName }>
  | Readonly<{ readonly kind: "ansi256"; readonly index: number }>
  | Readonly<{
      readonly kind: "truecolor";
      readonly red: number;
      readonly green: number;
      readonly blue: number;
    }>;

export function validateCompileInput(input: StyleCompileInput): void {
  if (input === null || typeof input !== "object")
    invalid("a style compile input object", "non-object");
  const utilities = input.utilities;
  if (typeof utilities === "string" && utilities.length > MAX_UTILITY_COUNT * MAX_UTILITY_LENGTH) {
    limit("utility source length", utilities.length);
  }
  if (Array.isArray(utilities) && utilities.length > MAX_UTILITY_COUNT) {
    limit("utility count", utilities.length);
  }
  const conditions = input.conditions;
  if (conditions !== undefined && !isStringArray(conditions)) {
    invalid("a style condition array", "non-array");
  }
  if (conditions !== undefined && conditions.length > MAX_TOKEN_COUNT) {
    limit("style condition count", conditions.length);
  }
  for (const condition of conditions ?? []) validateIdentifier(condition, "style condition");
  if (input.state !== undefined) validateState(input.state);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string");
}

export function validateState(state: Partial<StyleState>): void {
  for (const key of ["focus", "focusWithin", "hover", "selected", "active", "disabled"] as const) {
    const value = state[key];
    if (value !== undefined && typeof value !== "boolean") {
      invalid(`a boolean ${key} state value`, "invalid");
    }
  }
}

export function validateAuthorStyle(style: AuthorStyle, label: string): void {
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
    if (paint.foreground !== undefined)
      validateColorReference(paint.foreground, `${label} foreground`);
    if (paint.background !== undefined)
      validateColorReference(paint.background, `${label} background`);
    if (paint.border !== undefined) validateColorReference(paint.border, `${label} border`);
    if (paint.emphasis !== undefined) validateAttributes(paint.emphasis, label);
  }
}

export function validateEnvironment(environment: StyleEnvironment): void {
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

export function validateTheme(theme: StyleTheme): void {
  validateIdentifier(theme.id, "theme ID");
  validateThemeMode(theme.mode);
  validateColorDepth(theme.colorDepth);
  if (Object.keys(theme.tokens).length > MAX_TOKEN_COUNT) {
    limit("theme token count", Object.keys(theme.tokens).length);
  }
  for (const [name, value] of Object.entries(theme.tokens)) {
    validateThemeTokenName(name, "theme token name");
    validateColorReference(value, "theme color value");
  }
  if (Object.keys(theme.tokenAliases ?? {}).length > MAX_TOKEN_COUNT) {
    limit("theme token alias count", Object.keys(theme.tokenAliases ?? {}).length);
  }
  for (const [name, value] of Object.entries(theme.tokenAliases ?? {})) {
    validateThemeTokenName(name, "theme token alias");
    validateThemeTokenReference(value, "theme token alias target");
  }
  if (Object.keys(theme.utilityAliases ?? {}).length > MAX_UTILITY_COUNT) {
    limit("utility alias count", Object.keys(theme.utilityAliases ?? {}).length);
  }
  for (const [name, value] of Object.entries(theme.utilityAliases ?? {})) {
    validateUtilityAliasName(name);
    if (typeof value !== "string") {
      invalid("a utility alias expansion string", `${name}=${String(value)}`);
    }
    if (value.length > MAX_UTILITY_COUNT * MAX_UTILITY_LENGTH) {
      limit("utility alias length", value.length);
    }
    validateUtilityAliasValue(name, value);
  }
  if (Object.keys(theme.glyphs).length > MAX_TOKEN_COUNT) {
    limit("theme glyph count", Object.keys(theme.glyphs).length);
  }
  for (const [name, glyph] of Object.entries(theme.glyphs)) validateGlyph(glyph, name);
  for (const branch of Object.values(theme.branches ?? {})) {
    const branchTokens = Object.keys(branch?.tokens ?? {});
    const branchGlyphs = Object.keys(branch?.glyphs ?? {});
    if (branchTokens.length > MAX_TOKEN_COUNT) {
      limit("theme branch token count", branchTokens.length);
    }
    if (branchGlyphs.length > MAX_TOKEN_COUNT) {
      limit("theme branch glyph count", branchGlyphs.length);
    }
    for (const [name, glyph] of Object.entries(branch?.glyphs ?? {})) {
      validateGlyph(glyph, name);
    }
  }
}

function validateThemeMode(mode: string): void {
  if (mode !== "adaptive" && mode !== "dark" && mode !== "light") {
    invalid("an adaptive, dark, or light theme mode", mode);
  }
}

export function validateGlyph(glyph: ThemeGlyph, name: string): void {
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

export function validateAttributes(attributes: readonly StyleAttribute[], label: string): void {
  if (attributes.length > STYLE_ATTRIBUTES.length)
    limit(`${label} emphasis count`, attributes.length);
  const unique = new Set<string>();
  for (const attribute of attributes) {
    if (!STYLE_ATTRIBUTES.includes(attribute)) invalid("a known style attribute", attribute);
    if (unique.has(attribute)) invalid("unique style attributes", attribute);
    unique.add(attribute);
  }
}

export function validateCapabilities(capabilities: StyleCapabilities): void {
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

export function validateLength(value: LengthValue, label: string): void {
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

export function cloneLength(value: LengthValue): LengthValue {
  if (value.kind === "auto") return Object.freeze({ kind: "auto" });
  if (value.kind === "cells") return Object.freeze({ kind: "cells", value: value.value });
  if (value.kind === "percent")
    return Object.freeze({ kind: "percent", basisPoints: value.basisPoints });
  return Object.freeze({ kind: "fraction", weight: value.weight });
}

export function validateUtilityToken(token: string): void {
  if (typeof token !== "string") invalid("a bounded utility token", String(token));
  if (
    token.length === 0 ||
    token.length > MAX_UTILITY_LENGTH ||
    !UTILITY_NAME_PATTERN.test(token)
  ) {
    invalid("a bounded utility token", token);
  }
}

/** Theme names are utility bodies, so `:` must remain reserved for variants. */
export function validateThemeTokenName(value: string, label: string): void {
  validateIdentifier(value, label);
  if (value.includes(":")) {
    invalid(`${label} without a utility variant separator`, value);
  }
}

/** Alias targets may be semantic names or the same terminal literals as tokens. */
export function validateThemeTokenReference(value: string, label: string): void {
  if (isSupportedTerminalColor(value)) return;
  validateThemeTokenName(value, label);
}

function validateUtilityAliasName(name: string): void {
  if (name.includes(":")) {
    invalid("a utility alias name without variants", name);
  }
  validateUtilityToken(name);
}

/** Validate the lexical shape and size of an alias before it enters expansion. */
function validateUtilityAliasValue(name: string, value: string): void {
  const parts = value.split(/\s+/u).filter((part) => part !== "");
  if (parts.length === 0) invalid("a non-empty utility alias expansion", name);
  if (parts.length > MAX_UTILITY_COUNT) limit("utility alias token count", parts.length);
  for (const part of parts) validateUtilityToken(part);
}

export function validateIdentifier(value: string, label: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
}

/** Validate a literal terminal colour or a semantic token reference. */
export function validateColorReference(value: string, label: string): void {
  if (typeof value !== "string") invalid("a string theme color value", `${label}=${String(value)}`);
  if (isSupportedTerminalColor(value)) return;
  if (looksLikeColorLiteral(value)) {
    invalid(
      "default, a named ANSI16 color, ansi256:<0-255>, or truecolor:<rrggbb>",
      `${label}=${value}`,
    );
  }
  validateIdentifier(value, label);
}

export function isSupportedTerminalColor(value: string): boolean {
  return parseTerminalColor(value) !== null;
}

/** Parse the identifier-safe terminal color literals used by CellFrame. */
export function parseTerminalColor(value: string): ParsedTerminalColor | null {
  if (value === "default") return Object.freeze({ kind: "default" });
  const normalized = value.toLowerCase();
  if (isAnsi16ColorName(normalized)) return Object.freeze({ kind: "ansi16", name: normalized });

  const ansi16Value = colorLiteralPayload(normalized, "ansi16");
  if (ansi16Value !== null && isAnsi16ColorName(ansi16Value)) {
    return Object.freeze({ kind: "ansi16", name: ansi16Value });
  }

  const ansi256Value = colorLiteralPayload(normalized, "ansi256");
  if (ansi256Value !== null && /^\d{1,3}$/u.test(ansi256Value)) {
    const index = Number(ansi256Value);
    if (index >= 0 && index <= 255) return Object.freeze({ kind: "ansi256", index });
  }

  const truecolorValue =
    colorLiteralPayload(normalized, "truecolor") ?? colorLiteralPayload(normalized, "rgb");
  if (truecolorValue !== null && /^[0-9a-f]{6}$/u.test(truecolorValue)) {
    return Object.freeze({
      kind: "truecolor",
      red: Number.parseInt(truecolorValue.slice(0, 2), 16),
      green: Number.parseInt(truecolorValue.slice(2, 4), 16),
      blue: Number.parseInt(truecolorValue.slice(4, 6), 16),
    });
  }
  if (/^#[0-9a-f]{6}$/u.test(normalized)) {
    return Object.freeze({
      kind: "truecolor",
      red: Number.parseInt(normalized.slice(1, 3), 16),
      green: Number.parseInt(normalized.slice(3, 5), 16),
      blue: Number.parseInt(normalized.slice(5, 7), 16),
    });
  }
  return null;
}

function isAnsi16ColorName(value: string): value is Ansi16ColorName {
  return ANSI16_COLOR_NAME_SET.has(value);
}

function colorLiteralPayload(
  value: string,
  kind: "ansi16" | "ansi256" | "truecolor" | "rgb",
): string | null {
  for (const separator of [":", "-"] as const) {
    const prefix = `${kind}${separator}`;
    if (value.startsWith(prefix)) return value.slice(prefix.length);
  }
  return null;
}

function looksLikeColorLiteral(value: string): boolean {
  const normalized = value.toLowerCase();
  return (
    normalized.startsWith("#") ||
    COLOR_LITERAL_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
}

export function validateBound(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_STYLE_VALUE) limit(label, value);
}

export type StyleFailureCode =
  | "SYTUI_BOUNDARY_CYCLE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER"
  | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE";

export class StyleInputError extends Error {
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

export function invalid(expected: string, received: string): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    expected,
    received,
    "repair the style value and retry",
  );
}

export function unsafe(label: string, received: number): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_UNSAFE_NUMBER",
    `${label} as a bounded safe integer`,
    `${label}=${String(received)}`,
    "replace the value with a bounded terminal-cell measurement",
  );
}

export function limit(label: string, received: number): never {
  throw new StyleInputError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the SyTUI style limit`,
    `${label}=${String(received)}`,
    "reduce the style input or configured cache limit and retry",
  );
}

export function unavailable(feature: string): never {
  throw new StyleInputError(
    "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    feature,
    "unsupported",
    "remove the required capability variant or select a supported terminal profile",
  );
}

export function styleFailure(cause: unknown): ContractResult<never> {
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
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: SYTUI_CORE_REVISION,
      }),
    });
  }
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a valid immutable style compilation"],
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the complete style input and retry",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}
