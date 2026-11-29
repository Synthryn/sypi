/**
 * Compact readers for Notion's JSON. The host may cut a response at its size cap, so every field is
 * optional on the wire and falls back to "" (or an empty list) here.
 */
export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The plain text of a rich-text array. */
export const plain = (rich: unknown): string =>
  list(rich)
    .map((item) => text(record(item)["plain_text"]))
    .join("");

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const UUID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/giu;
/** A page or database id from a bare id or a notion.so link, in the dashed form the API returns. */
export function idOf(input: string): string | undefined {
  const [path = ""] = input.trim().split(/[?#]/u);
  const found = path.match(UUID)?.at(-1);
  if (!found) return undefined;
  const hex = found.replaceAll("-", "").toLowerCase();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
/** The link Notion opens for an id. */
export const linkOf = (id: string): string => `https://www.notion.so/${id.replaceAll("-", "")}`;

/** A page's title: the value of its one `title` property. */
export function pageTitle(page: Json): string {
  for (const prop of Object.values(record(page["properties"])))
    if (record(prop)["type"] === "title") return plain(record(prop)["title"]) || "Untitled";
  return "Untitled";
}
export const databaseTitle = (database: Json): string => plain(database["title"]) || "Untitled";

const names = (items: unknown): string =>
  list(items)
    .map((item) => text(record(item)["name"]))
    .filter((name) => name !== "")
    .join(", ");
const when = (value: unknown): string => {
  const date = record(value);
  const start = text(date["start"]);
  const end = text(date["end"]);
  return end ? `${start} → ${end}` : start;
};

const scalar = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";

/** What a property shows as one line of text. */
export function propertyText(property: unknown): string {
  const prop = record(property);
  const type = text(prop["type"]);
  const value = prop[type];
  switch (type) {
    case "title":
    case "rich_text":
      return plain(value);
    case "number":
      return typeof value === "number" ? String(value) : "";
    case "select":
    case "status":
      return text(record(value)["name"]);
    case "multi_select":
      return names(value);
    case "date":
      return when(value);
    case "checkbox":
      return value === true ? "yes" : "no";
    case "url":
    case "email":
    case "phone_number":
    case "created_time":
    case "last_edited_time":
      return text(value);
    case "people":
    case "files":
      return names(value);
    case "created_by":
    case "last_edited_by":
      return text(record(value)["name"]);
    case "relation":
      return list(value).length === 0 ? "" : `${list(value).length} linked`;
    case "unique_id": {
      const id = record(value);
      return `${text(id["prefix"])}${text(id["prefix"]) ? "-" : ""}${scalar(id["number"])}`;
    }
    case "formula": {
      const result = record(value);
      const kind = text(result["type"]);
      return kind === "date" ? when(result[kind]) : scalar(result[kind]);
    }
    case "rollup": {
      const result = record(value);
      const kind = text(result["type"]);
      return kind === "array"
        ? `${list(result[kind]).length} items`
        : kind === "date"
          ? when(result[kind])
          : scalar(result[kind]);
    }
    default:
      return "";
  }
}

/** The day of an ISO timestamp, as lists show it. */
export const day = (value: unknown): string => text(value).slice(0, 10);
