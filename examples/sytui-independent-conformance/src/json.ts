import { nodeCrypto, nodeFileSystem } from "./node-runtime.js";

export type JsonPrimitive = boolean | number | string | null;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | JsonObject;
export type JsonObject = { readonly [key: string]: JsonValue };

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  if (typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value !== "object") return false;
  return Object.values(value).every(isJsonValue);
}

export function parseJson(text: string, source: string): JsonValue {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (cause: unknown) {
    throw new Error(`invalid JSON in ${source}: ${errorMessage(cause)}`, { cause });
  }
  if (!isJsonValue(value)) throw new Error(`JSON value in ${source} is not finite`);
  return value;
}

export async function readJsonFile(path: URL): Promise<JsonValue> {
  const text = await nodeFileSystem.readFile(path, "utf8");
  return parseJson(text, path.href);
}

export function asObject(value: JsonValue, label: string): JsonObject {
  if (!isJsonObject(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asArray(value: JsonValue, label: string): readonly JsonValue[] {
  if (!isJsonArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value) && value.every(isJsonValue);
}

export function required(value: JsonObject, key: string, label: string): JsonValue {
  const result = value[key];
  if (result === undefined) throw new Error(`${label} is missing ${key}`);
  return result;
}

export function optional(value: JsonObject, key: string): JsonValue | undefined {
  return value[key];
}

export function stringValue(value: JsonValue, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  return value;
}

export function numberValue(value: JsonValue, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a safe integer`);
  }
  return value;
}

export function booleanValue(value: JsonValue, label: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${label} must be boolean`);
  return value;
}

export function nullValue(value: JsonValue, label: string): null {
  if (value !== null) throw new Error(`${label} must be null`);
  return value;
}

/**
 * A small RFC 8785-compatible subset for the integer/string fixtures used by
 * this preparation harness. Object keys are sorted and no input key order is
 * treated as semantic.
 */
export function canonicalJson(value: JsonValue): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("canonical JSON cannot encode a non-finite number");
    if (Object.is(value, -0)) return "0";
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (!isJsonObject(value)) throw new Error("canonical JSON value is not an object");
  const entries = Object.keys(value).map((key): readonly [string, JsonValue] => [key, value[key]]);
  entries.sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}

export function sha256Canonical(value: JsonValue): string {
  return nodeCrypto.createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

export function prettyJson(value: JsonValue): string {
  const output = JSON.stringify(value, null, 2);
  if (output === undefined) throw new Error("JSON value could not be serialized");
  return output;
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
