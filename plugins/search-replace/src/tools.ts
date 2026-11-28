import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { MAX_PATTERN, type Found, type Query } from "./search.ts";

export interface Ask {
  readonly query: Query;
  readonly limit: number;
}

export interface Table {
  readonly type: string;
  readonly summary: string;
  readonly count: number;
  readonly columns: string[];
  readonly rows: string[][];
  readonly truncated: boolean;
}

const KEYS = ["query", "regex", "caseSensitive", "wholeWord", "include", "exclude", "limit"];

export function askOf(input: PluginHostJson, config: Configuration): Ask {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid input");
  for (const key of Object.keys(input)) if (!KEYS.includes(key)) throw new Error("Invalid input");
  const given = input as Record<string, PluginHostJson>;
  const text = (key: string, max: number) => {
    const value = given[key] ?? "";
    if (typeof value !== "string" || value.length > max)
      throw new Error(`${key} must be text of at most ${max} characters`);
    return value;
  };
  const flag = (key: string, fallback: boolean) => {
    const value = given[key];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") throw new Error(`${key} must be true or false`);
    return value;
  };
  const { limit } = given;
  if (limit !== undefined && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1))
    throw new Error("limit must be a whole number from 1 to 100");
  return {
    query: {
      pattern: text("query", MAX_PATTERN),
      regex: flag("regex", config.defaultRegex),
      caseSensitive: flag("caseSensitive", config.defaultCase),
      wholeWord: flag("wholeWord", config.defaultWord),
      include: text("include", 200),
      exclude: text("exclude", 200),
    },
    limit: Math.min(limit ?? config.toolRows, config.toolRows),
  };
}

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** A line of at most 300 characters, windowed around its first match. */
function excerpt(text: string, from: number): string {
  if (text.length <= 300) return text;
  const start = Math.max(0, Math.min(from - 100, text.length - 300));
  return `${start > 0 ? "…" : ""}${text.slice(start, start + 298)}`;
}

/** `search.text`: the lines that match, as rows of path, line and text. */
export function table(found: Found, limit: number): Table {
  const rows: string[][] = [];
  let lines = 0;
  for (const file of found.files)
    for (const hit of file.hits) {
      lines++;
      if (rows.length < limit)
        rows.push([file.path, String(hit.line), excerpt(hit.text, hit.ranges[0]?.[0] ?? 0)]);
    }
  const stopped = found.stopped ? ` Stopped early: ${found.stopped}.` : "";
  return {
    type: "search-text",
    summary:
      found.matches === 0
        ? `No match in ${plural(found.searched, "file")}.${stopped}`
        : `${plural(found.matches, "match", "matches")} on ${plural(lines, "line")} in ${plural(found.files.length, "file")}${lines > rows.length ? `, first ${rows.length} lines shown` : ""}.${stopped}`.slice(
            0,
            600,
          ),
    count: found.matches,
    columns: ["file", "line", "text"],
    rows,
    truncated: lines > rows.length || found.stopped !== undefined,
  };
}
