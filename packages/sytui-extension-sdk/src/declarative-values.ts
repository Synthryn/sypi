import { isSha256Digest, type JsonObject, type JsonValue } from "@sytui/spec";
import type { DeclarativeSceneNode } from "./declarative-types.ts";
import {
  IDENTIFIER_PATTERN,
  LICENSE_TOKEN_PATTERN,
  MAX_STRING_LENGTH,
} from "./declarative-limits.ts";

export function parseNullableDigest(value: JsonValue | undefined): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && isSha256Digest(value) ? value : undefined;
}

export function parseStringRecord(
  value: JsonValue,
  maximum: number,
): Readonly<Record<string, string>> | null {
  const object = asObject(value);
  if (object === null || Object.keys(object).length > maximum) return null;
  const output: Record<string, string> = {};
  for (const [key, child] of Object.entries(object)) {
    if (!isIdentifier(key) || typeof child !== "string" || !isText(child)) return null;
    output[key] = child;
  }
  return Object.freeze(output);
}

export function parseIdentifierArray(value: JsonValue, maximum: number): readonly string[] | null {
  const array = parseStringArray(value, maximum, "identifier list");
  if (
    array === null ||
    array.some((item) => !isIdentifier(item) || array.indexOf(item) !== array.lastIndexOf(item))
  )
    return null;
  return array;
}

export function parseStringArray(
  value: JsonValue,
  maximum: number,
  label: string,
): readonly string[] | null {
  const array = boundedArray(value, maximum);
  if (array === null) return null;
  const output: string[] = [];
  for (const entry of array) {
    if (typeof entry !== "string" || !isText(entry)) return null;
    output.push(entry);
  }
  if (label.length === 0) return null;
  return Object.freeze(output);
}

export function parseNullableIdentifier(
  object: JsonObject,
  key: string,
): string | null | undefined {
  const value = object[key];
  if (value === null) return null;
  return typeof value === "string" && isIdentifier(value) ? value : undefined;
}

export function parseNullableText(object: JsonObject, key: string): string | null | undefined {
  const value = object[key];
  if (value === null) return null;
  return typeof value === "string" && isText(value) ? value : undefined;
}

export function readNullableIdentifier(object: JsonObject, key: string): string | null | undefined {
  return parseNullableIdentifier(object, key);
}

export function readIdentifier(object: JsonObject, key: string): string | null {
  const value = readString(object, key);
  return value !== null && isIdentifier(value) ? value : null;
}

export function readText(object: JsonObject, key: string): string | null {
  const value = readString(object, key);
  return value !== null && isText(value) ? value : null;
}

export function readString(object: JsonObject, key: string): string | null {
  const value = object[key];
  return typeof value === "string" ? value : null;
}

export function readNumber(object: JsonObject, key: string): number | null {
  const value = object[key];
  return typeof value === "number" ? value : null;
}

export function boundedArray(
  value: JsonValue | undefined,
  maximum: number,
): readonly JsonValue[] | null {
  return Array.isArray(value) && value.length <= maximum ? value : null;
}

export function asObject(value: JsonValue | undefined): JsonObject | null {
  return isJsonObject(value) ? value : null;
}

export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return (
    value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value)
  );
}

export function hasExactKeys<const Keys extends readonly string[]>(
  object: JsonObject,
  keys: Keys,
): object is JsonObject & Readonly<{ [Key in Keys[number]]: JsonValue }> {
  const actual = Object.keys(object);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(object, key));
}

export function hasOnlyKeys(object: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(object).every((key) => keys.some((expected) => expected === key));
}

export function uniqueById<T extends Readonly<{ readonly id: string }>>(
  values: readonly T[],
): readonly T[] | null {
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value !== undefined && values.findIndex((candidate) => candidate.id === value.id) !== index)
      return null;
  }
  return Object.freeze(values);
}

export function hasId(values: readonly Readonly<{ readonly id: string }>[], id: string): boolean {
  return values.some((value) => value.id === id);
}

export function countSceneNodes(node: DeclarativeSceneNode): number {
  return 1 + node.children.reduce((count, child) => count + countSceneNodes(child), 0);
}

export function countSceneDepth(node: DeclarativeSceneNode): number {
  return 1 + node.children.reduce((maximum, child) => Math.max(maximum, countSceneDepth(child)), 0);
}

export function optionalText(value: JsonValue | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === "string" && isText(value) ? value : null;
}

export function optionalDigest(value: JsonValue | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  return isSha256Digest(value) ? value : null;
}

export function optionalIdentifierArray(
  value: JsonValue | undefined,
  maximum: number,
): readonly string[] | undefined | null {
  if (value === undefined) return undefined;
  return parseIdentifierArray(value, maximum);
}

export function parseRevisionParts(value: string): readonly [number, number] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return Number.isSafeInteger(major) && Number.isSafeInteger(minor) ? [major, minor] : null;
}

export function compareRevision(
  left: readonly [number, number],
  right: readonly [number, number],
): number {
  if (left[0] !== right[0]) return left[0] - right[0];
  return left[1] - right[1];
}

export function isIdentifier(value: string): boolean {
  return IDENTIFIER_PATTERN.test(value);
}

export function isText(value: string): boolean {
  if (value.length > MAX_STRING_LENGTH) return false;
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return false;
  }
  return true;
}

export function isUint64(value: string): boolean {
  return /^(0|[1-9]\d{0,19})$/u.test(value);
}

export function isLicenseExpression(value: string): boolean {
  if (!isText(value)) return false;
  const tokens = value.match(/\(|\)|[A-Za-z0-9.+-]+/gu);
  if (tokens === null || tokens.length === 0 || tokens.join("") !== value.replaceAll(" ", ""))
    return false;
  let expectLicense = true;
  let depth = 0;
  for (const token of tokens) {
    if (expectLicense) {
      if (token === "(") {
        depth += 1;
        continue;
      }
      if (
        token === "AND" ||
        token === "OR" ||
        token === "WITH" ||
        !LICENSE_TOKEN_PATTERN.test(token)
      )
        return false;
      expectLicense = false;
    } else if (token === ")") {
      if (depth === 0) return false;
      depth -= 1;
    } else if (token === "AND" || token === "OR" || token === "WITH") {
      expectLicense = true;
    } else {
      return false;
    }
  }
  return !expectLicense && depth === 0;
}

export function isRevisionInRange(revision: string, range: string): boolean {
  const revisionParts = parseBigRevisionParts(revision);
  if (revisionParts === null || !isText(range)) return false;
  const terms = range
    .trim()
    .split(/\s+/u)
    .filter((term) => term.length > 0);
  if (terms.length === 0) return false;
  for (const term of terms) {
    const match = /^(>=|<=|>|<|=|\^)?(0|[1-9]\d*)\.(0|[1-9]\d*|x|\*)$/u.exec(term);
    if (match === null) return false;
    const operator = match[1] ?? "=";
    const majorText = match[2];
    const minorText = match[3];
    if (majorText === undefined || minorText === undefined) return false;
    const major = BigInt(majorText);
    if (minorText === "x" || minorText === "*") {
      if (operator !== "=" || revisionParts[0] !== major) return false;
      continue;
    }
    const minor = BigInt(minorText);
    const comparison = compareBigRevision(revisionParts, [major, minor]);
    if (
      (operator === "=" && comparison !== 0) ||
      (operator === "^" && (revisionParts[0] !== major || revisionParts[1] < minor)) ||
      (operator === ">=" && comparison < 0) ||
      (operator === "<=" && comparison > 0) ||
      (operator === ">" && comparison <= 0) ||
      (operator === "<" && comparison >= 0)
    )
      return false;
  }
  return true;
}

function parseBigRevisionParts(value: string): readonly [bigint, bigint] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
  if (match === null || match[1] === undefined || match[2] === undefined) return null;
  return [BigInt(match[1]), BigInt(match[2])];
}

function compareBigRevision(
  left: readonly [bigint, bigint],
  right: readonly [bigint, bigint],
): number {
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
  return 0;
}

export function safeValue(value: unknown): string {
  if (typeof value === "string") return isIdentifier(value) ? value : `<string:${value.length}>`;
  if (value === null) return "null";
  if (Array.isArray(value)) return `<array:${value.length}>`;
  return `<${typeof value}>`;
}
