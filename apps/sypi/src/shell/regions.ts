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

/** Which regions the composition shows at this terminal size. */
export function regionsFor(layout: SypiConfig["layout"], columns: number, rows: number): Regions {
  const full = layout.composition === "full";
  const right = full && columns >= layout.rightSidebarMinColumns;
  return {
    header: full,
    left: full && columns >= layout.leftSidebarMinColumns,
    right,
    dock: rows >= layout.condenseRows,
    todosInSidebar: right && layout.todosInSidebar,
  };
}
