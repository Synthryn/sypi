import { GROUP_MOVES, SETTING_MOVES } from "./domains/settings-layout-moves.ts";
import { SETTINGS_TABS } from "./domains/settings-layout.ts";
import type { SettingDefinition } from "./registry.ts";

const tabRank = new Map(SETTINGS_TABS.map((spec, index) => [spec.tab, index]));
const groupRank = new Map(
  SETTINGS_TABS.map((spec) => [spec.tab, new Map(spec.groups.map((g, i) => [g, i]))]),
);

/** Settings are compared by identity (`Settings.get`), so a move rewrites the declared `ui` in place instead of copying. */
const place = (definition: SettingDefinition): SettingDefinition => {
  const move =
    SETTING_MOVES[definition.id] ?? GROUP_MOVES[`${definition.ui.tab}|${definition.ui.group}`];
  if (move === undefined) return definition;
  const [tab = definition.ui.tab, group = definition.ui.group] = move.split("|");
  Object.assign(definition.ui, { tab, group });
  return definition;
};

/**
 * Moves each setting to the page and group the Settings sidebar shows it under and lists them in
 * sidebar order, so a group is contiguous. A setting no table mentions keeps the place it declared.
 */
export function arrangeSettings(definitions: readonly SettingDefinition[]): SettingDefinition[] {
  const placed = definitions.map((definition, index) => ({ moved: place(definition), index }));
  return placed
    .toSorted((a, b) => {
      const [x, y] = [a.moved.ui, b.moved.ui];
      return (
        (tabRank.get(x.tab) ?? SETTINGS_TABS.length) -
          (tabRank.get(y.tab) ?? SETTINGS_TABS.length) ||
        x.tab.localeCompare(y.tab) ||
        (groupRank.get(x.tab)?.get(x.group) ?? Number.MAX_SAFE_INTEGER) -
          (groupRank.get(y.tab)?.get(y.group) ?? Number.MAX_SAFE_INTEGER) ||
        x.group.localeCompare(y.group) ||
        a.index - b.index
      );
    })
    .map(({ moved }) => moved);
}
