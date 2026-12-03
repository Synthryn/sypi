/** A small JSON Schema subset for a child's structured answer: no references, no composition, no formats. */
const TYPES = ["object", "array", "string", "number", "integer", "boolean", "null"] as const;
const MAX_DEPTH = 6;
const MAX_BYTES = 8192;
const KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "items",
  "enum",
  "additionalProperties",
]);

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The problem with a schema the model wrote, or `undefined` when it is inside the subset and the size bound. */
export function schemaProblem(schema: unknown, depth = 0): string | undefined {
  if (depth === 0 && JSON.stringify(schema).length > MAX_BYTES)
    return `the schema is larger than ${MAX_BYTES} bytes`;
  if (!record(schema)) return "a schema must be an object";
  if (depth > MAX_DEPTH) return `the schema nests deeper than ${MAX_DEPTH} levels`;
  for (const key of Object.keys(schema))
    if (!KEYWORDS.has(key)) return `unsupported schema keyword ${key}`;
  const type = schema["type"];
  if (type !== undefined && !TYPES.includes(type as (typeof TYPES)[number]))
    return `unsupported type ${JSON.stringify(type)}`;
  const properties = schema["properties"];
  if (properties !== undefined) {
    if (!record(properties)) return "properties must be an object";
    for (const child of Object.values(properties)) {
      const problem = schemaProblem(child, depth + 1);
      if (problem) return problem;
    }
  }
  const required = schema["required"];
  if (
    required !== undefined &&
    !(Array.isArray(required) && required.every((k) => typeof k === "string"))
  )
    return "required must be a list of names";
  if (schema["items"] !== undefined) {
    const problem = schemaProblem(schema["items"], depth + 1);
    if (problem) return problem;
  }
  if (schema["enum"] !== undefined && !Array.isArray(schema["enum"])) return "enum must be a list";
  if (
    schema["additionalProperties"] !== undefined &&
    typeof schema["additionalProperties"] !== "boolean"
  )
    return "additionalProperties must be true or false";
  return undefined;
}

const typeOf = (value: unknown): string =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : Number.isInteger(value)
        ? "integer"
        : typeof value;

/** What is wrong with `value` against `schema`, one line each; empty when it fits. */
export function validate(schema: Record<string, unknown>, value: unknown, path = "$"): string[] {
  const errors: string[] = [];
  const type = schema["type"];
  const actual = typeOf(value);
  if (type !== undefined && type !== actual && !(type === "number" && actual === "integer"))
    return [`${path}: expected ${JSON.stringify(type)}, got ${actual}`];
  const allowed = schema["enum"];
  if (
    Array.isArray(allowed) &&
    !allowed.some((item) => JSON.stringify(item) === JSON.stringify(value))
  )
    errors.push(`${path}: not one of ${JSON.stringify(allowed)}`);
  if (record(value)) {
    const properties = (record(schema["properties"]) ? schema["properties"] : {}) as Record<
      string,
      Record<string, unknown>
    >;
    for (const name of (schema["required"] as string[] | undefined) ?? [])
      if (!Object.hasOwn(value, name)) errors.push(`${path}.${name}: missing`);
    for (const [name, entry] of Object.entries(value)) {
      const rule = properties[name];
      if (rule) errors.push(...validate(rule, entry, `${path}.${name}`));
      else if (schema["additionalProperties"] === false)
        errors.push(`${path}.${name}: not allowed`);
    }
  }
  if (Array.isArray(value) && record(schema["items"]))
    value.forEach((item, index) =>
      errors.push(
        ...validate(schema["items"] as Record<string, unknown>, item, `${path}[${index}]`),
      ),
    );
  return errors;
}

/** Parses a child's answer as one JSON value, tolerating a single surrounding code fence. */
export function parseAnswer(text: string): { value: unknown } | { error: string } {
  const body = /^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/u.exec(text)?.[1] ?? text;
  try {
    return { value: JSON.parse(body) };
  } catch {
    return { error: "the answer is not valid JSON" };
  }
}
