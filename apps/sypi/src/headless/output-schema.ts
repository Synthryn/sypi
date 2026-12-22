import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { UsageError } from "../cli/usage.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Schema = Record<string, unknown>;

/** A JSON Schema the final answer is checked against, and whether a mismatch fails the run. */
export interface OutputSchema {
  readonly schema: Schema;
  readonly strict: boolean;
}

/** The keywords checked below, plus annotations; any other is refused, not half-applied. */
const SUPPORTED = new Set(
  (
    "type enum const anyOf oneOf allOf minimum maximum exclusiveMinimum exclusiveMaximum " +
    "minLength maxLength pattern items minItems maxItems properties required additionalProperties " +
    "title description default examples deprecated readOnly writeOnly $schema $id $comment"
  ).split(" "),
);

const isObject = (value: unknown): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const typeOf = (value: Json): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

const matches = (type: string, value: Json): boolean =>
  type === typeOf(value) ||
  (type === "integer" && typeof value === "number" && Number.isInteger(value)) ||
  (type === "number" && typeof value === "number");

const same = (a: Json, b: Json): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The flag's value: `file`, `file:strict` or `file:lenient`. Throws an Error naming what is wrong. */
export function loadOutputSchema(value: string, directory: string): OutputSchema {
  const at = value.lastIndexOf(":");
  const mode = at > 0 ? value.slice(at + 1) : "";
  const named = mode === "strict" || mode === "lenient";
  const file = resolve(directory, named ? value.slice(0, at) : value);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new UsageError(
      `--output-schema ${file}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isObject(parsed)) throw new UsageError(`--output-schema ${file} must hold a JSON object`);
  const unsupported = findUnsupported(parsed);
  if (unsupported !== undefined)
    throw new UsageError(`--output-schema ${file}: the keyword ${unsupported} is not supported`);
  return { schema: parsed, strict: mode !== "lenient" };
}

function compiles(pattern: unknown): boolean {
  if (typeof pattern !== "string") return false;
  try {
    RegExp(pattern, "u");
    return true;
  } catch {
    return false;
  }
}

/** The first thing in `schema` that `validate` would not apply. */
function findUnsupported(schema: Record<string, unknown>): string | undefined {
  for (const [key, value] of Object.entries(schema)) {
    if (!SUPPORTED.has(key)) return key;
    if (key === "pattern" && !compiles(value)) return `pattern with ${JSON.stringify(value)}`;
    let parts: unknown[] = [];
    if (key === "properties" && isObject(value)) parts = Object.values(value);
    else if (key === "items") parts = [value];
    else if (key === "additionalProperties" && value !== false) parts = [value];
    else if ((key === "anyOf" || key === "oneOf" || key === "allOf") && Array.isArray(value))
      parts = value;
    for (const part of parts) {
      // `validate` reads the parts of anyOf, oneOf and allOf as objects, so `true` is refused there.
      if (part === true && !Array.isArray(value)) continue;
      // A `false` schema or a tuple-style `items` list would be skipped.
      if (!isObject(part)) return `${key} with ${JSON.stringify(part)}`;
      const found = findUnsupported(part);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The JSON in a final answer: the whole text, or the one fenced block it holds. */
function answerJson(text: string): { ok: true; value: Json } | { ok: false; error: string } {
  const body = /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/u.exec(text)?.[1] ?? text;
  try {
    return { ok: true, value: JSON.parse(body) as Json };
  } catch {
    return { ok: false, error: "the final answer is not JSON" };
  }
}

/** Every way `value` breaks `schema`, as `path: problem` lines; empty when it fits. */
function validate(schema: Schema, value: Json, path = "$"): string[] {
  const problems: string[] = [];
  const bad = (message: string): number => problems.push(`${path}: ${message}`);
  const { type, enum: options, const: only } = schema;
  if (type !== undefined) {
    const types = Array.isArray(type) ? (type as string[]) : [type as string];
    if (!types.some((candidate) => matches(candidate, value)))
      return [`${path}: expected ${types.join(" or ")}, got ${typeOf(value)}`];
  }
  if (Array.isArray(options) && !options.some((option) => same(option as Json, value)))
    bad(`must be one of ${JSON.stringify(options)}`);
  if ("const" in schema && !same(only as Json, value)) bad(`must equal ${JSON.stringify(only)}`);
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    const parts = schema[key];
    if (!Array.isArray(parts)) continue;
    const passing = parts.filter(
      (part) => validate(part as Schema, value, path).length === 0,
    ).length;
    if (key === "anyOf" && passing === 0) bad("matches none of anyOf");
    if (key === "oneOf" && passing !== 1) bad(`matches ${passing} of oneOf, not exactly one`);
    if (key === "allOf")
      for (const part of parts) problems.push(...validate(part as Schema, value, path));
  }
  if (typeof value === "number") {
    const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = schema;
    if (typeof minimum === "number" && value < minimum) bad(`must be at least ${minimum}`);
    if (typeof maximum === "number" && value > maximum) bad(`must be at most ${maximum}`);
    if (typeof exclusiveMinimum === "number" && value <= exclusiveMinimum)
      bad(`must be above ${exclusiveMinimum}`);
    if (typeof exclusiveMaximum === "number" && value >= exclusiveMaximum)
      bad(`must be below ${exclusiveMaximum}`);
  }
  if (typeof value === "string") {
    const { minLength, maxLength, pattern } = schema;
    if (typeof minLength === "number" && value.length < minLength) bad(`shorter than ${minLength}`);
    if (typeof maxLength === "number" && value.length > maxLength) bad(`longer than ${maxLength}`);
    if (typeof pattern === "string" && !new RegExp(pattern, "u").test(value))
      bad(`does not match ${pattern}`);
  }
  if (Array.isArray(value)) {
    const { items, minItems, maxItems } = schema;
    if (typeof minItems === "number" && value.length < minItems)
      bad(`fewer than ${minItems} items`);
    if (typeof maxItems === "number" && value.length > maxItems) bad(`more than ${maxItems} items`);
    if (isObject(items))
      value.forEach((item, index) => problems.push(...validate(items, item, `${path}[${index}]`)));
  }
  if (isObject(value)) {
    const { properties, required, additionalProperties } = schema;
    const known = isObject(properties) ? properties : {};
    if (Array.isArray(required))
      for (const name of required) if (!(String(name) in value)) bad(`missing ${String(name)}`);
    for (const [name, child] of Object.entries(value)) {
      const rule =
        known[name] ?? (isObject(additionalProperties) ? additionalProperties : undefined);
      if (isObject(rule)) problems.push(...validate(rule, child, `${path}.${name}`));
      else if (known[name] === undefined && additionalProperties === false)
        bad(`unexpected ${name}`);
    }
  }
  return problems;
}

export function checkAnswer(output: OutputSchema, text: string): string[] {
  const answer = answerJson(text);
  return answer.ok ? validate(output.schema, answer.value) : [answer.error];
}
