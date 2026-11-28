import type { Configuration } from "./config.ts";
import type { Found, Group, Hit } from "./search.ts";

/** What every tool returns: a table of groups or matches, the matches with their context as text. */
export interface Result {
  readonly type: string;
  readonly summary: string;
  /** The sources that were read. */
  readonly source: string;
  readonly status: "ok" | "failed" | "refused" | "following";
  readonly columns: string[];
  readonly rows: string[][];
  readonly text: string;
  readonly truncated: boolean;
  readonly scanned: number;
  readonly matches: number;
  /** Distinct messages behind the matches (0 when repeats are not folded). */
  readonly groups: number;
  /** The host's job id of a tail. */
  readonly job: string;
  readonly refused: boolean;
}

export const clip = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value;
export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The output schema's limits: a result past them would be refused as a whole. */
export const blank = (over: Partial<Result>): Result => ({
  type: "logs",
  summary: "",
  source: "",
  status: "ok",
  columns: [],
  rows: [],
  text: "",
  truncated: false,
  scanned: 0,
  matches: 0,
  groups: 0,
  job: "",
  refused: false,
  ...over,
  ...(over.text === undefined ? {} : { text: clip(over.text, 65000) }),
  ...(over.summary === undefined ? {} : { summary: clip(over.summary, 512) }),
  ...(over.source === undefined ? {} : { source: clip(over.source, 512) }),
});

/**
 * What the model sees when a call is refused before anything ran. A failed invocation is shown to it
 * only as "denied by policy", so the reason travels in an ordinary result instead.
 */
export const refusal = (reason: string): Result =>
  blank({ type: "refused", status: "refused", summary: reason, text: reason, refused: true });

const cell = (value: string) => clip(value.replaceAll(/\s+/gu, " "), 200);
export const where = (labels: ReadonlySet<string> | readonly string[]) => {
  const list = [...labels];
  return list.length > 1 ? `${list[0]} +${list.length - 1}` : (list[0] ?? "");
};

export const around = (hit: Hit) =>
  [
    ...hit.before.map((line) => `  | ${line}`),
    `  > ${hit.text}`,
    ...hit.after.map((line) => `  | ${line}`),
  ].join("\n");

const groupHead = (group: Group, at: number) =>
  `#${at + 1} ${group.level || "line"} x${group.count} first ${group.earliest.time || "?"} last ${group.last.time || "?"} [${where(group.labels)}:${group.example.line}]`;

/** Blocks of text, each with its context, until the byte budget is spent. */
function blocks(parts: readonly string[], budget: number): string {
  const out: string[] = [];
  let used = 0;
  for (const part of parts) {
    if (used + part.length > budget) {
      out.push(`… ${parts.length - out.length} more in the table`);
      break;
    }
    out.push(part);
    used += part.length + 1;
  }
  return out.join("\n");
}

export interface Searched {
  readonly found: Found;
  readonly grouped: boolean;
  readonly limit: number;
  readonly sources: readonly string[];
  readonly notes: readonly string[];
  readonly truncated: boolean;
}

/** The result of a search: rows for the card, matches with context for the model. */
export function shape(done: Searched, config: Configuration): Result {
  const { found, grouped, limit } = done;
  const levels = Object.entries(found.levels)
    .map(([level, count]) => `${count} ${level}`)
    .join(", ");
  const notes = done.notes.join("; ");
  const base = {
    source: done.sources.join(", "),
    scanned: found.scanned,
    matches: found.matched,
    truncated: done.truncated,
  };
  if (found.matched === 0)
    return blank({
      ...base,
      summary: `No matches in ${plural(found.scanned, "line")}.${notes === "" ? "" : ` ${notes}.`}`,
      text: notes,
    });
  if (grouped) {
    const shown = found.groups.slice(0, limit);
    const cut = found.groups.length > shown.length;
    return blank({
      ...base,
      truncated: done.truncated || cut,
      groups: found.groups.length,
      columns: ["level", "count", "first seen", "last seen", "message", "source"],
      rows: shown.map((group) => [
        group.level || "-",
        String(group.count),
        cell(group.earliest.time || "-"),
        cell(group.last.time || "-"),
        cell(group.example.entry.message),
        cell(where(group.labels)),
      ]),
      summary: `${plural(found.matched, "match")} in ${plural(found.groups.length, "distinct message")} (${levels})${cut ? `, ${shown.length} shown` : ""}; ${plural(found.scanned, "line")} scanned.${notes === "" ? "" : ` ${notes}.`}`,
      text: blocks(
        shown.map((group, at) => `${groupHead(group, at)}\n${around(group.example)}`),
        config.outputBytes,
      ),
    });
  }
  const shown = found.hits.slice(-limit);
  return blank({
    ...base,
    truncated: done.truncated || found.matched > shown.length,
    columns: ["time", "level", "source", "message"],
    rows: shown.map((hit) => [
      cell(hit.entry.time || "-"),
      hit.entry.level || "-",
      cell(hit.label),
      cell(hit.entry.message),
    ]),
    summary: `${plural(found.matched, "match")} (${levels})${found.matched > shown.length ? `, the last ${shown.length} shown` : ""}; ${plural(found.scanned, "line")} scanned.${notes === "" ? "" : ` ${notes}.`}`,
    text: blocks(
      shown.map(
        (hit) =>
          `${hit.entry.time || "?"} ${hit.entry.level || "line"} [${hit.label}:${hit.line}]\n${around(hit)}`,
      ),
      config.outputBytes,
    ),
  });
}
