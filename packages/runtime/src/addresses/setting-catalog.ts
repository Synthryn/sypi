import {
  MAX_CATALOG_ENTRIES,
  MAX_CATALOG_TEXT,
  SETTING_SOURCES,
  SETTING_TYPES,
  settingRefusal,
  type SettingSource,
  type SettingCatalogEntry,
  type SettingCatalogPush,
  type SettingValuesPush,
} from "../../../protocol/src/setting-protection.ts";
import type { SettingEntry } from "./types.ts";

const MAX_ID = 128;
const MAX_TEXT = MAX_CATALOG_TEXT;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;
const isSource = (value: unknown): value is SettingSource =>
  SETTING_SOURCES.includes(value as SettingSource);
const optional = (value: unknown, ok: (v: unknown) => boolean): boolean =>
  value === undefined || ok(value);

function validEntry(entry: unknown): entry is SettingCatalogPush["entries"][number] {
  return (
    isRecord(entry) &&
    isText(entry["id"], MAX_ID) &&
    entry["id"] !== "" &&
    SETTING_TYPES.includes(entry["type"] as SettingCatalogEntry["type"]) &&
    isText(entry["description"], MAX_TEXT) &&
    optional(entry["sensitive"], (v) => v === true) &&
    optional(entry["live"], (v) => v === false) &&
    optional(entry["global"], (v) => v === false) &&
    optional(entry["value"], (v) => isText(v, MAX_TEXT)) &&
    optional(entry["default"], (v) => isText(v, MAX_TEXT)) &&
    optional(entry["source"], isSource) &&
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

/** Where a layer's value lives, in the words the agent reads. */
const SOURCE_WORDS: Readonly<Record<SettingSource, string>> = {
  default: "the built-in default",
  global: "the user's settings file",
  project: "the project's settings",
  profile: "the profile's settings",
  live: "a change made in this window",
};

/**
 * The entry with what the wire leaves out filled in: a missing `source` is the built-in default,
 * and a setting at its default sent no `default`, so the value is it.
 */
function settled(entry: SettingCatalogEntry): SettingCatalogEntry {
  const source = entry.source ?? "default";
  const fallback = entry.default ?? (source === "default" ? entry.value : undefined);
  return {
    ...entry,
    source,
    ...(fallback === undefined ? {} : { default: fallback }),
  };
}

/** One setting as an `@settings` row; a refused setting's value is never shown. */
function rowOf(entry: SettingCatalogEntry): SettingEntry {
  return {
    key: entry.id,
    value:
      settingRefusal(entry.id, entry.sensitive) !== undefined
        ? "(hidden)"
        : (entry.value ?? (entry.valueOmitted ? "(too long to show)" : "(hidden)")),
    source: SOURCE_WORDS[entry.source ?? "default"],
    catalog: entry,
  };
}

/** The held catalog: its revision and the `@settings` rows. */
export interface HeldCatalog {
  readonly revision: string;
  readonly rows: readonly SettingEntry[];
}

const validRevision = (value: unknown): value is string => isText(value, 64) && value !== "";

/**
 * The client's full catalog as `@settings` rows, or undefined when it is not a revision and a list.
 * A malformed entry (and any beyond the entry cap) is left out rather than failing the whole policy
 * push, so one bad setting never costs the redaction, approval and transport settings sent with it.
 */
export function catalogSettings(raw: unknown): HeldCatalog | undefined {
  if (!isRecord(raw) || !validRevision(raw["revision"]) || !Array.isArray(raw["entries"]))
    return undefined;
  return {
    revision: raw["revision"],
    rows: raw["entries"]
      .slice(0, MAX_CATALOG_ENTRIES)
      .filter(validEntry)
      .map((entry) =>
        rowOf(
          settled({
            ...entry,
            sensitive: entry.sensitive ?? false,
            live: entry.live ?? true,
            global: entry.global ?? true,
          }),
        ),
      ),
  };
}

/** A value delta for the catalog with `revision`, or undefined when it is malformed. */
export function catalogValues(
  raw: unknown,
): (SettingValuesPush & { values: Record<string, string | null> }) | undefined {
  if (!isRecord(raw) || !validRevision(raw["revision"]) || !isRecord(raw["values"]))
    return undefined;
  const entries = Object.entries(raw["values"]);
  if (
    entries.length > MAX_CATALOG_ENTRIES ||
    !entries.every(([id, v]) => id.length <= MAX_ID && (v === null || isText(v, MAX_TEXT)))
  )
    return undefined;
  const sources = raw["sources"];
  if (
    sources !== undefined &&
    (!isRecord(sources) ||
      Object.keys(sources).length > MAX_CATALOG_ENTRIES ||
      !Object.values(sources).every(isSource))
  )
    return undefined;
  return {
    revision: raw["revision"],
    values: Object.fromEntries(entries) as Record<string, string | null>,
    ...(sources === undefined ? {} : { sources: sources as Record<string, SettingSource> }),
  };
}

/** The held rows with the changed values in place; an id the catalog does not list is ignored. */
export function withValues(
  rows: readonly SettingEntry[],
  values: Readonly<Record<string, string | null>>,
  sources: Readonly<Record<string, SettingSource>> = {},
): SettingEntry[] {
  return rows.map((row) => {
    const { catalog } = row;
    const next =
      catalog !== undefined && Object.hasOwn(values, catalog.id) ? values[catalog.id] : undefined;
    if (catalog === undefined || next === undefined) return row;
    const { value: _old, valueOmitted: _flag, ...rest } = catalog;
    const source = sources[catalog.id] ?? catalog.source;
    const moved = source === undefined ? rest : { ...rest, source };
    return rowOf(next === null ? { ...moved, valueOmitted: true } : { ...moved, value: next });
  });
}

/** The type and allowed values of a setting in a few words, e.g. `integer 0 to 3600`. */
export function describeShape(entry: SettingCatalogEntry): string {
  if (entry.type === "enum") return `one of ${(entry.options ?? []).join(", ")}`;
  if (entry.type === "integer") return `integer ${entry.min} to ${entry.max}`;
  if (entry.type === "object") return "structured; one line of JSON";
  return entry.type;
}
