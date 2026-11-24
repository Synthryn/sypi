/** `providerRequests` -> `provider requests`. */
const words = (key: string): string => key.replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2").toLowerCase();

const flat = (value: unknown): value is Record<string, string | number | boolean | null> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((item) => item === null || typeof item !== "object");

/** The end of the braces that open at `from`, or -1 while they never balance. */
function closing(text: string, from: number): number {
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}" && --depth === 0) return at;
  }
  return -1;
}

/**
 * Text a package wrote with a JSON object inside it (`limits: {"active":2,"queued":8}`), with
 * each flat object set as words (`limits: active 2, queued 8`). Anything that is not valid JSON
 * stays as written.
 */
export function summarizeJson(text: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = text.indexOf("{", at);
    const close = open < 0 ? -1 : closing(text, open);
    if (close < 0) return out + text.slice(at);
    let shown = text.slice(open, close + 1);
    try {
      const value: unknown = JSON.parse(shown);
      if (flat(value)) {
        shown = Object.entries(value)
          .map(([key, item]) => `${words(key)} ${String(item)}`)
          .join(", ");
      }
    } catch {
      // Braces that are not JSON are text.
    }
    out += text.slice(at, open) + shown;
    at = close + 1;
  }
}
