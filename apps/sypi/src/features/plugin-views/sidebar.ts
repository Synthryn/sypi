import type { ContributionRecord } from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginSlotSelection } from "../../../../../packages/protocol/src/plugin-customization-contract.ts";

/** Where a module is drawn: a sidebar, or `home`, the cards of the home dashboard. */
export type SidebarSide = "left" | "right" | "home";

const RANK: Readonly<Record<SidebarSide, number>> = { left: 0, right: 1, home: 2 };

export interface ModulePreference {
  readonly key: string;
  readonly visible: boolean;
  readonly side: SidebarSide;
  readonly position: number;
  readonly expanded: boolean;
}

export interface ModuleDefinition {
  readonly key: string;
  readonly title: string;
  readonly defaultSide: SidebarSide;
  readonly defaultPosition: number;
  readonly defaultExpanded: boolean;
  /** False while nothing registered offers it; it is never drawn then. */
  readonly available: boolean;
  /** Unless the person chose a side for this one, it sits on the side of this module. */
  readonly follows?: string;
}

export interface ModuleSelection {
  readonly definition: ModuleDefinition;
  readonly preference: ModulePreference;
  readonly effectiveVisible: boolean;
}

export const moduleKey = (origin: string, packageId: string, contributionId: string): string =>
  `${origin}/${packageId}/${contributionId}`;

/**
 * The modules in drawing order: left before right, then by position, then by key. A module the
 * person said nothing about keeps its defaults; a choice about a module nothing registers is
 * ignored rather than inventing it. The result shares nothing with its inputs.
 */
export function selectModules(
  preferences: readonly ModulePreference[] | undefined,
  catalogue: readonly ModuleDefinition[],
): readonly ModuleSelection[] {
  const chosen = new Map(preferences?.map((entry) => [entry.key, entry]));
  return catalogue
    .map((definition): ModuleSelection => {
      const own = chosen.get(definition.key);
      const followed =
        definition.follows === undefined ? undefined : chosen.get(definition.follows)?.side;
      const preference: ModulePreference =
        own === undefined
          ? {
              key: definition.key,
              visible: true,
              side: followed ?? definition.defaultSide,
              position: definition.defaultPosition,
              expanded: definition.defaultExpanded,
            }
          : { ...own };
      return {
        definition: { ...definition },
        preference,
        effectiveVisible: preference.visible && definition.available,
      };
    })
    .toSorted((a, b) => {
      const side = RANK[a.preference.side] - RANK[b.preference.side];
      if (side !== 0) return side;
      const position = a.preference.position - b.preference.position;
      if (position !== 0) return position;
      return a.definition.key < b.definition.key ? -1 : a.definition.key > b.definition.key ? 1 : 0;
    });
}

/** Reads the `pluginViews.sidebar` setting; `undefined` when empty or not a list of choices. */
export function parsePreferences(json: string): readonly ModulePreference[] | undefined {
  if (json.trim() === "") return undefined;
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return undefined;
    const read = value.flatMap((entry: unknown): ModulePreference[] => {
      if (entry === null || typeof entry !== "object") return [];
      const { key, visible, side, position, expanded } = entry as Record<string, unknown>;
      if (typeof key !== "string" || (side !== "left" && side !== "right" && side !== "home"))
        return [];
      return [
        {
          key,
          visible: visible !== false,
          side,
          position: typeof position === "number" ? position : 0,
          expanded: expanded !== false,
        },
      ];
    });
    return read;
  } catch {
    return undefined;
  }
}

/** The choices the active profile holds, as module preferences (their order is the position). */
export function preferencesFromLayout(
  layout: readonly PluginSlotSelection[],
): readonly ModulePreference[] {
  return layout.flatMap(({ slot, contents }) =>
    slot === "left" || slot === "right" || slot === "top"
      ? contents.map((item, position) => ({
          key: moduleKey(item.origin, item.packageId, item.contributionId),
          visible: true,
          side: slot === "top" ? "home" : slot,
          position,
          expanded: item.expanded !== false,
        }))
      : [],
  );
}

/** The modules registered layouts offer: those whose components are all registered, too. */
export function catalogueOf(
  records: readonly ContributionRecord[],
  defaults: { readonly side: SidebarSide; readonly expanded: boolean },
): readonly ModuleDefinition[] {
  const eligible = records.filter((record) => record.state === "eligible");
  return eligible.flatMap((record): ModuleDefinition[] => {
    const { descriptor } = record;
    if (descriptor.kind !== "layout") return [];
    const whole = descriptor.components.every((id) =>
      eligible.some(
        (other) =>
          other.descriptor.kind === "component" &&
          other.key.origin === record.key.origin &&
          other.key.packageId === record.key.packageId &&
          other.key.generation === record.key.generation &&
          other.key.contributionId === id,
      ),
    );
    const { slot, position } = descriptor.placement;
    return [
      {
        key: moduleKey(record.key.origin, record.key.packageId, record.key.contributionId),
        title: `${record.key.packageId}/${record.key.contributionId}`,
        defaultSide:
          slot === "top" ? "home" : slot === "left" || slot === "right" ? slot : defaults.side,
        defaultPosition: position,
        defaultExpanded: defaults.expanded,
        available: whole,
      },
    ];
  });
}
