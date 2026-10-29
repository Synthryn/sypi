export type SidebarSide = "left" | "right";

export type SidebarModulePreference = Readonly<{
  key: string;
  visible: boolean;
  side: SidebarSide;
  position: number;
  expanded: boolean;
}>;

export type SidebarModuleDefinition = Readonly<{
  key: string;
  title: string;
  defaultSide: SidebarSide;
  defaultPosition: number;
  defaultExpanded: boolean;
  available: boolean;
}>;

export type SidebarModuleSelection = Readonly<{
  definition: SidebarModuleDefinition;
  preference: SidebarModulePreference;
  effectiveVisible: boolean;
}>;

export const CORE_SIDEBAR_MODULES: readonly SidebarModuleDefinition[] = Object.freeze([
  Object.freeze<SidebarModuleDefinition>({
    key: "core.runtime-context",
    title: "Runtime context",
    defaultSide: "left",
    defaultPosition: 0,
    defaultExpanded: true,
    available: true,
  }),
  Object.freeze<SidebarModuleDefinition>({
    key: "core.approvals",
    title: "Approval summary",
    defaultSide: "left",
    defaultPosition: 1,
    defaultExpanded: true,
    available: true,
  }),
]);

/** `undefined` means no preferences; callers must handle unreadable saved data. */
export function selectSidebarModules(
  preferences: readonly SidebarModulePreference[] | undefined,
  catalogue: readonly SidebarModuleDefinition[] = CORE_SIDEBAR_MODULES,
): readonly SidebarModuleSelection[] {
  return catalogue
    .map((definition) => {
      const suppliedPreference = preferences?.find(
        (preference) => preference.key === definition.key,
      );
      const preference: SidebarModulePreference =
        suppliedPreference === undefined
          ? {
              key: definition.key,
              visible: true,
              side:
                definition.key === "core.approvals"
                  ? (preferences?.find((entry) => entry.key === "core.runtime-context")?.side ??
                    definition.defaultSide)
                  : definition.defaultSide,
              position: definition.defaultPosition,
              expanded: definition.defaultExpanded,
            }
          : {
              key: suppliedPreference.key,
              visible: suppliedPreference.visible,
              side: suppliedPreference.side,
              position: suppliedPreference.position,
              expanded: suppliedPreference.expanded,
            };
      return {
        definition: {
          key: definition.key,
          title: definition.title,
          defaultSide: definition.defaultSide,
          defaultPosition: definition.defaultPosition,
          defaultExpanded: definition.defaultExpanded,
          available: definition.available,
        },
        preference,
        effectiveVisible: preference.visible && definition.available,
      };
    })
    .toSorted((left, right) => {
      const sideOrder =
        (left.preference.side === "left" ? 0 : 1) - (right.preference.side === "left" ? 0 : 1);
      if (sideOrder !== 0) return sideOrder;

      const positionOrder = left.preference.position - right.preference.position;
      if (positionOrder !== 0) return positionOrder;

      return left.definition.key < right.definition.key
        ? -1
        : left.definition.key > right.definition.key
          ? 1
          : 0;
    });
}
