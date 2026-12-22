import { sensitive, textSetting, type SettingDefinition } from "../registry.ts";

/** The wording the guided setup forms share while the runtime has not yet listed its packages. */
export const LOADING_LABEL = [
  "Loading text",
  "Waiting for the runtime to list its plugins…",
  "Shown while the runtime is still starting and has not yet listed the installed packages.",
] as const;

/**
 * One text setting per entry of `table`: `[label, default, description]` under `<domain>.<key>`,
 * all on the Labels page. The `onboarding.grants*` ones word a permission question, so a project
 * file cannot set them.
 */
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
      const consent = definition.id.startsWith("onboarding.grants");
      return [key, consent ? sensitive(definition) : definition];
    }),
  ) as Record<K, SettingDefinition<string>>;
  return {
    list: Object.values<SettingDefinition<string>>(defs),
    read: (get: <T>(definition: SettingDefinition<T>) => T) =>
      Object.fromEntries(keys.map((key) => [key, get(defs[key])])) as Record<K, string>,
  };
}
