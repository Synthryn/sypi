import { NotionError, type Notion } from "./api.ts";
import type { Configuration } from "./config.ts";
import { render, toMarkdown, type Segment } from "./markdown.ts";
import {
  databaseTitle,
  day,
  linkOf,
  pageTitle,
  propertyText,
  record,
  text,
  type Json,
} from "./models.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

/** A one-property narrowing of a database query. */
export interface Narrow {
  readonly property: string;
  readonly op: "equals" | "contains" | "auto";
  readonly value: string;
}

export interface PageDoc {
  readonly kind: "page";
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly edited: string;
  /** The page's properties other than its title, as name and shown value. */
  readonly meta: readonly (readonly [string, string])[];
  readonly segments: readonly Segment[];
  readonly markdown: string;
  /** Not all of the page was read: the block cap, the depth cap or the host's size cap was hit. */
  readonly partial: boolean;
}
export interface Row {
  readonly id: string;
  readonly title: string;
  readonly cells: readonly string[];
}
export interface DatabaseDoc {
  readonly kind: "database";
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly edited: string;
  readonly columns: readonly string[];
  readonly rows: readonly Row[];
  /** "Status = Done", or "" when the whole database was listed. */
  readonly narrowed: string;
  readonly more: boolean;
  readonly truncated: boolean;
}
export type Doc = PageDoc | DatabaseDoc;

const COLUMNS = 8;
const SHOWN = 120;
const TEXTUAL = ["title", "rich_text", "url", "email", "phone_number"];

/** Notion's filter object for one property of a database, from the property's type. */
function filterFor(properties: Json, narrow: Narrow): Json {
  const wanted = narrow.property.trim().toLowerCase();
  const name = Object.keys(properties).find((key) => key.toLowerCase() === wanted);
  if (name === undefined)
    throw new NotionError(
      `No property “${narrow.property}”. Properties: ${Object.keys(properties).join(", ") || "none"}.`,
    );
  const type = text(record(properties[name])["type"]);
  const value = narrow.value;
  const op = narrow.op === "auto" ? (TEXTUAL.includes(type) ? "contains" : "equals") : narrow.op;
  const only = (kind: string, test: unknown) => ({ property: name, [kind]: test });
  if (TEXTUAL.includes(type)) return only(type, { [op]: value });
  switch (type) {
    case "select":
    case "status":
      if (op === "contains")
        throw new NotionError(`${name} is a ${type} property; filter it with equals.`);
      return only(type, { equals: value });
    case "multi_select":
      return only(type, { contains: value });
    case "number": {
      if (value.trim() === "" || !Number.isFinite(Number(value)))
        throw new NotionError(`${name} is a number; ${value} is not.`);
      return only(type, { equals: Number(value) });
    }
    case "checkbox":
      return only(type, { equals: ["true", "yes", "1", "checked"].includes(value.toLowerCase()) });
    case "date":
      return only(type, { equals: value });
    case "people":
      return only(type, { contains: value });
    default:
      throw new NotionError(`Filtering by a ${type} property (${name}) is not supported.`);
  }
}

/** How a built filter compares: "contains" or "=". */
const opOf = (filter: Json): string => {
  const kind = Object.keys(filter).find((key) => key !== "property") ?? "";
  return "contains" in record(filter[kind]) ? "contains" : "=";
};

/** The page properties other than the title, up to a dozen with something to show. */
function pageMeta(page: Json): [string, string][] {
  const out: [string, string][] = [];
  for (const [name, prop] of Object.entries(record(page["properties"]))) {
    if (record(prop)["type"] === "title") continue;
    const shown = clipLine(propertyText(prop), 300);
    if (shown !== "") out.push([clipLine(name, 64), shown]);
  }
  return out.slice(0, 12);
}

/** The columns a database table shows: the title first, then the other properties in their order. */
function columnsOf(properties: Json): string[] {
  const entries = Object.entries(properties);
  const title = entries.find(([, prop]) => record(prop)["type"] === "title")?.[0];
  return [
    ...(title === undefined ? [] : [title]),
    ...entries.map(([name]) => name).filter((name) => name !== title),
  ].slice(0, COLUMNS);
}

async function readPage(api: Notion, config: Configuration, page: Json): Promise<PageDoc> {
  const id = text(page["id"]);
  const content = await api.blocks(id, config.readBlocks);
  const segments = render(content.blocks);
  return {
    kind: "page",
    id,
    url: text(page["url"]) || linkOf(id),
    title: pageTitle(page),
    edited: day(page["last_edited_time"]),
    meta: pageMeta(page),
    segments,
    markdown: toMarkdown(segments),
    partial: content.partial,
  };
}

export async function readDatabase(
  api: Notion,
  database: Json,
  narrow: Narrow | undefined,
  limit: number,
): Promise<DatabaseDoc> {
  const id = text(database["id"]);
  const properties = record(database["properties"]);
  const columns = columnsOf(properties);
  const filter = narrow ? filterFor(properties, narrow) : undefined;
  const found = await api.query(id, filter, limit);
  const rows = found.items.map((row): Row => {
    const props = record(row["properties"]);
    return {
      id: text(row["id"]),
      title: pageTitle(row),
      cells: columns.map((name) => clipLine(propertyText(props[name]), SHOWN)),
    };
  });
  return {
    kind: "database",
    id,
    url: text(database["url"]) || linkOf(id),
    title: databaseTitle(database),
    edited: day(database["last_edited_time"]),
    columns,
    rows,
    narrowed: filter ? `${narrow?.property} ${opOf(filter)} ${narrow?.value}` : "",
    more: found.more,
    truncated: found.truncated,
  };
}

/** Opens what a link or id names: a page (its content as Markdown) or a database (its rows, narrowed when asked). */
export async function load(
  api: Notion,
  config: Configuration,
  ref: string,
  narrow?: Narrow,
  limit = config.limit,
): Promise<Doc> {
  const found = await api.resolve(ref, narrow ? "database" : "page");
  if (found.kind === "page") {
    if (narrow) throw new NotionError("A page has no rows to filter; give a database.");
    return readPage(api, config, found.doc);
  }
  return readDatabase(api, found.doc, narrow, limit);
}
