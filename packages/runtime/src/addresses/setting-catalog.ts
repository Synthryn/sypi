import {
  MAX_CATALOG_ENTRIES,
  MAX_CATALOG_TEXT,
  SETTING_TYPES,
  settingRefusal,
  type SettingCatalogEntry,
} from "../../../protocol/src/setting-protection.ts";
import type { SettingEntry } from "./types.ts";

const MAX_ID = 128;
const MAX_TEXT = MAX_CATALOG_TEXT;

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
    optional(entry["valueOmitted"], (v) => typeof v === "boolean") &&
    optional(entry["min"], (v) => typeof v === "number") &&
    optional(entry["max"], (v) => typeof v === "number") &&
    optional(entry["restart"], (v) => typeof v === "boolean")
  );
}

/**
 * The client's catalog as `@settings` rows, or undefined when it is not a list. A malformed entry
 * (and any beyond the entry cap) is left out rather than failing the whole policy push, so one bad
 * setting never costs the redaction, approval and transport settings sent with it. A refused
 * setting's value is never shown.
 */
export function catalogSettings(raw: unknown): SettingEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .slice(0, MAX_CATALOG_ENTRIES)
    .filter(validEntry)
    .map((entry) => ({
      key: entry.id,
      value:
        settingRefusal(entry.id, entry.sensitive) !== undefined
          ? "(hidden)"
          : (entry.value ?? (entry.valueOmitted ? "(too long to show)" : "(hidden)")),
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
