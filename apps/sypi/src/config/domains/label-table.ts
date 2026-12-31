import { sensitive, textSetting, type SettingDefinition, type ReadSetting } from "../registry.ts";

export const LOADING_LABEL = [
  "Loading text",
  "Waiting for the runtime to list its plugins…",
  "Shown while the runtime is still starting and has not yet listed the installed packages.",
] as const;

/** Labels that word what a person agrees to: a project file cannot set them, or it could hide what is asked. */
const CONSENT =
  /^(?:onboarding\.grants|grants\.(?:mode|unattended|\w+Line$|\w+Scope$)|pluginViews\.showRest$|pluginBundles\.|mcp\.(?:candidate|approve|envSummary|headersSummary)|mcpContext\.(?:consentBanner|operationLine|onceLabel|workspaceLabel|allLabel|confirmRisk)$)/u;

export function labelSettings<const K extends string>(
  domain: string,
  group: string,
  table: Readonly<Record<K, readonly [label: string, fallback: string, description: string]>>,
) {
  const keys = Object.keys(table) as K[];
  const defs = Object.fromEntries(
    keys.map((key) => {
      const [label, fallback, description] = table[key];
      const definition = textSetting({
        id: `${domain}.${key}`,
        default: fallback,
        empty: true,
        description,
        ui: { tab: "Labels", group, label },
      });
      return [key, CONSENT.test(definition.id) ? sensitive(definition) : definition];
    }),
  ) as Record<K, SettingDefinition<string>>;
  return {
    list: Object.values<SettingDefinition<string>>(defs),
    read: (get: ReadSetting) =>
      Object.fromEntries(keys.map((key) => [key, get(defs[key])])) as Record<K, string>,
  };
}
