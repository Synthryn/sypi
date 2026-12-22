import type { CanvasShape } from "@synthryn/sytui";

/**
 * The six-facet Synthryn mark, copied from the brand source (synthryn-mark.svg): points are in
 * a box centred on x = 0 spanning x -50..50 and y -50..65, so a facet is `x,y x,y x,y`.
 */
const GEM_FACETS = [
  { points: "0,-50 -38,-18 0,-5", fill: "#4A4499" },
  { points: "0,-50 38,-18 0,-5", fill: "#E8623D" },
  { points: "-38,-18 -50,30 0,-5", fill: "#1B1840" },
  { points: "38,-18 50,30 0,-5", fill: "#4A4499" },
  { points: "-50,30 0,65 0,-5", fill: "#8783C9" },
  { points: "50,30 0,65 0,-5", fill: "#1B1840" },
] as const;

export const GEM_SEAM_COLOR = "#F7F5F0";
const GEM_SEAM_WIDTH = 1.5;

const WIDTH = 100;
const HEIGHT = 115;
const LEFT = -50;
const TOP = -50;
/** SyTUI canvas units: 16 logical pixels per cell row, 8 per cell column. */
const PX_PER_ROW = 16;
const PX_PER_COLUMN = 8;

export interface GemLayout {
  readonly columns: number;
  readonly rows: number;
  readonly shapes: readonly CanvasShape[];
}

/** The outline's stroke in logical pixels: a hairline at the header's size, never thinner than one pixel. */
const outlineWidth = (rows: number): number => Math.max(1, rows * 0.6);

/**
 * Canvas shapes for the mark at `rows` terminal rows tall, centred in a canvas `box` rows tall. The seam is stroked in `seam`
 * (default: the brand paper colour) over each facet so adjacent facets read as separate cuts. With `outline` (a colour) the
 * facets are not filled: their edges are stroked in that colour, the brand gem as a line drawing.
 */
export function gemLayout(
  rows: number,
  seam: string = GEM_SEAM_COLOR,
  box: number = rows,
  outline?: string,
): GemLayout {
  // An outline's stroke straddles the facet edges: the mark shrinks by its width so no half of it is cut off at the box.
  const width = outline === undefined ? 0 : outlineWidth(rows);
  const scale = (rows * PX_PER_ROW - width) / HEIGHT;
  const columns = Math.max(1, Math.ceil((WIDTH * scale + width) / PX_PER_COLUMN));
  // Centre the mark in its columns; the drawn width is at most one column under the box.
  const offsetX = (columns * PX_PER_COLUMN - WIDTH * scale) / 2;
  const at = (x: number, y: number): [number, number] => [
    offsetX + (x - LEFT) * scale,
    // Free rows split in pixels, so an odd number of them still centres the mark.
    ((box - rows) * PX_PER_ROW + width) / 2 + (y - TOP) * scale,
  ];
  const shapes = GEM_FACETS.map(({ points, fill }): CanvasShape => {
    const path = points.split(" ").map((pair, index) => {
      const [x = 0, y = 0] = pair.split(",").map(Number);
      return [index === 0 ? "M" : "L", ...at(x, y)] as const;
    });
    if (outline !== undefined)
      return { path: [...path, ["Z"]], stroke: outline, strokeWidth: width, join: "round" };
    return {
      path: [...path, ["Z"]],
      fill,
      stroke: seam,
      strokeWidth: GEM_SEAM_WIDTH * scale,
      join: "round",
    };
  });
  return { columns, rows: box, shapes };
}
