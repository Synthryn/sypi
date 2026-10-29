import type { SidebarLayoutV1 } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";

export type RailSide = "left" | "right";
export const RAIL_MIN_WIDTH = 16;
export const RAIL_MAX_WIDTH = 40;
export const WORKSPACE_MIN_COLUMNS = 40;
export const RAIL_COLLAPSE_COLUMNS = 60;

export function railPreferences(
  rails?: SidebarLayoutV1["rails"],
): NonNullable<SidebarLayoutV1["rails"]> {
  const normalize = (side: RailSide) => ({
    width: Math.max(
      RAIL_MIN_WIDTH,
      Math.min(RAIL_MAX_WIDTH, Math.floor(rails?.[side].width ?? 20)),
    ),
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
  let left = !compact && occupied.left && !preferences.left.collapsed ? preferences.left.width : 0;
  let right =
    !compact && occupied.right && !preferences.right.collapsed ? preferences.right.width : 0;
  const budget = Math.max(0, columns - WORKSPACE_MIN_COLUMNS);
  // Keep the left rail when two minimum rails cannot fit; neither choice changes saved state.
  if (left && right && budget < RAIL_MIN_WIDTH * 2) right = 0;
  while (left + right > budget) {
    if (right > RAIL_MIN_WIDTH && right >= left) right--;
    else if (left > RAIL_MIN_WIDTH) left--;
    else break;
  }
  return { left, right, content: columns - left - right, compact };
}
