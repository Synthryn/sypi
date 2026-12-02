import {
  SETTING_TYPES,
  settingRefusal,
  type SettingCatalogEntry,
} from "../../../protocol/src/setting-protection.ts";
import type { SettingEntry } from "./types.ts";

const MAX_ENTRIES = 4096;
const MAX_ID = 128;
const MAX_TEXT = 8192;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;
const optional = (value: unknown, ok: (v: unknown) => boolean): boolean =>
  value === undefined || ok(value);

function validEntry(entry: unknown): entry is SettingCatalogEntry {
  return (
    isRecord(entry) &&
    isText(entry["id"], MAX_ID) &&
    entry["id"] !== "" &&
    SETTING_TYPES.includes(entry["type"] as SettingCatalogEntry["type"]) &&
    isText(entry["description"], MAX_TEXT) &&
    typeof entry["sensitive"] === "boolean" &&
    typeof entry["live"] === "boolean" &&
    typeof entry["global"] === "boolean" &&
    optional(entry["value"], (v) => isText(v, MAX_TEXT)) &&
    optional(
      entry["options"],
      (v) => Array.isArray(v) && v.length <= 256 && v.every((o) => isText(o, MAX_ID)),
    ) &&
    optional(entry["min"], (v) => typeof v === "number") &&
    optional(entry["max"], (v) => typeof v === "number") &&
    optional(entry["restart"], (v) => typeof v === "boolean")
  );
}

/** The client's catalog as `@settings` rows, or undefined when it is malformed. A refused setting's value is never shown. */
export function catalogSettings(raw: unknown): SettingEntry[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_ENTRIES || !raw.every(validEntry)) return undefined;
  return raw.map((entry) => ({
    key: entry.id,
    value:
      entry.value === undefined || settingRefusal(entry.id, entry.sensitive) !== undefined
        ? "(hidden)"
        : entry.value,
    source: "client settings",
    catalog: entry,
  }));
}

/** The type and allowed values of a setting in a few words, e.g. `integer 0 to 3600`. */
export function describeShape(entry: SettingCatalogEntry): string {
  if (entry.type === "enum") return `one of ${(entry.options ?? []).join(", ")}`;
  if (entry.type === "integer") return `integer ${entry.min} to ${entry.max}`;
  if (entry.type === "object") return "structured; one line of JSON";
  return entry.type;
}
