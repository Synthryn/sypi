const cache = new Map<string, RegExp>();

/** `*` and `?` stay inside one name, `**` crosses folders; everything else matches itself. */
function toRegExp(pattern: string): RegExp {
  const known = cache.get(pattern);
  if (known) return known;
  let source = "";
  for (let at = 0; at < pattern.length; at++) {
    const char = pattern[at] as string;
    if (char === "*" && pattern[at + 1] === "*") {
      source += ".*";
      at++;
      if (pattern[at + 1] === "/") at++;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/gu, "\\$&");
  }
  const expression = new RegExp(`^${source}$`, "u");
  if (cache.size > 256) cache.clear();
  cache.set(pattern, expression);
  return expression;
}

/**
 * Whether the workspace-relative `path` is ignored by one of the patterns. A pattern without a slash
 * is a name that may stand at any depth; one with a slash is a path from the workspace root.
 */
export function ignored(path: string, patterns: readonly string[]): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return patterns.some((pattern) => {
    const rooted = pattern.replace(/^\//u, "").replace(/\/$/u, "");
    if (!pattern.includes("/")) return toRegExp(rooted).test(name);
    // `build/**` also hides `build` itself, not only what is inside it.
    return toRegExp(rooted).test(path) || toRegExp(rooted.replace(/\/\*\*$/u, "")).test(path);
  });
}
