import type { ControlValue } from "../../../protocol/src/session-contract.ts";

/** `value` with each string leaf (object keys excepted) replaced by `change`, in document order. */
export function mapStrings(value: ControlValue, change: (text: string) => string): ControlValue {
  if (typeof value === "string") return change(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, change));
  if (value !== null && typeof value === "object") {
    const copy: { [key: string]: ControlValue | undefined } = {};
    for (const [key, child] of Object.entries(value))
      if (child !== undefined) copy[key] = mapStrings(child, change);
    return copy as ControlValue;
  }
  return value;
}

/** The string leaves of a stored tool result, as the text a request hook may rewrite. */
export function resultStrings(value: ControlValue): string[] {
  const texts: string[] = [];
  mapStrings(value, (text) => (texts.push(text), text));
  return texts;
}

/** `value` with its string leaves swapped for `texts`, which came from `resultStrings` in order. */
export function withResultStrings(value: ControlValue, texts: readonly string[]): ControlValue {
  let at = 0;
  return mapStrings(value, () => texts[at++] ?? "");
}
