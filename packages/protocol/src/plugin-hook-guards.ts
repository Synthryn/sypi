/** Exact-shape value guards for plugin hook inputs and outputs. */
export type Fields = Record<string, unknown>;
export function object(value: unknown): value is Fields {
  if (value === null || typeof value !== "object") return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).every(
      (key) =>
        typeof key === "string" &&
        Object.getOwnPropertyDescriptor(value, key)?.enumerable === true &&
        "value" in (Object.getOwnPropertyDescriptor(value, key) ?? {}),
    )
  );
}
export function keys(value: Fields, expected: readonly string[]): boolean {
  return (
    Reflect.ownKeys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}
export function integer(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}
export function text(value: unknown, nonempty = false): value is string {
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    value.includes("\0") ||
    (nonempty && value.length === 0)
  )
    return false;
  // Reject lone surrogates rather than silently changing text during UTF-8 encoding.
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return new TextEncoder().encode(value).byteLength <= 8192;
}
export function list<T>(value: unknown, guard: (item: unknown) => item is T): value is readonly T[];
export function list(
  value: unknown,
  guard: (item: unknown) => boolean,
): value is readonly unknown[];
export function list(
  value: unknown,
  guard: (item: unknown) => boolean,
): value is readonly unknown[] {
  if (
    !Array.isArray(value) ||
    value.length > 128 ||
    Object.getPrototypeOf(value) !== Array.prototype
  )
    return false;
  if (Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      !descriptor ||
      !("value" in descriptor) ||
      !descriptor.enumerable ||
      !guard(descriptor.value)
    )
      return false;
  }
  return true;
}
/** Environment variable names mapped to non-empty texts. */
export function environment(value: unknown): boolean {
  return (
    object(value) &&
    Object.entries(value).every(
      ([name, item]) => /^[A-Za-z_]\w{0,127}$/u.test(name) && text(item, true),
    )
  );
}
/** The exact fields of a command tool; `secretEnvironment` is optional and, when present, valid. */
export function commandKeys(value: Fields): boolean {
  const base = ["kind", "callId", "executable", "argv", "cwd", "why"];
  return "secretEnvironment" in value
    ? keys(value, [...base, "secretEnvironment"]) && environment(value["secretEnvironment"])
    : keys(value, base);
}
