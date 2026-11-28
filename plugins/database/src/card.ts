import type { Configuration, Connection } from "./config.ts";
import type { Page } from "./engine.ts";

export interface Meta {
  readonly key: string;
  readonly value: string;
}
/** A result as the table card draws it: a summary, columns and rows of text, facts and notes. */
export interface Card {
  readonly type: "rows" | "schema" | "result";
  readonly summary: string;
  readonly count: number;
  readonly truncated: boolean;
  readonly columns: string[];
  readonly rows: string[][];
  readonly meta: Meta[];
  readonly text: string;
}

export const MAX_COLUMNS = 40;
export const MAX_ROWS = 200;
export const MAX_META = 16;

export const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
/** One cell as one line of text. */
const line = (text: string) => text.replaceAll(/[\r\n\t]+/gu, "↵");

export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

export const via = (connection: Connection): Meta => ({
  key: "connection",
  value: `${connection.id} (${connection.kind}${connection.database === "" ? "" : ` ${connection.database}`})`,
});

/** Cell text for a page: NULL spelled as configured, every cell one clipped line. */
export function cells(page: Page, config: Configuration) {
  const columns = page.columns.slice(0, MAX_COLUMNS).map((name) => clip(line(name), 64));
  const rows = page.rows.map((row) =>
    row
      .slice(0, MAX_COLUMNS)
      .map((cell) => (cell === null ? config.nullText : clip(line(cell), config.cellChars))),
  );
  return { columns, rows, wide: page.columns.length > MAX_COLUMNS };
}

/** Keeps rows while they fit the character budget; returns how many were kept. */
export function fit(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  budget: number,
): number {
  let used = columns.join("").length;
  let kept = 0;
  for (const row of rows) {
    used += row.join("").length + row.length;
    if (used > budget && kept > 0) break;
    kept++;
  }
  return kept;
}

/** A page of a query as a card; `offset` is where the page starts in the full result. */
export function pageCard(
  page: Page,
  config: Configuration,
  connection: Connection,
  offset: number,
  elapsedMs: number,
): Card {
  const shown = cells(page, config);
  const kept = fit(shown.columns, shown.rows, config.outputChars);
  const rows = shown.rows.slice(0, kept);
  const next = offset + kept;
  const more = page.more || kept < shown.rows.length;
  const notes = [
    ...(page.note === "" ? [] : [page.note]),
    ...(kept < shown.rows.length
      ? [`The page was cut to ${kept} rows to stay under outputChars (${config.outputChars}).`]
      : []),
    ...(shown.wide
      ? [`Only the first ${MAX_COLUMNS} columns are shown; select the ones you need.`]
      : []),
    ...(more ? [`More rows follow: call again with offset ${next}.`] : []),
  ];
  const range = rows.length === 0 ? "no rows" : `rows ${offset + 1}-${next}`;
  return {
    type: "rows",
    summary:
      rows.length === 0 && offset === 0
        ? "The query returned no rows."
        : `${range}${more ? ", more follow" : ""}`,
    count: rows.length,
    truncated: more,
    columns: shown.columns,
    rows,
    meta: [
      via(connection),
      { key: "time", value: `${elapsedMs} ms` },
      ...(more ? [{ key: "next", value: `offset ${next}` }] : []),
    ],
    text: notes.join("\n"),
  };
}
