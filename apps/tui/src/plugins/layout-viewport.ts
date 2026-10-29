import type { UIViewport } from "sytui";

export const PLUGIN_SIDE_FRACTION = 0.25;

/** Side slots and the host must use the same cell-rounded allocation. */
export function pluginHostViewport(
  viewport: UIViewport,
  sides: Readonly<Record<"left" | "right", boolean>>,
): UIViewport {
  const sideColumns = Math.floor(viewport.columns * PLUGIN_SIDE_FRACTION);
  return {
    columns: viewport.columns - sideColumns * (Number(sides.left) + Number(sides.right)),
    rows: viewport.rows,
  };
}
