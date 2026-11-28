import { isObj, resolve, text, type Obj } from "../../openapi/src/spec.ts";

/** A small seeded generator (mulberry32): the same seed always gives the same sequence. */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit number for a text (FNV-1a), to give every route its own sequence from one seed. */
export function hash(value: string): number {
  let h = 0x811c9dc5;
  for (let at = 0; at < value.length; at++) h = Math.imul(h ^ value.charCodeAt(at), 0x01000193);
  return h >>> 0;
}

const WORDS = [
  "amber",
  "birch",
  "cedar",
  "delta",
  "ember",
  "fjord",
  "garnet",
  "harbor",
  "indigo",
  "juniper",
  "kestrel",
  "lagoon",
  "meadow",
  "nimbus",
  "orchid",
  "prairie",
];
const HEX = "0123456789abcdef";
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const numeric = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export interface Options {
  /** The document `$ref`s point into. */
  readonly root: unknown;
  readonly rand: () => number;
  /** Use the examples and defaults the schemas give. */
  readonly given: boolean;
  readonly arrayItems: number;
}

const DEPTH = 6;

function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)] as T;
}
const hex = (rand: () => number, count: number) =>
  Array.from({ length: count }, () => HEX[Math.floor(rand() * 16)]).join("");

function string(schema: Obj, rand: () => number): string {
  const word = pick(rand, WORDS);
  const made = (() => {
    switch (text(schema["format"])) {
      case "date-time":
        return `2024-0${1 + Math.floor(rand() * 9)}-1${Math.floor(rand() * 10)}T0${Math.floor(rand() * 10)}:30:00Z`;
      case "date":
        return `2024-0${1 + Math.floor(rand() * 9)}-1${Math.floor(rand() * 10)}`;
      case "time":
        return `1${Math.floor(rand() * 10)}:30:00`;
      case "email":
        return `${word}@example.com`;
      case "uuid":
        return `${hex(rand, 8)}-${hex(rand, 4)}-4${hex(rand, 3)}-8${hex(rand, 3)}-${hex(rand, 12)}`;
      case "uri":
      case "url":
        return `https://example.com/${word}`;
      case "hostname":
        return `${word}.example.com`;
      case "ipv4":
        return `192.0.2.${1 + Math.floor(rand() * 254)}`;
      case "ipv6":
        return `2001:db8::${hex(rand, 2)}`;
      case "byte":
        return Buffer.from(word).toString("base64");
      case "password":
        return "********";
      default:
        return word;
    }
  })();
  const min = numeric(schema["minLength"]) ?? 0;
  const max = numeric(schema["maxLength"]);
  let value = made;
  while (value.length < min) value += made;
  return max !== undefined && value.length > max ? value.slice(0, Math.max(0, max)) : value;
}

function number(schema: Obj, rand: () => number, whole: boolean): number {
  let low = numeric(schema["minimum"]) ?? 0;
  let high = numeric(schema["maximum"]) ?? Math.max(low + 100, 100);
  if (schema["exclusiveMinimum"] === true) low += 1;
  else if (numeric(schema["exclusiveMinimum"]) !== undefined)
    low = Number(schema["exclusiveMinimum"]) + 1;
  if (schema["exclusiveMaximum"] === true) high -= 1;
  else if (numeric(schema["exclusiveMaximum"]) !== undefined)
    high = Number(schema["exclusiveMaximum"]) - 1;
  if (high < low) high = low;
  const raw = low + rand() * (high - low);
  return whole ? Math.round(raw) : Math.round(raw * 100) / 100;
}

/** A value for a schema; the same options (seed included) always give the same value. */
export function generate(
  options: Options,
  input: unknown,
  depth = DEPTH,
  seen: readonly string[] = [],
): unknown {
  if (!isObj(input)) return null;
  const { root, rand, given } = options;
  const ref = input["$ref"];
  if (typeof ref === "string") {
    const target = resolve(root, input);
    if (!isObj(target) || seen.includes(ref) || depth <= 0) return null;
    return generate(options, target, depth, [...seen, ref]);
  }
  const schema = input;
  if (given) {
    if (Object.hasOwn(schema, "example")) return schema["example"];
    const examples = list(schema["examples"]);
    if (examples.length > 0) return examples[0];
    if (Object.hasOwn(schema, "default")) return schema["default"];
  }
  if (Object.hasOwn(schema, "const")) return schema["const"];
  const choices = list(schema["enum"]);
  if (choices.length > 0) return pick(rand, choices);
  const parts = list(schema["allOf"]).map((part) => generate(options, part, depth, seen));
  if (parts.length > 0) {
    const objects = parts.filter(isObj);
    return objects.length === parts.length ? Object.assign({}, ...objects) : parts[0];
  }
  for (const key of ["oneOf", "anyOf"]) {
    const first = list(schema[key])[0];
    if (first !== undefined) return generate(options, first, depth, seen);
  }
  const declared = schema["type"];
  const kind =
    (Array.isArray(declared) ? declared.find((item) => item !== "null") : declared) ??
    (isObj(schema["properties"]) ? "object" : "");
  switch (kind) {
    case "object": {
      if (depth <= 0) return {};
      const properties = isObj(schema["properties"]) ? schema["properties"] : {};
      return Object.fromEntries(
        Object.entries(properties).map(([key, child]) => [
          key,
          generate(options, child, depth - 1, seen),
        ]),
      );
    }
    case "array": {
      const min = numeric(schema["minItems"]) ?? 0;
      const max = numeric(schema["maxItems"]) ?? Number.POSITIVE_INFINITY;
      const count = Math.min(Math.max(options.arrayItems, min), max);
      if (depth <= 0) return [];
      return Array.from({ length: count }, () =>
        generate(options, schema["items"], depth - 1, seen),
      );
    }
    case "string":
      return string(schema, rand);
    case "integer":
      return number(schema, rand, true);
    case "number":
      return number(schema, rand, false);
    case "boolean":
      return rand() < 0.5;
    default:
      return null;
  }
}
