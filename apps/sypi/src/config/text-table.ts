import { textSetting, type SettingDefinition, type SettingUi } from "./registry.ts";

/** One text setting: default value, label in Settings, description. */
export type TextRow = readonly [value: string, label: string, description: string];

export type TextDefinitions<K extends string> = { readonly [Key in K]: SettingDefinition<string> };

/** The applied values of a `textTable`. */
export type TextValues<D> = { readonly [K in keyof D]: string };

/**
 * A domain's text settings (`<table>.<key>`, empty allowed) declared from one table. Every one
 * lands on the Labels page, so renaming what the app says never mixes with configuring it.
 */
export function textTable<K extends string>(
  table: string,
  ui: Omit<SettingUi, "label" | "tab">,
  rows: Readonly<Record<K, TextRow>>,
): TextDefinitions<K> {
  return Object.fromEntries(
    Object.entries<TextRow>(rows).map(([key, [value, label, description]]) => [
      key,
      textSetting({
        id: `${table}.${key}`,
        default: value,
        empty: true,
        description,
        ui: { ...ui, tab: "Labels", label },
      }),
    ]),
  ) as TextDefinitions<K>;
}

export function textValues<D extends Readonly<Record<string, SettingDefinition<string>>>>(
  definitions: D,
  get: <V>(definition: SettingDefinition<V>) => V,
): TextValues<D> {
  return Object.fromEntries(
    Object.entries(definitions).map(([key, definition]) => [key, get(definition)]),
  ) as TextValues<D>;
}
