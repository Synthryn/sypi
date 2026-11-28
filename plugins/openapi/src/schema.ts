import { isObj, resolve, text, type Obj } from "./spec.ts";

const refName = (ref: string): string => {
  const last = ref.split("/").at(-1) ?? ref;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const literals = (values: readonly unknown[]): string => {
  const shown = values.slice(0, 8).map((value) => JSON.stringify(value));
  return `${shown.join(" | ")}${values.length > 8 ? " | …" : ""}`;
};
const note = (root: unknown, schema: unknown): string => {
  const target = resolve(root, schema);
  const described = isObj(target) ? text(target["description"]) : "";
  const line = described.split("\n")[0]?.trim() ?? "";
  return line === "" ? "" : ` // ${line.length > 60 ? `${line.slice(0, 59)}…` : line}`;
};

/**
 * A schema as compact TypeScript-like text. Named schemas are written by name and expanded to `depth`
 * levels; a schema met again inside itself stays a name.
 */
export function describeType(
  root: unknown,
  schema: unknown,
  depth: number,
  indent = "",
  seen: readonly string[] = [],
): string {
  if (!isObj(schema)) return "any";
  const ref = schema["$ref"];
  if (typeof ref === "string") {
    const name = refName(ref);
    const target = resolve(root, schema);
    if (target === undefined) return `${name} /* unresolved */`;
    if (depth <= 0 || seen.includes(ref) || !isObj(target)) return name;
    const inner = describeType(root, target, depth, indent, [...seen, ref]);
    if (inner.startsWith("{")) return `${name} ${inner}`;
    return Array.isArray(target["enum"]) ? `${name} (${inner})` : name;
  }
  const next = (child: unknown) => describeType(root, child, depth, indent, seen);
  for (const [key, glue] of [
    ["allOf", " & "],
    ["oneOf", " | "],
    ["anyOf", " | "],
  ] as const) {
    const parts = list(schema[key]);
    if (parts.length > 0) return parts.map(next).join(glue);
  }
  if (Array.isArray(schema["enum"])) return literals(schema["enum"]);
  if (Object.hasOwn(schema, "const")) return literals([schema["const"]]);
  const given = schema["type"];
  const kinds = (Array.isArray(given) ? given : [given]).filter(
    (kind): kind is string => typeof kind === "string",
  );
  if (kinds.length === 0 && isObj(schema["properties"])) kinds.push("object");
  if (schema["nullable"] === true) kinds.push("null");
  if (kinds.length === 0) return "any";
  return kinds
    .map((kind) => {
      if (kind === "array") {
        const item = describeType(root, schema["items"], depth, indent, seen);
        return /[|&]/u.test(item) ? `(${item})[]` : `${item}[]`;
      }
      if (kind === "object") return objectType(root, schema, depth, indent, seen);
      const format = text(schema["format"]);
      return format === "" ? kind : `${kind} (${format})`;
    })
    .join(" | ");
}

function objectType(
  root: unknown,
  schema: Obj,
  depth: number,
  indent: string,
  seen: readonly string[],
): string {
  const props = isObj(schema["properties"]) ? Object.entries(schema["properties"]) : [];
  const extra = schema["additionalProperties"];
  const mapped = isObj(extra) ? describeType(root, extra, depth - 1, indent, seen) : "any";
  if (props.length === 0)
    return extra === undefined || extra === false ? "object" : `Record<string, ${mapped}>`;
  if (depth <= 0) return "object";
  const required = new Set(list(schema["required"]));
  const lines = props
    .slice(0, 40)
    .map(
      ([key, child]) =>
        `${indent}  ${key}${required.has(key) ? "" : "?"}: ${describeType(root, child, depth - 1, `${indent}  `, seen)};${note(root, child)}`,
    );
  if (props.length > 40) lines.push(`${indent}  // … ${props.length - 40} more`);
  if (isObj(extra)) lines.push(`${indent}  [key: string]: ${mapped};`);
  return `{\n${lines.join("\n")}\n${indent}}`;
}

/** One line: objects stay names or `object`. */
export const briefType = (root: unknown, schema: unknown): string =>
  describeType(root, schema, 0).replaceAll(/\s+/gu, " ");

const SAMPLE: Readonly<Record<string, string>> = {
  "date-time": "2024-01-01T00:00:00Z",
  date: "2024-01-01",
  time: "12:00:00",
  email: "user@example.com",
  uuid: "00000000-0000-4000-8000-000000000000",
  uri: "https://example.com",
  hostname: "example.com",
  ipv4: "192.0.2.1",
  ipv6: "2001:db8::1",
  byte: "c3RyaW5n",
  password: "********",
};

/** A value for the schema: its own example or default when it has one, else one made from its types. */
export function exampleOf(
  root: unknown,
  input: unknown,
  depth = 5,
  seen: readonly string[] = [],
): unknown {
  if (!isObj(input)) return null;
  let schema = input;
  const ref = schema["$ref"];
  if (typeof ref === "string") {
    const target = resolve(root, schema);
    if (!isObj(target) || seen.includes(ref) || depth <= 0) return null;
    return exampleOf(root, target, depth, [...seen, ref]);
  }
  if (Object.hasOwn(schema, "example")) return schema["example"];
  const examples = list(schema["examples"]);
  if (examples.length > 0) return examples[0];
  if (Object.hasOwn(schema, "default")) return schema["default"];
  if (Object.hasOwn(schema, "const")) return schema["const"];
  const choices = list(schema["enum"]);
  if (choices.length > 0) return choices[0];
  const merged = list(schema["allOf"]).map((part) => exampleOf(root, part, depth, seen));
  if (merged.length > 0) {
    const objects = merged.filter(isObj);
    return objects.length === merged.length ? Object.assign({}, ...objects) : merged[0];
  }
  for (const key of ["oneOf", "anyOf"]) {
    const first = list(schema[key])[0];
    if (first !== undefined) return exampleOf(root, first, depth, seen);
  }
  const given = schema["type"];
  const kind =
    (Array.isArray(given) ? given.find((item) => item !== "null") : given) ??
    (isObj(schema["properties"]) ? "object" : "");
  if (kind === "object") {
    schema = isObj(schema["properties"]) ? schema : { properties: {} };
    if (depth <= 0) return {};
    return Object.fromEntries(
      Object.entries(schema["properties"] as Obj).map(([key, child]) => [
        key,
        exampleOf(root, child, depth - 1, seen),
      ]),
    );
  }
  if (kind === "array") {
    const item = depth <= 0 ? null : exampleOf(root, schema["items"], depth - 1, seen);
    return item === null ? [] : [item];
  }
  if (kind === "string") return SAMPLE[text(schema["format"])] ?? "string";
  if (kind === "integer" || kind === "number") return 0;
  if (kind === "boolean") return true;
  return null;
}

/** A value as the text a form field or a curl command carries. */
export function plain(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(plain).join(",");
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return value === null || value === undefined ? "" : JSON.stringify(value);
}

export const json = (value: unknown, indent: number | undefined = 2): string =>
  JSON.stringify(value, null, indent) ?? "null";
