import type { UIViewport } from "sytui";
import { RAIL_COLLAPSE_COLUMNS } from "../shell/workspace-rails.ts";

export const PLUGIN_SIDE_FRACTION = 0.25;

export function pluginSideRailsVisible(viewport: UIViewport): boolean {
  return viewport.columns >= RAIL_COLLAPSE_COLUMNS && viewport.rows >= 20;
}
/** Side slots and the host must use the same cell-rounded allocation. */
export function pluginHostViewport(
  viewport: UIViewport,
  sides: Readonly<Record<"left" | "right", boolean>>,
): UIViewport {
  const sideColumns = pluginSideRailsVisible(viewport)
    ? Math.floor(viewport.columns * PLUGIN_SIDE_FRACTION)
    : 0;
  return {
    columns: viewport.columns - sideColumns * (Number(sides.left) + Number(sides.right)),
    rows: viewport.rows,
  };
}
