import type { SearchConfig } from "../../config/domains/search.ts";

/** What a file or workspace search found, as the runtime keeps it. */
export interface SearchMatches {
  readonly lines: readonly string[];
  readonly files: number;
  /** Each distinct path matched, in order of first match. */
  readonly paths: readonly string[];
  readonly truncated: boolean;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * The matches of a JSON search result (`{ matches: [{ path, line | offset }] }`) as one line each:
 * `path:line` when the line is known, else the path and byte offset. `undefined` for any other
 * output, which the card draws as the text it is.
 */
export function searchMatches(output: string, t: SearchConfig): SearchMatches | undefined {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    return undefined;
  }
  const list = record(value)?.["matches"];
  if (!Array.isArray(list)) return undefined;
  const paths = new Set<string>();
  const lines = list.flatMap((entry: unknown) => {
    const match = record(entry);
    const path = match?.["path"];
    if (typeof path !== "string") return [];
    paths.add(path);
    const line = match?.["line"];
    if (typeof line === "number") return [`${path}:${line}`];
    const offset = match?.["offset"];
    return [
      t.offsetLabel
        .replace("{path}", path)
        .replace("{offset}", typeof offset === "number" ? String(offset) : ""),
    ];
  });
  return {
    lines,
    files: paths.size,
    paths: [...paths],
    truncated: record(value)?.["truncated"] === true,
  };
}
