/** Narrows inbound data to a member of a closed string list without asserting its type. */
export function oneOf<const T extends string>(list: readonly T[], value: unknown): value is T {
  const members: readonly unknown[] = list;
  return members.includes(value);
}

/** A non-null, non-array object whose fields are not yet checked. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** JSON text that must hold an object; invalid JSON or any other value throws naming `what`. */
export function parseJsonObject(text: string, what: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new SyntaxError(`${what} is not valid JSON`);
  }
  if (!isRecord(value)) throw new TypeError(`${what} must be a JSON object`);
  return value;
}
