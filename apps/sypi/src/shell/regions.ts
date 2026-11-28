import type { SypiConfig } from "../config/schema.ts";

export interface Regions {
  readonly header: boolean;
  readonly left: boolean;
  readonly right: boolean;
  /** Todo stack and intent line. */
  readonly dock: boolean;
  /** The todo stack lives in the right sidebar rather than above the composer. */
  readonly todosInSidebar: boolean;
}

/**
 * Which regions the composition shows at this terminal size. Zen mode takes the header and both
 * sidebars away whatever the size, and keeps the todo stack above the composer if it keeps one.
 */
export function regionsFor(
  layout: SypiConfig["layout"],
  columns: number,
  rows: number,
  zen = false,
): Regions {
  const full = layout.composition === "full";
  const right = full && !zen && columns >= layout.rightSidebarMinColumns;
  return {
    header: full && !zen,
    left: full && !zen && columns >= layout.leftSidebarMinColumns,
    right,
    dock: rows >= layout.condenseRows,
    todosInSidebar: right && layout.todosInSidebar,
  };
}
