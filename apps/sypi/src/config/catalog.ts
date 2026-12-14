import { createHash } from "node:crypto";
import type { PluginSettingField } from "../../../../packages/protocol/src/schemas/plugin-settings.ts";
import {
  MAX_CATALOG_ENTRIES,
  MAX_CATALOG_TEXT,
  settingRefusal,
  type SettingCatalogEntry,
  type SettingCatalogWire,
  type SettingSource,
} from "../../../../packages/protocol/src/setting-protection.ts";
import type { SettingDefinition, SettingsRegistry } from "./registry.ts";
import type { Settings } from "./settings.ts";

/** Bytes of catalog one policy push may carry, so the rest of the policy always fits the control frame. */
export const CATALOG_BUDGET_BYTES = 786_432;

const clip = (text: string) =>
  text.length <= MAX_CATALOG_TEXT ? text : `${text.slice(0, MAX_CATALOG_TEXT - 1)}\u2026`;
// Metered as pushed (`toWire`), not as held: the fields the wire leaves out cost nothing.
const bytesOf = (entry: SettingCatalogEntry) =>
  Buffer.byteLength(JSON.stringify(toWire(entry))) + 1;

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

function entryOf(
  definition: SettingDefinition,
  shown: string | undefined,
  omit: boolean,
  source: SettingSource,
) {
  const value = omit ? undefined : shown;
  const fallback = shown === undefined ? undefined : textOf(definition.default);
  // Most settings sit at their default; leaving out what is implied keeps the whole catalog inside the push budget.
  return {
    id: definition.id,
    type: definition.type,
    description: clip(definition.description),
    sensitive: definition.sensitive,
    ...(value === undefined ? {} : { value }),
    ...(shown !== undefined && value === undefined ? { valueOmitted: true } : {}),
    ...(fallback === undefined || fallback === shown || fallback.length > MAX_CATALOG_TEXT
      ? {}
      : { default: fallback }),
    ...(shown === undefined || source === "default" ? {} : { source }),
    ...(definition.options === undefined ? {} : { options: definition.options }),
    ...(definition.min === undefined ? {} : { min: definition.min }),
    ...(definition.max === undefined ? {} : { max: definition.max }),
    ...(definition.hot ? {} : { restart: true }),
    live: definition.scopes.includes("live"),
    global: definition.scopes.includes("global"),
  } satisfies SettingCatalogEntry;
}

/**
 * Every registered setting as the runtime lists it for the agent, derived from the registry so a
 * setting added later appears without further code. A setting the agent may not change (sensitive
 * or protected by name) is listed without its value. A value too long to send, or one that would
 * overflow the push's byte budget, is left out and marked `valueOmitted`; a long description is cut
 * off. Settings past the entry cap or the budget are not listed, so one push always fits the frame.
 */
export function settingCatalog(
  registry: SettingsRegistry,
  settings: Settings,
): SettingCatalogEntry[] {
  const entries: SettingCatalogEntry[] = [];
  for (const definition of registry.definitions.slice(0, MAX_CATALOG_ENTRIES)) {
    const { value, source } = settings.effective(definition);
    const shown =
      settingRefusal(definition.id, definition.sensitive) === undefined ? textOf(value) : undefined;
    entries.push(
      entryOf(
        definition,
        shown,
        shown !== undefined && shown.length > MAX_CATALOG_TEXT,
        source.layer,
      ),
    );
  }
  return withinBudget(entries);
}

/**
 * The entries whose wire form fits the push's byte budget, in order. An entry whose value would overflow it
 * loses the value (marked `valueOmitted`); the first that still does not fit ends the list.
 */
export function withinBudget(all: readonly SettingCatalogEntry[]): SettingCatalogEntry[] {
  const entries: SettingCatalogEntry[] = [];
  let bytes = 2;
  for (let entry of all) {
    let size = bytesOf(entry);
    if (bytes + size > CATALOG_BUDGET_BYTES && entry.value !== undefined) {
      const { value: _shown, ...rest } = entry;
      entry = { ...rest, valueOmitted: true };
      size = bytesOf(entry);
    }
    if (bytes + size > CATALOG_BUDGET_BYTES) break;
    entries.push(entry);
    bytes += size;
  }
  return entries;
}

/** What an entry's value is on the wire: its text, `null` when too long to send, `undefined` when refused. */
export const valueOf = (entry: SettingCatalogEntry): string | null | undefined =>
  entry.value ?? (entry.valueOmitted ? null : undefined);

/** Names the static part of the catalog (everything but the values), so a held catalog can be told from a changed one. */
export function catalogRevision(entries: readonly SettingCatalogEntry[]): string {
  const hash = createHash("sha1");
  for (const e of entries)
    hash.update(
      JSON.stringify([
        e.id,
        e.type,
        e.description,
        e.default,
        e.sensitive,
        e.options,
        e.min,
        e.max,
        e.restart,
        e.live,
        e.global,
      ]),
    );
  return hash.digest("hex");
}

/** The entry without the fields that equal their usual value; the runtime fills them back in. */
export function toWire(entry: SettingCatalogEntry): SettingCatalogWire {
  const { sensitive, live, global, ...rest } = entry;
  return {
    ...rest,
    ...(sensitive ? { sensitive: true as const } : {}),
    ...(live ? {} : { live: false as const }),
    ...(global ? {} : { global: false as const }),
  };
}

/** An installed package that declares settings, with what the active profile saved for it. */
export interface PluginSettingsPackage {
  readonly packageId: string;
  readonly name: string;
  readonly fields: readonly PluginSettingField[];
  readonly saved: Readonly<Record<string, unknown>>;
}

const MAX_ID = 128;

/**
 * Package settings as catalog entries `plugins.<package>.<field>`. A field is sensitive (its value
 * hidden, any change refused) unless its manifest says `sensitive: false`. No agent change applies
 * to them yet, so none is offered a layer to go to.
 */
export function pluginCatalog(packages: readonly PluginSettingsPackage[]): SettingCatalogEntry[] {
  return packages.flatMap((pack) =>
    pack.fields.flatMap((field): SettingCatalogEntry[] => {
      const id = `plugins.${pack.packageId}.${field.id}`;
      if (id.length > MAX_ID) return [];
      const current = pack.saved[field.id] ?? ("default" in field ? field.default : undefined);
      const sensitive = field.sensitive !== false;
      const shown = typeof current === "string" ? current : JSON.stringify(current ?? "");
      return [
        {
          id,
          type:
            field.kind === "boolean"
              ? "boolean"
              : field.kind === "integer"
                ? "integer"
                : field.kind === "choice"
                  ? "enum"
                  : "string",
          description: clip(
            `${pack.name}: ${field.label}${field.help === undefined ? "" : `. ${field.help}`}`,
          ),
          sensitive,
          ...(sensitive
            ? {}
            : shown.length <= MAX_CATALOG_TEXT
              ? { value: shown }
              : { valueOmitted: true }),
          ...(field.kind === "choice" ? { options: field.choices } : {}),
          ...(field.kind === "integer" ? { min: field.min, max: field.max } : {}),
          ...(pack.saved[field.id] === undefined ? {} : { source: "profile" as const }),
          live: false,
          global: false,
        },
      ];
    }),
  );
}
