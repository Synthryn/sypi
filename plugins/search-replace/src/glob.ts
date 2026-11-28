/** A glob in the .gitignore style: no `/` matches a name at any depth, a `/` anchors it to the root. */
export interface Glob {
  readonly negate: boolean;
  readonly dirOnly: boolean;
  readonly anchored: boolean;
  readonly regex: RegExp;
}

const SPECIAL = /[.+^$()|\\]/u;

/** `*`, `**`, `?`, `[..]` and `{a,b}` to a regular expression source for one posix path. */
function source(glob: string): string {
  let out = "";
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        i += slash ? 2 : 1;
        out += slash ? "(?:.*/)?" : ".*";
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end < 0) out += "\\[";
      else {
        const body = glob
          .slice(i + 1, end)
          .replace(/^!/u, "^")
          .replaceAll("\\", "\\\\");
        out += `[${body}]`;
        i = end;
      }
    } else if (c === "{") {
      braces++;
      out += "(?:";
    } else if (c === "}" && braces > 0) {
      braces--;
      out += ")";
    } else if (c === "," && braces > 0) out += "|";
    else if (c === "\\" && i + 1 < glob.length) out += `\\${glob.charAt(++i)}`;
    else out += SPECIAL.test(c) ? `\\${c}` : c;
  }
  return out + ")".repeat(braces);
}

export function compileGlob(text: string, negatable = false): Glob | undefined {
  let line = text.trim();
  if (line === "" || (negatable && line.startsWith("#"))) return undefined;
  const negate = negatable && line.startsWith("!");
  if (negate) line = line.slice(1);
  else if (negatable && line.startsWith("\\")) line = line.slice(1);
  const dirOnly = line.endsWith("/");
  if (dirOnly) line = line.slice(0, -1);
  const anchored = line.includes("/");
  if (line.startsWith("/")) line = line.slice(1);
  if (line === "") return undefined;
  try {
    return { negate, dirOnly, anchored, regex: new RegExp(`^${source(line)}$`, "u") };
  } catch {
    return undefined;
  }
}

/** Whether the glob matches this path (relative to where the glob lives) or the name that ends it. */
export function matches(glob: Glob, path: string, isDir: boolean): boolean {
  if (glob.dirOnly && !isDir) return false;
  return glob.regex.test(glob.anchored ? path : path.slice(path.lastIndexOf("/") + 1));
}

/** A path is covered when the glob matches it or any folder above it. */
export function covers(glob: Glob, path: string): boolean {
  const parts = path.split("/");
  for (let n = 1; n <= parts.length; n++)
    if (matches(glob, parts.slice(0, n).join("/"), n < parts.length)) return true;
  return false;
}

/** The globs of a typed list: separated by commas or white space, but a comma inside braces stays. */
export function globList(text: string): Glob[] {
  const items: string[] = [];
  let depth = 0;
  let current = "";
  for (const c of text) {
    if (c === "{") depth++;
    if (c === "}" && depth > 0) depth--;
    if ((c === "," && depth === 0) || /\s/u.test(c)) {
      items.push(current);
      current = "";
    } else current += c;
  }
  items.push(current);
  return items.flatMap((item) => compileGlob(item) ?? []);
}

/** The last matching rule decides, as in .gitignore; the rules run from the outermost folder in. */
export interface Rules {
  readonly base: string;
  readonly globs: readonly Glob[];
}
export function ignored(rules: readonly Rules[], path: string, isDir: boolean): boolean {
  let out = false;
  for (const { base, globs } of rules) {
    const rel = base === "" ? path : path.slice(base.length + 1);
    for (const glob of globs) if (matches(glob, rel, isDir)) out = !glob.negate;
  }
  return out;
}

export const parseIgnore = (text: string): Glob[] =>
  text.split(/\r?\n/u).flatMap((line) => compileGlob(line.replace(/(?<!\\)\s+$/u, ""), true) ?? []);
