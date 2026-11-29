import { NotionError, type Notion } from "./api.ts";
import type { Configuration } from "./config.ts";
import { clip } from "./models.ts";
import { load, type Doc, type Narrow } from "./read.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What a read opened, so the panel can show it. */
  readonly doc?: Doc;
}

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new NotionError(`${key} must be text`);
  return value;
}
export function integer(args: Args, key: string, fallback: number, min = 1): number {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < min)
    throw new NotionError(`${key} must be a whole number of at least ${min}`);
  return value as number;
}
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Search the workspace: a table of pages and databases with the ids the other tools take. */
export async function searchTool(
  args: Args,
  api: Notion,
  config: Configuration,
): Promise<ToolResult> {
  const query = (str(args, "query") ?? "").trim();
  const kind = str(args, "kind");
  if (kind !== undefined && kind !== "page" && kind !== "database")
    throw new NotionError("kind is page or database");
  const limit = integer(args, "limit", config.limit);
  const found = await api.search(query, kind, limit);
  return {
    output: {
      type: "notion.search",
      summary: clip(
        `${plural(found.items.length, kind ?? "result")}${query ? ` for “${query}”` : " (latest edits)"}`,
        500,
      ),
      count: found.items.length,
      truncated: found.truncated,
      columns: ["Title", "Type", "Edited", "Id", "Link"],
      rows: found.items
        .slice(0, 50)
        .map((hit) => [
          clip(hit.title, 300),
          hit.kind,
          hit.edited || "–",
          hit.id,
          clip(hit.url, 300),
        ]),
      notes: found.more ? [`More than ${limit} match; raise limit or narrow the query.`] : [],
    },
  };
}

/** Read a page as Markdown, or query a database (optionally narrowed by one property). */
export async function readTool(
  args: Args,
  api: Notion,
  config: Configuration,
): Promise<ToolResult> {
  const id = str(args, "id") ?? "";
  const property = str(args, "property")?.trim();
  const equals = str(args, "equals");
  const contains = str(args, "contains");
  let narrow: Narrow | undefined;
  if (property) {
    if ((equals === undefined) === (contains === undefined))
      throw new NotionError("Give exactly one of equals or contains with property.");
    narrow = {
      property,
      op: equals === undefined ? "contains" : "equals",
      value: equals ?? contains ?? "",
    };
  } else if (equals !== undefined || contains !== undefined)
    throw new NotionError("equals and contains need property.");
  const limit = integer(args, "limit", config.limit);
  const offset = integer(args, "offset", 0, 0);
  const doc = await load(api, config, id, narrow, limit);
  const notes: string[] = [];
  if (doc.kind === "database") {
    if (doc.more) notes.push(`More than ${limit} rows match; raise limit or narrow the filter.`);
    return {
      doc,
      output: {
        type: "notion.database",
        id: doc.id,
        url: doc.url,
        title: clip(doc.title, 300),
        summary: clip(
          `${plural(doc.rows.length, "row")} in ${doc.title}${doc.narrowed ? ` (${doc.narrowed})` : ""}`,
          500,
        ),
        text: "",
        meta: [],
        columns: ["Id", ...doc.columns].map((column) => clip(column, 64)),
        rows: doc.rows
          .slice(0, 50)
          .map((row) => [row.id, ...row.cells].map((cell) => clip(cell, 300))),
        truncated: doc.truncated,
        notes,
      },
    };
  }
  const shown = doc.markdown.slice(offset, offset + config.readChars);
  const end = offset + shown.length;
  if (end < doc.markdown.length)
    notes.push(
      `Showing characters ${offset}–${end} of ${doc.markdown.length}; call again with offset=${end} for the rest.`,
    );
  if (doc.partial)
    notes.push(
      "Not all of the page was read (block limit, nesting depth or the host's size cap); nested or later blocks are missing.",
    );
  return {
    doc,
    output: {
      type: "notion.page",
      id: doc.id,
      url: doc.url,
      title: clip(doc.title, 300),
      summary: clip(`${doc.title}${doc.edited ? ` (edited ${doc.edited})` : ""}`, 500),
      text: shown,
      meta: doc.meta.slice(0, 16).map(([key, value]) => ({ key, value })),
      columns: [],
      rows: [],
      truncated: doc.partial || end < doc.markdown.length,
      notes: notes.slice(0, 10).map((note) => clip(note, 300)),
    },
  };
}
