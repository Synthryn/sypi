import type { Configuration } from "./config.ts";

export interface Use {
  readonly path: string;
  readonly line: number;
}

/** Translation keys the code asks for, and the stems of keys it builds at run time. */
export interface Usage {
  readonly keys: Map<string, Use>;
  /** `t(`items.${kind}`)`: every key starting with the stem may be used. */
  readonly prefixes: Map<string, Use>;
  /** Code files read; with none there is nothing to compare against. */
  readonly files: number;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** A quoted string: group `open` is the quote, `key` the text; no line breaks. */
const QUOTED = String.raw`(?<open>['"\x60])(?<key>(?:\\.|(?!\k<open>)[^\\\n])*)\k<open>`;
/** Ruby and templates call `t "a.b"` without parentheses. */
const BARE = ["rb", "erb", "haml", "slim"];

/** The expressions that find keys in a file with this extension. */
export function expressions(config: Configuration, extension: string): RegExp[] {
  const names = config.functions.map(escape).join("|");
  const call = names === "" ? [] : [`(?<![\\w$])(?:${names})\\s*\\(\\s*${QUOTED}`];
  const bare =
    names === "" || !BARE.includes(extension) ? [] : [`(?<![\\w$.])(?:${names})\\s+${QUOTED}`];
  const own = [String.raw`\bi18nKey\s*=\s*\{?\s*${QUOTED}`, ...config.patterns];
  return [...call, ...bare, ...own].map((source) => new RegExp(source, "gu"));
}

export interface Found {
  readonly key: string;
  readonly prefix: boolean;
  readonly line: number;
}

/** Keys and stems one file's text asks for. */
export function keysIn(text: string, extension: string, config: Configuration): Found[] {
  const found: Found[] = [];
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  const lineOf = (index: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= index) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  for (const expression of expressions(config, extension))
    for (const match of text.matchAll(expression)) {
      const raw = match.groups?.["key"] ?? match[1];
      if (raw === undefined || raw === "" || raw.length > 300) continue;
      const joined = /^\s*\+/u.test(
        text.slice(match.index + match[0].length, match.index + match[0].length + 40),
      );
      const dynamic = raw.indexOf("${");
      const key = (dynamic >= 0 ? raw.slice(0, dynamic) : raw).replace(/^\./u, "");
      if (key === "") continue;
      found.push({ key, prefix: dynamic >= 0 || joined, line: lineOf(match.index) });
    }
  return found;
}

/** Whether a key matches a `*` pattern. */
export const wildcard = (pattern: string, key: string) =>
  new RegExp(`^${pattern.split("*").map(escape).join(".*")}$`, "u").test(key);
