import {
  settingRefusal,
  type SettingCatalogEntry,
} from "../../../../packages/protocol/src/setting-protection.ts";
import type { SettingsRegistry } from "./registry.ts";
import type { Settings } from "./settings.ts";

/**
 * Every registered setting as the runtime lists it for the agent, derived from the registry so a
 * setting added later appears without further code. A setting the agent may not change (sensitive
 * or protected by name) is listed without its value.
 */
export function settingCatalog(
  registry: SettingsRegistry,
  settings: Settings,
): SettingCatalogEntry[] {
  return registry.definitions.map((definition) => {
    const { value } = settings.effective(definition);
    return {
      id: definition.id,
      type: definition.type,
      description: definition.description,
      sensitive: definition.sensitive,
      ...(settingRefusal(definition.id, definition.sensitive) === undefined
        ? { value: typeof value === "string" ? value : JSON.stringify(value) }
        : {}),
      ...(definition.options === undefined ? {} : { options: definition.options }),
      ...(definition.min === undefined ? {} : { min: definition.min }),
      ...(definition.max === undefined ? {} : { max: definition.max }),
      ...(definition.hot ? {} : { restart: true }),
      live: definition.scopes.includes("live"),
      global: definition.scopes.includes("global"),
    };
  });
}
