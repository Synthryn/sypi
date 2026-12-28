import type { SypiConfig } from "../config/schema.ts";

export interface Regions {
  readonly header: boolean;
  readonly left: boolean;
  readonly right: boolean;
  /** Todo stack and intent line. */
  readonly dock: boolean;
  /** The todo stack lives in the right sidebar rather than above the composer. */
  readonly todosInSidebar: boolean;
  /** A sidebar the person asked for that has no room beside the conversation: drawn over it instead. */
  readonly drawer: "left" | "right" | undefined;
}

/** What the person asked of the sidebars (`app.sidebars`). */
export interface SidebarPrefs {
  readonly left?: boolean | undefined;
  readonly right?: boolean | undefined;
  readonly rightDocked?: boolean | undefined;
}

/**
 * Which regions the Full presentation shows at this terminal size. Focus mode takes the header and both
 * sidebars away whatever the size, and Zen (`zen`) takes only the sidebars away, and keeps the todo stack above the composer if it keeps one.
 * A sidebar is beside the conversation when the width allows it (unless hidden) and a drawer over
 * it when it was asked for without the room.
 */
export function regionsFor(
  layout: SypiConfig["layout"],
  columns: number,
  rows: number,
  focus = false,
  prefs: SidebarPrefs = {},
  zen = false,
): Regions {
  // Zen keeps the header but never draws a sidebar or its drawer.
  const full = !focus && !zen;
  const fitsLeft = columns >= layout.leftSidebarMinColumns;
  const fitsRight = columns >= layout.rightSidebarMinColumns;
  // The right panel stays closed until asked for (the header panels button).
  const right = full && fitsRight && prefs.right === true;
  const left = full && fitsLeft && prefs.left !== false;
  return {
    header: !focus,
    left,
    right,
    dock: rows >= layout.condenseRows,
    todosInSidebar: right && layout.todosInSidebar,
    drawer:
      full && !fitsRight && prefs.right === true && prefs.rightDocked !== true
        ? "right"
        : full && !fitsLeft && prefs.left === true
          ? "left"
          : undefined,
  };
}
