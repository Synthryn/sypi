/** Repair safely double-encoded structural tool arguments before validation. */

import { validateToolArguments } from "@synthryn/sypi-ai";
import type { Tool, ToolCall } from "@synthryn/sypi-ai";
import type { TSchema } from "typebox";

export type StructuredJsonType = "array" | "object";

interface Cursor {
  readonly source: string;
  index: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function skipWhitespace(cursor: Cursor): void {
  while (cursor.index < cursor.source.length) {
    const character = cursor.source[cursor.index];
    if (character === " " || character === "\t" || character === "\n" || character === "\r") {
      cursor.index++;
      continue;
    }
    return;
  }
}

function parseLenientValue(cursor: Cursor): unknown {
  skipWhitespace(cursor);
  const character = cursor.source[cursor.index];
  if (character === undefined) throw new Error("unexpected end of input");
  if (character === "{") return parseLenientObject(cursor);
  if (character === "[") return parseLenientArray(cursor);
  if (character === '"' || character === "'") return parseLenientString(cursor, character);
  if (character === "-" || (character >= "0" && character <= "9"))
    return parseLenientNumber(cursor);
  return parseLenientKeyword(cursor);
}

function isEmptyFragment(value: unknown): boolean {
  return Array.isArray(value)
    ? value.length === 0
    : isRecord(value) && Object.keys(value).length === 0;
}

function parseLenientArray(cursor: Cursor): unknown[] {
  cursor.index++;
  const values: unknown[] = [];
  for (;;) {
    skipWhitespace(cursor);
    const character = cursor.source[cursor.index];
    if (character === undefined) return values;
    if (character === "]") {
      cursor.index++;
      return values;
    }
    if (character === ",") {
      cursor.index++;
      continue;
    }
    let value: unknown;
    try {
      value = parseLenientValue(cursor);
    } catch {
      return values;
    }
    skipWhitespace(cursor);
    const separator = cursor.source[cursor.index];
    if (separator === undefined) {
      if (!isEmptyFragment(value)) values.push(value);
      return values;
    }
    values.push(value);
    if (separator === ",") {
      cursor.index++;
      continue;
    }
    if (separator === "]") {
      cursor.index++;
      return values;
    }
    return values;
  }
}

function parseLenientObject(cursor: Cursor): Record<string, unknown> {
  cursor.index++;
  const value: Record<string, unknown> = {};
  for (;;) {
    skipWhitespace(cursor);
    const character = cursor.source[cursor.index];
    if (character === undefined) return value;
    if (character === "}") {
      cursor.index++;
      return value;
    }
    if (character === ",") {
      cursor.index++;
      continue;
    }
    let key: string;
    try {
      key =
        character === '"' || character === "'"
          ? parseLenientString(cursor, character)
          : readIdentifier(cursor);
    } catch {
      return value;
    }
    if (key === "") return value;
    skipWhitespace(cursor);
    if (cursor.source[cursor.index] !== ":") return value;
    cursor.index++;
    skipWhitespace(cursor);
    if (cursor.index >= cursor.source.length) return value;
    let member: unknown;
    try {
      member = parseLenientValue(cursor);
    } catch {
      return value;
    }
    skipWhitespace(cursor);
    const separator = cursor.source[cursor.index];
    if (separator === undefined) {
      if (!isEmptyFragment(member)) value[key] = member;
      return value;
    }
    value[key] = member;
    if (separator === ",") {
      cursor.index++;
      continue;
    }
    if (separator === "}") {
      cursor.index++;
      return value;
    }
    return value;
  }
}

const unicodeHex = /^[0-9a-fA-F]{4}$/;

function parseLenientString(cursor: Cursor, quote: string): string {
  cursor.index++;
  let value = "";
  for (;;) {
    const character = cursor.source[cursor.index];
    if (character === undefined) return value;
    if (character === quote) {
      cursor.index++;
      return value;
    }
    if (character !== "\\") {
      value += character;
      cursor.index++;
      continue;
    }
    const escaped = cursor.source[cursor.index + 1];
    if (escaped === undefined) return value;
    if (escaped === "u") {
      const hex = cursor.source.slice(cursor.index + 2, cursor.index + 6);
      if (unicodeHex.test(hex)) {
        value += String.fromCharCode(Number.parseInt(hex, 16));
        cursor.index += 6;
        continue;
      }
      value += "u";
      cursor.index += 2;
      continue;
    }
    value += unescapeCharacter(escaped);
    cursor.index += 2;
  }
}

function unescapeCharacter(character: string): string {
  const escaped: Record<string, string> = {
    n: "\n",
    t: "\t",
    r: "\r",
    b: "\b",
    f: "\f",
    "/": "/",
    '"': '"',
    "'": "'",
    "\\": "\\",
  };
  return escaped[character] ?? character;
}

const numberCharacter = /[-+0-9.eE]/;
const identifierCharacter = /[A-Za-z0-9_$]/;

function readIdentifier(cursor: Cursor): string {
  const start = cursor.index;
  while (
    cursor.index < cursor.source.length &&
    identifierCharacter.test(cursor.source[cursor.index] ?? "")
  ) {
    cursor.index++;
  }
  return cursor.source.slice(start, cursor.index);
}

function parseLenientNumber(cursor: Cursor): number {
  const start = cursor.index;
  while (
    cursor.index < cursor.source.length &&
    numberCharacter.test(cursor.source[cursor.index] ?? "")
  ) {
    cursor.index++;
  }
  const text = cursor.source.slice(start, cursor.index);
  const value = Number(text);
  if (text === "" || Number.isNaN(value)) throw new Error("invalid number");
  return value;
}

function parseLenientKeyword(cursor: Cursor): unknown {
  const word = readIdentifier(cursor);
  if (word === "true" || word === "True") return true;
  if (word === "false" || word === "False") return false;
  if (word === "null" || word === "None") return null;
  throw new Error("invalid keyword");
}

export function parseLenientJson(source: string): { ok: true; value: unknown } | { ok: false } {
  const cursor: Cursor = { source, index: 0 };
  skipWhitespace(cursor);
  if (cursor.index >= source.length) return { ok: false };
  try {
    return { ok: true, value: parseLenientValue(cursor) };
  } catch {
    return { ok: false };
  }
}

function permitsString(schema: unknown): boolean {
  if (!isRecord(schema)) return true;
  const type = schema["type"];
  if (type === "string") return true;
  if (typeof type === "string") return false;
  return !("items" in schema || "properties" in schema || "anyOf" in schema || "oneOf" in schema);
}

export function expectedStructuredJsonType(schema: unknown): StructuredJsonType | undefined {
  if (!isRecord(schema)) return undefined;
  if (schema["type"] === "array") return "array";
  if (schema["type"] === "object") return "object";
  if (schema["type"] !== undefined) return undefined;
  if ("items" in schema) return "array";
  if ("properties" in schema) return "object";
  for (const unionKey of ["anyOf", "oneOf"] as const) {
    const members = schema[unionKey];
    if (!Array.isArray(members) || members.length === 0) continue;
    if (members.some(permitsString)) return undefined;
    return members.map(expectedStructuredJsonType).find((type) => type !== undefined);
  }
  return undefined;
}

function matchesStructuredJsonType(value: unknown, expected: StructuredJsonType): boolean {
  return expected === "array" ? Array.isArray(value) : isRecord(value);
}

export function healJsonArgument(value: string, expected: StructuredJsonType): unknown | undefined {
  const trimmed = value.trim();
  const [opening, closing] = expected === "array" ? (["[", "]"] as const) : (["{", "}"] as const);
  if (!trimmed.startsWith(opening) || !trimmed.endsWith(closing)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    const lenient = parseLenientJson(value);
    if (!lenient.ok) return undefined;
    parsed = lenient.value;
  }
  return matchesStructuredJsonType(parsed, expected) ? parsed : undefined;
}

/** Return arguments with only unambiguous structural JSON strings unwrapped. */
export function healToolArguments(args: unknown, parameters: unknown): unknown {
  if (!isRecord(args) || !isRecord(parameters) || !isRecord(parameters["properties"])) return args;
  let healed: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== "string") continue;
    const expected = expectedStructuredJsonType(parameters["properties"][key]);
    if (expected === undefined) continue;
    const repaired = healJsonArgument(value, expected);
    if (repaired === undefined) continue;
    healed ??= { ...args };
    healed[key] = repaired;
  }
  return healed ?? args;
}

export type ToolArgumentsCheckResult = { ok: true } | { ok: false; message: string };

/**
 * Host-side Typebox check on already-healed tool arguments.
 *
 * Delegates to `validateToolArguments` (the same predicate the agent loop
 * applies after preparation) so the host check can never accept or reject a
 * call the loop would treat differently — including union-member coercion
 * that a bare `Value.Convert` + `Value.Check` would not reproduce. On
 * mismatch it returns a message naming the tool and every failing field; the
 * call sites decide whether to surface it as a tool error result.
 */
export function checkToolArguments(
  toolName: string,
  args: unknown,
  parameters: TSchema,
): ToolArgumentsCheckResult {
  const tool: Tool = { name: toolName, description: "", parameters };
  const toolCall: ToolCall = {
    type: "toolCall",
    id: "",
    name: toolName,
    arguments: (args ?? {}) as ToolCall["arguments"],
  };
  try {
    validateToolArguments(tool, toolCall);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
