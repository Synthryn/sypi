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
  // This runs on every start: names are compared only where the tables rank neither.
  return definitions
    .map((declared, index) => {
      const definition = place(declared);
      const { tab, group } = definition.ui;
      return {
        definition,
        index,
        tab,
        group,
        tabAt: tabRank.get(tab) ?? SETTINGS_TABS.length,
        groupAt: groupRank.get(tab)?.get(group) ?? Number.MAX_SAFE_INTEGER,
      };
    })
    .toSorted(
      (a, b) =>
        a.tabAt - b.tabAt ||
        (a.tab === b.tab ? 0 : a.tab.localeCompare(b.tab)) ||
        a.groupAt - b.groupAt ||
        (a.group === b.group ? 0 : a.group.localeCompare(b.group)) ||
        a.index - b.index,
    )
    .map(({ definition }) => definition);
}
