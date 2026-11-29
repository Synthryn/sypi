/**
 * Compact shapes built from Airtable's Web API answers. The host may cut a response at its size cap, so every field
 * is optional on the wire and falls back to "" here.
 */
export type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
/** Text cut to `max` characters with its line breaks kept. */
export const cut = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;

/** "2026-11-20 10:30" in UTC for an ISO timestamp; "" for anything else. */
export const stamp = (iso: string): string =>
  Number.isNaN(Date.parse(iso)) ? "" : new Date(iso).toISOString().slice(0, 16).replace("T", " ");
export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

export interface Base {
  /** `app…`, what every request names. */
  id: string;
  name: string;
  /** none, read, comment, edit, create. */
  permission: string;
}
export interface Field {
  id: string;
  name: string;
  /** Airtable's field type: singleLineText, number, checkbox, singleSelect ... */
  type: string;
}
export interface Table {
  id: string;
  name: string;
  /** The name of the primary field, which names a record. */
  primary: string;
  fields: Field[];
}
export interface AirRecord {
  id: string;
  created: string;
  fields: Json;
}

export function base(value: unknown): Base | undefined {
  const raw = record(value);
  const id = text(raw["id"]);
  return id === ""
    ? undefined
    : { id, name: text(raw["name"]), permission: text(raw["permissionLevel"]) };
}
const field = (value: unknown): Field[] => {
  const raw = record(value);
  const name = text(raw["name"]);
  return name === "" ? [] : [{ id: text(raw["id"]), name, type: text(raw["type"]) }];
};
export function table(value: unknown): Table | undefined {
  const raw = record(value);
  const id = text(raw["id"]);
  if (id === "") return undefined;
  const fields = list(raw["fields"]).flatMap(field);
  const primary = fields.find((one) => one.id === text(raw["primaryFieldId"])) ?? fields[0];
  return {
    id,
    name: text(raw["name"]),
    primary: primary?.name ?? "",
    // The primary field leads: it is what names a row.
    fields: primary ? [primary, ...fields.filter((one) => one !== primary)] : fields,
  };
}
export function airRecord(value: unknown): AirRecord | undefined {
  const raw = record(value);
  const id = text(raw["id"]);
  return id === ""
    ? undefined
    : { id, created: text(raw["createdTime"]), fields: record(raw["fields"]) };
}

/** One field value as a line of text: checkboxes tick, lists join, attachments and people give their name. */
export function cell(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "✓" : "";
  if (Array.isArray(value)) return value.map(cell).filter(Boolean).join(", ");
  if (value && typeof value === "object") {
    const raw = value as Json;
    const named = ["name", "filename", "email", "text", "value", "label"].find(
      (key) => typeof raw[key] === "string" || typeof raw[key] === "number",
    );
    if (named) return cell(raw[named]);
    // A formula or lookup that failed answers {error: "#ERROR!"}.
    return text(raw["error"]) || JSON.stringify(value);
  }
  return "";
}
/** What names a record in a list: its primary field, else its id. */
export const title = (found: AirRecord, primary: string): string =>
  clip(cell(found.fields[primary]), 120) || found.id;
