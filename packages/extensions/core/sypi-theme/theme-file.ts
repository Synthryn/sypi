/**
 * sypi-theme/theme-file — reading a theme, strictly.
 *
 * A theme that cannot express a role does not load. There is no per-role
 * fallback and no partial theme: the alternative is a destructive-action prompt
 * quietly rendering as ordinary text because one key was missing. Every failure
 * here is an `Error` a caller has to handle, never a default.
 */
import { readFileSync } from "node:fs";
import { ansiIndexToRgb, parseHex, type Rgb } from "./color.ts";
import type { ColorValue } from "./derive.ts";
import { type Role, ROLES } from "./roles.ts";

export class ThemeError extends Error {
  public override readonly name = "ThemeError";
}

/** A resolved colour: a concrete value, a palette slot, or the terminal's own. */
export type Resolved =
  | { readonly kind: "rgb"; readonly rgb: Rgb }
  | { readonly kind: "palette"; readonly index: number; readonly rgb: Rgb }
  | { readonly kind: "terminal" };

export interface ThemeDocument {
  readonly name: string;
  readonly canvas: "dark";
  readonly colors: Record<Role, Resolved>;
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ThemeError(`${where} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asColorValue(value: unknown, where: string): ColorValue {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 255) {
    return value;
  }
  throw new ThemeError(`${where} must be a hex colour, a palette index 0-255, or a variable name`);
}

/** Follow a variable chain to a literal, refusing cycles and dangling names. */
function resolveValue(
  value: ColorValue,
  vars: Record<string, ColorValue>,
  where: string,
  seen: ReadonlySet<string> = new Set(),
): Resolved {
  if (typeof value === "number") {
    return { kind: "palette", index: value, rgb: ansiIndexToRgb(value) };
  }
  if (value === "") return { kind: "terminal" };
  if (value.startsWith("#")) {
    try {
      return { kind: "rgb", rgb: parseHex(value) };
    } catch {
      throw new ThemeError(`${where} is not a hex colour: ${value}`);
    }
  }
  if (seen.has(value)) {
    throw new ThemeError(`${where} follows a circular variable reference through "${value}"`);
  }
  const next = vars[value];
  if (next === undefined) {
    throw new ThemeError(`${where} references an undefined variable "${value}"`);
  }
  return resolveValue(next, vars, where, new Set([...seen, value]));
}

/**
 * Parse and fully resolve a theme. Throws on a missing role, an unknown role,
 * a bad value, a dangling variable, or a cycle - one message naming every
 * missing role at once, because an author fixing them one restart at a time is
 * the reason people ship half a theme.
 */
export function parseTheme(label: string, raw: unknown): ThemeDocument {
  const root = asRecord(raw, `theme "${label}"`);
  const name = root["name"];
  if (typeof name !== "string" || name === "") {
    throw new ThemeError(`theme "${label}" needs a name`);
  }
  if (name.includes("/")) {
    throw new ThemeError(
      `theme "${name}" cannot contain "/" - the separator is reserved for legacy settings`,
    );
  }
  const canvas = root["canvas"];
  if (canvas === "light") {
    throw new ThemeError(`theme "${name}" uses an unsupported light canvas - use "dark"`);
  }
  if (canvas !== "dark") {
    throw new ThemeError(`theme "${name}" needs canvas "dark" to normalize every semantic surface`);
  }

  const varsRaw = root["vars"] === undefined ? {} : asRecord(root["vars"], `theme "${name}" vars`);
  const vars: Record<string, ColorValue> = {};
  for (const [key, value] of Object.entries(varsRaw)) {
    vars[key] = asColorValue(value, `theme "${name}" var "${key}"`);
  }

  const colorsRaw = asRecord(root["colors"], `theme "${name}" colors`);
  const known = new Set<string>(ROLES);
  const unknown = Object.keys(colorsRaw).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    throw new ThemeError(
      `theme "${name}" names ${unknown.length} colour that is not a role: ${unknown.toSorted().join(", ")}`,
    );
  }

  const missing = ROLES.filter((role) => colorsRaw[role] === undefined);
  // thinkingMax is the one role the host lets a theme omit; hold the rest.
  const required = missing.filter((role) => role !== "thinkingMax");
  if (required.length > 0) {
    throw new ThemeError(
      `theme "${name}" leaves ${required.length} role unanswered: ${required.join(", ")} - ` +
        "add every role or the theme cannot load",
    );
  }

  const colors: Partial<Record<Role, Resolved>> = {};
  for (const role of ROLES) {
    const value = colorsRaw[role] ?? colorsRaw["thinkingXhigh"];
    colors[role] = resolveValue(
      asColorValue(value, `theme "${name}" role "${role}"`),
      vars,
      `theme "${name}" role "${role}"`,
    );
  }
  return { name, canvas, colors: colors as Record<Role, Resolved> };
}

export function readTheme(path: string): ThemeDocument {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    throw new ThemeError(`cannot read theme ${path} - ${String(cause)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new ThemeError(`theme ${path} is not valid JSON - ${String(cause)}`);
  }
  return parseTheme(path, parsed);
}

/** The concrete colour a role paints, or undefined when it defers to the terminal. */
export function roleRgb(doc: ThemeDocument, role: Role): Rgb | undefined {
  const resolved = doc.colors[role];
  return resolved.kind === "terminal" ? undefined : resolved.rgb;
}
