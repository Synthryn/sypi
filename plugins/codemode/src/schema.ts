/** JSON Schema -> TypeScript-like text for the model, and a small input check. Unknown shapes are `unknown`. */
export type Schema = Record<string, unknown>;
const isObject = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const IDENT = /^[A-Za-z_$][\w$]*$/u;
const key = (name: string) => (IDENT.test(name) ? name : JSON.stringify(name));

/** `docs` adds each property's description as a comment; the inline catalog leaves them out. */
const allowsNull = (schema: unknown): boolean =>
  isObject(schema) &&
  (schema["type"] === "null" || (Array.isArray(schema["type"]) && schema["type"].includes("null")));

/**
 * Strict schemas list every property as required and let the unused ones be null. A program may leave
 * those out: they are filled with null before the call, and shown as optional in signatures.
 */
export function withNullDefaults(schema: unknown, input: unknown): unknown {
  if (!isObject(schema) || !isObject(input) || !isObject(schema["properties"])) return input;
  const filled: Schema = { ...input };
  for (const name of Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [])
    if (!Object.hasOwn(filled, name) && allowsNull(schema["properties"][name])) filled[name] = null;
  return filled;
}

export function typeText(schema: unknown, docs = false, depth = 0): string {
  if (!isObject(schema) || depth > 6) return "unknown";
  if (Array.isArray(schema["enum"]))
    return schema["enum"].map((v) => JSON.stringify(v)).join(" | ") || "never";
  for (const union of ["anyOf", "oneOf"] as const)
    if (Array.isArray(schema[union]))
      return [...new Set(schema[union].map((s) => typeText(s, docs, depth + 1)))].join(" | ");
  const type = schema["type"];
  if (Array.isArray(type))
    return [...new Set(type.map((t) => typeText({ ...schema, type: t }, docs, depth)))].join(" | ");
  switch (type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array": {
      const item = typeText(schema["items"], docs, depth + 1);
      return /[|&]/u.test(item) ? `(${item})[]` : `${item}[]`;
    }
    case "object": {
      const properties = isObject(schema["properties"]) ? schema["properties"] : {};
      const required = new Set(
        (Array.isArray(schema["required"]) ? (schema["required"] as string[]) : []).filter(
          (name) => !allowsNull(properties[name]),
        ),
      );
      const names = Object.keys(properties);
      if (names.length === 0) return "Record<string, unknown>";
      const fields = names.map((name) => {
        const property = properties[name];
        const note =
          docs && isObject(property) && typeof property["description"] === "string"
            ? `/** ${property["description"].replace(/\s+/gu, " ").slice(0, 160)} */ `
            : "";
        return `${note}${key(name)}${required.has(name) ? "" : "?"}: ${typeText(property, docs, depth + 1)}`;
      });
      return `{ ${fields.join("; ")} }`;
    }
    default:
      return "unknown";
  }
}

/** The first problem with `value` against `schema`, in words; undefined when it fits. Unknown keywords are not checked. */
export function checkInput(schema: unknown, value: unknown, at = "input"): string | undefined {
  if (!isObject(schema)) return undefined;
  if (Array.isArray(schema["enum"]) && !schema["enum"].some((option) => option === value))
    return `${at} must be one of ${schema["enum"].map((v) => JSON.stringify(v)).join(", ")}`;
  const type = schema["type"];
  const types = Array.isArray(type) ? (type as string[]) : typeof type === "string" ? [type] : [];
  if (types.length > 0 && !types.some((t) => matches(t, value)))
    return `${at} must be ${types.join(" or ")}`;
  if (isObject(value) && types.includes("object")) {
    const properties = isObject(schema["properties"]) ? schema["properties"] : {};
    for (const name of Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [])
      if (!Object.hasOwn(value, name)) return `${at}.${name} is required`;
    for (const [name, item] of Object.entries(value)) {
      if (!Object.hasOwn(properties, name)) {
        if (schema["additionalProperties"] === false)
          return `${at}.${name} is not an accepted property`;
        continue;
      }
      const problem = checkInput(properties[name], item, `${at}.${name}`);
      if (problem) return problem;
    }
  }
  if (Array.isArray(value) && types.includes("array"))
    for (const [i, item] of value.entries()) {
      const problem = checkInput(schema["items"], item, `${at}[${i}]`);
      if (problem) return problem;
    }
  if (
    typeof value === "string" &&
    typeof schema["maxLength"] === "number" &&
    value.length > schema["maxLength"]
  )
    return `${at} is longer than ${schema["maxLength"]}`;
  return undefined;
}
function matches(type: string, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "integer":
      return Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "array":
      return Array.isArray(value);
    case "object":
      return isObject(value);
    default:
      return true;
  }
}
