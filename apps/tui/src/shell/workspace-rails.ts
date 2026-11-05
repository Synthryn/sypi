import {
  normalizeSidebarRailWidth,
  type SidebarLayoutV1,
} from "../../../../packages/runtime/src/profiles/appearance-settings.ts";

export type RailSide = "left" | "right";
export const RAIL_MIN_WIDTH = 16;
export const RAIL_MAX_WIDTH = 40;
/** Sessions 28 columns, Inspector 30, as in the design reference. */
export const RAIL_DEFAULT_WIDTH: Readonly<Record<RailSide, number>> = {
  left: 28,
  right: 30,
};
/** A collapsed rail leaves this many columns for its expand control. */
export const RAIL_STRIP_WIDTH = 3;
export const WORKSPACE_MIN_COLUMNS = 40;
export const RAIL_COLLAPSE_COLUMNS = 60;

export function railPreferences(
  rails?: SidebarLayoutV1["rails"],
): NonNullable<SidebarLayoutV1["rails"]> {
  const normalize = (side: RailSide) => ({
    width:
      rails === undefined ? RAIL_DEFAULT_WIDTH[side] : normalizeSidebarRailWidth(rails[side].width),
    collapsed: rails?.[side].collapsed ?? false,
  });
  return { left: normalize("left"), right: normalize("right") };
}

/** Viewport constraints never overwrite the saved preferences. */
export function resolveWorkspaceRails(
  columns: number,
  rows: number,
  rails: SidebarLayoutV1["rails"],
  occupied: Readonly<Record<RailSide, boolean>>,
  comfortable = false,
) {
  const preferences = railPreferences(rails);
  const compact = columns < (comfortable ? 68 : RAIL_COLLAPSE_COLUMNS) || rows < 20;
  const shown = (side: RailSide) => !compact && occupied[side];
  const strip = {
    left: shown("left") && preferences.left.collapsed,
    right: shown("right") && preferences.right.collapsed,
  };
  let left = strip.left ? RAIL_STRIP_WIDTH : shown("left") ? preferences.left.width : 0;
  let right = strip.right ? RAIL_STRIP_WIDTH : shown("right") ? preferences.right.width : 0;
  const budget = Math.max(0, columns - WORKSPACE_MIN_COLUMNS);
  // Keep the left rail when two minimum rails cannot fit; neither choice changes saved state.
  if (left && right && budget < RAIL_MIN_WIDTH * 2) {
    right = 0;
    strip.right = false;
  }
  while (left + right > budget) {
    if (right > RAIL_MIN_WIDTH && right >= left) right--;
    else if (left > RAIL_MIN_WIDTH) left--;
    else break;
  }
  return { left, right, content: columns - left - right, compact, strip };
}
