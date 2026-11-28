import type { Chunk } from "./sources.ts";
import { fingerprint, parseLine, rankOf, RANK, type Entry, type Level } from "./parse.ts";

export interface Query {
  readonly text: string | undefined;
  readonly regex: RegExp | undefined;
  /** The lowest level that matches; `any` matches lines without a level too. */
  readonly level: Level | "any";
  readonly sinceAt: number | undefined;
  readonly group: boolean;
  readonly context: number;
  /** How many matches (or groups) the caller keeps. */
  readonly limit: number;
}

/** One matching line with the lines around it. */
export interface Hit {
  readonly label: string;
  readonly entry: Entry;
  readonly line: number;
  /** The matching line itself. */
  readonly text: string;
  readonly before: readonly string[];
  readonly after: readonly string[];
}

/** Matches whose messages differ only in numbers, ids and quoted values. */
export interface Group {
  readonly level: Level | "";
  count: number;
  readonly example: Hit;
  earliest: Entry;
  last: Entry;
  readonly labels: Set<string>;
}

export interface Found {
  readonly groups: Group[];
  readonly hits: Hit[];
  readonly matched: number;
  readonly scanned: number;
  /** Matches per level, whatever the limit. */
  readonly levels: Readonly<Record<string, number>>;
}

/** A line's text matches when it holds the query text (any case) or the regular expression. */
export function matcher(
  text: string | undefined,
  regex: RegExp | undefined,
): (line: string) => boolean {
  const needle = text?.toLowerCase();
  if (regex) return (line) => regex.test(line.slice(0, 4000));
  if (needle !== undefined && needle !== "") return (line) => line.toLowerCase().includes(needle);
  return () => true;
}

/** A level and time filter over parsed entries. */
export function admits(
  entry: Entry,
  level: Level | "any",
  sinceAt?: number,
  at: number | undefined = entry.at,
): boolean {
  if (rankOf(entry.level) < rankOf(level)) return false;
  return !(sinceAt !== undefined && at !== undefined && at < sinceAt);
}

export function search(
  chunks: readonly Chunk[],
  query: Query,
  redact: (line: string) => string,
  now: number,
): Found {
  const matches = matcher(query.text, query.regex);
  const groups = new Map<string, Group>();
  const hits: Hit[] = [];
  const levels: Record<string, number> = {};
  let matched = 0;
  let scanned = 0;
  const keep = Math.max(query.limit, 1);
  for (const chunk of chunks) {
    const lines = chunk.lines.map(redact);
    scanned += lines.length;
    // A line without a time (a stack frame) is as old as the line before it.
    let carried: number | undefined;
    lines.forEach((line, at) => {
      if (line.trim() === "") return;
      const entry = parseLine(line, now, chunk.style);
      carried = entry.at ?? carried;
      if (!matches(line) || !admits(entry, query.level, query.sinceAt, carried)) return;
      matched++;
      levels[entry.level || "unknown"] = (levels[entry.level || "unknown"] ?? 0) + 1;
      const hit = (): Hit => ({
        label: chunk.label,
        entry,
        line: at + 1,
        text: line,
        before: lines.slice(Math.max(0, at - query.context), at),
        after: lines.slice(at + 1, at + 1 + query.context),
      });
      if (!query.group) {
        hits.push(hit());
        if (hits.length > keep * 2) hits.splice(0, hits.length - keep);
        return;
      }
      const key = `${entry.level}|${fingerprint(entry.message)}`;
      const known = groups.get(key);
      if (known) {
        known.count++;
        known.labels.add(chunk.label);
        if ((entry.at ?? 0) >= (known.last.at ?? 0)) known.last = entry;
        if ((entry.at ?? Infinity) < (known.earliest.at ?? Infinity)) known.earliest = entry;
      } else
        groups.set(key, {
          level: entry.level,
          count: 1,
          example: hit(),
          earliest: entry,
          last: entry,
          labels: new Set([chunk.label]),
        });
    });
  }
  const ordered = [...groups.values()].toSorted(
    (a, b) =>
      b.count - a.count ||
      (b.last.at ?? 0) - (a.last.at ?? 0) ||
      RANK[b.level || "debug"] - RANK[a.level || "debug"],
  );
  return { groups: ordered, hits: hits.slice(-keep), matched, scanned, levels };
}
