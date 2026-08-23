import { UIStyleInputError, type ComposedClassName } from "./types.ts";

/** Maximum number of utility tokens one composition may admit. */
export const MAX_CLASS_NAME_TOKENS = 256;
/** Maximum UTF-16 units retained by one composed class list. */
export const MAX_CLASS_NAME_LENGTH = 16_384;
const MAX_CLASS_NAME_DEPTH = 32;

/**
 * A conditional class value accepted by {@link cx}. Strings intentionally
 * remain open here because theme utility aliases are runtime-defined; the
 * canonical style compiler validates every token when the element is built.
 */
export type ClassNameValue = string | false | null | undefined | readonly ClassNameValue[];

/**
 * Compose Tailwind-like utility text without introducing a second style
 * engine. Falsy branches and nested arrays are ignored, whitespace is
 * normalized, and the same bounded compiler boundary is used at render time.
 */
export function cx(...values: readonly ClassNameValue[]): ComposedClassName | undefined {
  const tokens: string[] = [];
  for (const value of values) appendClassNameValue(value, tokens, 0);
  if (tokens.length === 0) return undefined;
  const result = tokens.join(" ");
  if (result.length > MAX_CLASS_NAME_LENGTH) {
    throw new UIStyleInputError({
      code: "style-invalid-value",
      path: "className",
      expected: `at most ${MAX_CLASS_NAME_LENGTH} characters`,
      received: String(result.length),
      remedy: "split the surface into smaller styled elements and retry",
    });
  }
  // The helper has admitted a bounded immutable string; the brand keeps
  // runtime theme aliases usable without widening direct className literals.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- intentional cx authoring boundary
  return result as ComposedClassName;
}

function appendClassNameValue(value: unknown, tokens: string[], depth: number): void {
  if (value === undefined || value === null || value === false) return;
  if (depth > MAX_CLASS_NAME_DEPTH) {
    throw new UIStyleInputError({
      code: "style-invalid-value",
      path: "className",
      expected: `nested class values no deeper than ${MAX_CLASS_NAME_DEPTH}`,
      received: "nested array",
      remedy: "flatten the class value array and retry",
    });
  }
  if (Array.isArray(value)) {
    for (const item of value) appendClassNameValue(item, tokens, depth + 1);
    return;
  }
  if (typeof value !== "string") {
    throw new UIStyleInputError({
      code: "style-invalid-value",
      path: "className",
      expected: "utility text, a conditional value, or an array",
      received: typeof value,
      remedy: "pass utility strings or falsy conditional branches and retry",
    });
  }
  for (const token of value.split(/\s+/u)) {
    if (token.length === 0) continue;
    tokens.push(token);
    if (tokens.length > MAX_CLASS_NAME_TOKENS) {
      throw new UIStyleInputError({
        code: "style-invalid-value",
        path: "className",
        expected: `at most ${MAX_CLASS_NAME_TOKENS} utility tokens`,
        received: String(tokens.length),
        remedy: "split the surface into smaller styled elements and retry",
      });
    }
  }
}
