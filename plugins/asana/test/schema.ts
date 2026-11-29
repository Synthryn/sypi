type Schema = {
  type?: string;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: Schema;
  maxItems?: number;
  maxLength?: number;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
};

/** The reasons `value` does not fit `schema`, for the keywords the manifest uses; none means it fits. */
export function misfits(schema: Schema, value: unknown, at = "$"): string[] {
  const bad = (why: string) => [`${at}: ${why}`];
  if (schema.type === "string") {
    if (typeof value !== "string") return bad("not a string");
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      return bad(`longer than ${schema.maxLength}`);
    if (schema.minLength !== undefined && value.length < schema.minLength) return bad("too short");
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value))
      return bad("pattern");
    if (schema.enum !== undefined && !schema.enum.includes(value))
      return bad("not one of the enum");
    return [];
  }
  if (schema.type === "integer") {
    if (!Number.isSafeInteger(value)) return bad("not an integer");
    if (schema.minimum !== undefined && (value as number) < schema.minimum)
      return bad("below the minimum");
    if (schema.maximum !== undefined && (value as number) > schema.maximum)
      return bad("above the maximum");
    return [];
  }
  if (schema.type === "boolean") return typeof value === "boolean" ? [] : bad("not a boolean");
  if (schema.type === "array") {
    if (!Array.isArray(value)) return bad("not an array");
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      return bad(`more than ${schema.maxItems} items`);
    return value.flatMap((item, index) => misfits(schema.items ?? {}, item, `${at}[${index}]`));
  }
  if (schema.type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      return bad("not an object");
    const given = value as Record<string, unknown>;
    const known = schema.properties ?? {};
    return [
      ...(schema.required ?? [])
        .filter((key) => !(key in given))
        .map((key) => `${at}.${key}: missing`),
      ...(schema.additionalProperties === false
        ? Object.keys(given)
            .filter((key) => !(key in known))
            .map((key) => `${at}.${key}: not declared`)
        : []),
      ...Object.entries(given).flatMap(([key, item]) =>
        key in known ? misfits(known[key] as Schema, item, `${at}.${key}`) : [],
      ),
    ];
  }
  return bad(`unsupported schema ${JSON.stringify(schema)}`);
}
