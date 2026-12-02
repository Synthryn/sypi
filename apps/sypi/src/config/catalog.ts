import {
  MAX_CATALOG_ENTRIES,
  MAX_CATALOG_TEXT,
  settingRefusal,
  type SettingCatalogEntry,
} from "../../../../packages/protocol/src/setting-protection.ts";
import type { SettingDefinition, SettingsRegistry } from "./registry.ts";
import type { Settings } from "./settings.ts";

/** Bytes of catalog one policy push may carry, so the rest of the policy always fits the control frame. */
export const CATALOG_BUDGET_BYTES = 786_432;

const clip = (text: string) =>
  text.length <= MAX_CATALOG_TEXT ? text : `${text.slice(0, MAX_CATALOG_TEXT - 1)}\u2026`;
const bytesOf = (entry: SettingCatalogEntry) => Buffer.byteLength(JSON.stringify(entry)) + 1;

function entryOf(definition: SettingDefinition, shown: string | undefined, omit: boolean) {
  const value = omit ? undefined : shown;
  return {
    id: definition.id,
    type: definition.type,
    description: clip(definition.description),
    sensitive: definition.sensitive,
    ...(value === undefined ? {} : { value }),
    ...(shown !== undefined && value === undefined ? { valueOmitted: true } : {}),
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
  let bytes = 2;
  for (const definition of registry.definitions.slice(0, MAX_CATALOG_ENTRIES)) {
    const { value } = settings.effective(definition);
    const shown =
      settingRefusal(definition.id, definition.sensitive) === undefined
        ? typeof value === "string"
          ? value
          : JSON.stringify(value)
        : undefined;
    let entry = entryOf(definition, shown, shown !== undefined && shown.length > MAX_CATALOG_TEXT);
    let size = bytesOf(entry);
    if (bytes + size > CATALOG_BUDGET_BYTES && entry.value !== undefined) {
      entry = entryOf(definition, shown, true);
      size = bytesOf(entry);
    }
    if (bytes + size > CATALOG_BUDGET_BYTES) break;
    entries.push(entry);
    bytes += size;
  }
  return entries;
}
