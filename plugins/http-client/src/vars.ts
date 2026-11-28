import { randomUUID } from "node:crypto";

const REFERENCE = /\{\{\s*([\w.$-]+)\s*\}\}/gu;

/** Built-in values a request may use without defining them. */
const BUILT_IN: Readonly<Record<string, () => string>> = {
  $uuid: randomUUID,
  $guid: randomUUID,
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoTimestamp: () => new Date().toISOString(),
};

/** `{{name}}` replaced from `scope` (then the built-ins); names with no value are added to `missing` and left as written. */
export function expand(
  text: string,
  scope: Readonly<Record<string, string>>,
  missing: Set<string>,
): string {
  return text.replace(REFERENCE, (whole, name: string) => {
    const value = Object.hasOwn(scope, name) ? scope[name] : BUILT_IN[name]?.();
    if (value === undefined) missing.add(name);
    return value ?? whole;
  });
}

/** The variable names a text refers to, built-ins excluded. */
export function referencedNames(text: string): string[] {
  return [...new Set([...text.matchAll(REFERENCE)].map((match) => match[1] as string))].filter(
    (name) => !(name in BUILT_IN),
  );
}

/** Names that hold credentials belong on the destination's credential, not in plain variables. */
export const SECRET_NAME =
  /token|secret|passw|api[-_.]?key|auth|credential|bearer|cookie|session/iu;
