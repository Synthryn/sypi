import { ConfluenceError, type Confluence, type Found, type Hit } from "./api.ts";
import type { Configuration } from "./config.ts";
import { clip, SPACE_KEY } from "./models.ts";
import { loadPage, type PageDoc } from "./read.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What a read opened, so the panel can show it. */
  readonly doc?: PageDoc;
}

export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new ConfluenceError(`${key} must be text`);
  return value;
}
export function integer(args: Args, key: string, fallback: number, min = 1): number {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < min)
    throw new ConfluenceError(`${key} must be a whole number of at least ${min}`);
  return value as number;
}
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const quoted = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** The CQL for words: text search over pages, in one space when given; no words lists the latest edits. */
export function cqlFor(words: string, space: string): string {
  if (space !== "" && !SPACE_KEY.test(space))
    throw new ConfluenceError(`“${space}” is not a space key such as ENG.`);
  return [
    "type = page",
    ...(space === "" ? [] : [`space = ${quoted(space)}`]),
    ...(words === "" ? [] : [`text ~ ${quoted(words)}`]),
  ]
    .join(" AND ")
    .concat(words === "" ? " ORDER BY lastmodified DESC" : "");
}

export function searchPages(
  api: Confluence,
  config: Configuration,
  words: string,
  space: string,
  limit = config.limit,
): Promise<Found<Hit>> {
  return api.search(cqlFor(words.trim(), space), limit);
}

/** Search pages by words, or by a CQL query: a table with the ids `confluence_read` and `confluence_write` take. */
export async function searchTool(
  args: Args,
  api: Confluence,
  config: Configuration,
): Promise<ToolResult> {
  const query = (str(args, "query") ?? "").trim();
  const cql = (str(args, "cql") ?? "").trim();
  if (cql !== "" && query !== "") throw new ConfluenceError("Give query or cql, not both.");
  const space = (str(args, "space") ?? config.space).trim();
  const limit = integer(args, "limit", config.limit);
  const found =
    cql === "" ? await searchPages(api, config, query, space, limit) : await api.search(cql, limit);
  const what = cql === "" ? (query ? ` for “${query}”` : " (latest edits)") : ` for ${cql}`;
  return {
    output: {
      type: "confluence.search",
      summary: clip(
        `${plural(found.items.length, "result")}${what}${space && cql === "" ? ` in ${space}` : ""}`,
        500,
      ),
      count: found.items.length,
      truncated: found.truncated,
      columns: ["Title", "Space", "Edited", "Id", "Link"],
      rows: found.items
        .slice(0, 50)
        .map((hit) => [
          clip(hit.title, 300),
          hit.space || "–",
          hit.edited || "–",
          hit.id,
          clip(hit.url, 300),
        ]),
      notes: found.more ? [`More than ${limit} match; raise limit or narrow the query.`] : [],
    },
  };
}

/** Read a page (by id or link) as Markdown, from `offset` for at most `readChars` characters. */
export async function readTool(
  args: Args,
  api: Confluence,
  config: Configuration,
): Promise<ToolResult> {
  const offset = integer(args, "offset", 0, 0);
  const doc = await loadPage(api, str(args, "id") ?? "");
  const shown = doc.markdown.slice(offset, offset + config.readChars);
  const end = offset + shown.length;
  const notes: string[] = [];
  if (end < doc.markdown.length)
    notes.push(
      `Showing characters ${offset}–${end} of ${doc.markdown.length}; call again with offset=${end} for the rest.`,
    );
  if (doc.partial)
    notes.push(
      "The host cut the page at its response size cap, so the end is missing; raise the HTTP API connection's response limit to read all of it.",
    );
  return {
    doc,
    output: {
      type: "confluence.page",
      id: doc.id,
      url: doc.url,
      title: clip(doc.title, 300),
      summary: clip(
        `${doc.title}${doc.space ? ` in ${doc.space}` : ""}${doc.edited ? ` (edited ${doc.edited})` : ""}`,
        500,
      ),
      text: shown,
      meta: doc.meta.slice(0, 16).map(([key, value]) => ({ key, value: clip(value, 300) })),
      truncated: doc.partial || end < doc.markdown.length,
      notes: notes.slice(0, 10).map((note) => clip(note, 300)),
    },
  };
}
