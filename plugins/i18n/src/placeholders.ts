/** `%s`, `%d`, `%1$s`, `%(name)s`, `%{name}`: printf and Rails style. Literal `%%` is no placeholder. */
const PERCENT =
  /%%|%\{(\w+)\}|%\((\w+)\)[-+0]*\d*(?:\.\d+)?[sdifuxXeEgGcr]|%(\d+\$)?[-+0]*\d*(?:\.\d+)?[sdifuxXeEgGcr]/gu;

/**
 * The placeholders of a message, sorted: `{name}`, `{{name}}`, `{name, plural, ...}` (only the name; the
 * branches inside are text), `%{name}`, `%s` and friends. A positional one is listed once per use.
 */
export function placeholders(text: string): string[] {
  const found: string[] = [];
  let rest = text.replace(/\{\{\s*([\w.]+)\s*\}\}/gu, (_, name: string) => {
    found.push(`{{${name}}}`);
    return " ";
  });
  rest = rest.replace(PERCENT, (all, rails?: string, named?: string, ordinal?: string) => {
    if (all === "%%") return " ";
    const kind = all.slice(-1);
    found.push(
      rails
        ? `%{${rails}}`
        : named
          ? `%(${named})${kind}`
          : ordinal
            ? `%${ordinal}${kind}`
            : `%${kind}`,
    );
    return " ";
  });
  for (let at = 0; at < rest.length; at++) {
    if (rest[at] !== "{") continue;
    let depth = 1;
    let end = at + 1;
    for (; end < rest.length && depth > 0; end++) {
      if (rest[end] === "{") depth++;
      else if (rest[end] === "}") depth--;
    }
    const name = /^\s*([\w.]+)\s*(?:,|$)/u.exec(rest.slice(at + 1, end - 1))?.[1];
    if (depth === 0 && name !== undefined) found.push(`{${name}}`);
    at = Math.max(at, end - 1);
  }
  return found.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** What differs between a source message's placeholders and a translation's: missing and unexpected ones. */
export function mismatch(source: readonly string[], target: readonly string[]) {
  const left = [...target];
  const missing: string[] = [];
  for (const name of source) {
    const at = left.indexOf(name);
    if (at < 0) missing.push(name);
    else left.splice(at, 1);
  }
  return { missing, unexpected: left };
}
