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
  ThemeGlyph,
} from "./style.ts";

const MAX_UTILITY_COUNT = 256;
const MAX_UTILITY_LENGTH = 128;
const MAX_STYLE_VALUE = 32_768;
const MAX_TOKEN_COUNT = 256;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const UTILITY_NAME_PATTERN = /^[A-Za-z0-9@._/+:-]{1,128}$/u;
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/iu;
const TERMINAL_COLOR_NAMES = new Set([
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
]);
export const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;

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
  if ((input.conditions ?? []).length > MAX_TOKEN_COUNT)
    limit("style condition count", (input.conditions ?? []).length);
  for (const condition of input.conditions ?? []) validateIdentifier(condition, "style condition");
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
  validateColorDepth(theme.colorDepth);
  for (const [name, value] of Object.entries(theme.tokens)) {
    validateIdentifier(name, "theme token name");
    validateColorReference(value, "theme color value");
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
  for (const branch of Object.values(theme.branches ?? {})) {
    for (const [name, glyph] of Object.entries(branch?.glyphs ?? {})) {
      validateGlyph(glyph, name);
    }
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
  if (
    token.length === 0 ||
    token.length > MAX_UTILITY_LENGTH ||
    !UTILITY_NAME_PATTERN.test(token)
  ) {
    invalid("a bounded utility token", token);
  }
}

export function validateIdentifier(value: string, label: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
}

/** Validate a literal terminal colour or a semantic token reference. */
export function validateColorReference(value: string, label: string): void {
  if (isSupportedTerminalColor(value)) return;
  validateIdentifier(value, label);
}

export function isSupportedTerminalColor(value: string): boolean {
  return (
    value === "default" ||
    TERMINAL_COLOR_NAMES.has(value.toLowerCase()) ||
    HEX_COLOR_PATTERN.test(value)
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
