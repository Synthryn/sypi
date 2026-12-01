import {
  ellipse,
  measure,
  type Canvas,
  type Point,
} from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import type { FlowEdge } from "./flow-parse.ts";
import type { Size } from "./shapes.ts";
import type { Look } from "./scene.ts";

/** `points` without the last `length` units of the path. */
function trimEnd(points: readonly Point[], length: number): Point[] {
  const out = [...points];
  let left = length;
  while (out.length > 1 && left > 0) {
    const a = out[out.length - 2] as Point;
    const b = out[out.length - 1] as Point;
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (size > left) {
      const t = (size - left) / size;
      out[out.length - 1] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      return out;
    }
    left -= size;
    out.pop();
  }
  return out;
}

export function paintEdge(
  canvas: Canvas,
  path: readonly Point[],
  edge: FlowEdge,
  look: Look,
  s: number,
): void {
  const { palette } = look;
  const width = (edge.line === "thick" ? 1.7 : 0.9) * s;
  const color = { color: edge.line === "thick" ? palette.ink : palette.subtle };
  const dash: readonly [number, number] | undefined =
    edge.line === "dotted" ? [2.6 * s, 2.2 * s] : undefined;
  const head = 5.2 * s;
  const reserve = (end: FlowEdge["head"]) =>
    end === "arrow" ? head * 0.9 : end === "none" ? 0 : 3 * s;
  const forward = trimEnd(path, reserve(edge.head));
  const both = trimEnd(forward.toReversed(), reserve(edge.tail)).toReversed();
  canvas.line(both, width, color, dash);
  endMark(canvas, path, edge.head, color, head, s, look);
  endMark(canvas, path.toReversed(), edge.tail, color, head, s, look);
}

/** The mark at the last point of `path`. */
function endMark(
  canvas: Canvas,
  path: readonly Point[],
  kind: FlowEdge["head"],
  paint: { color: string },
  head: number,
  s: number,
  look: Look,
): void {
  if (kind === "none") return;
  const tip = path.at(-1);
  const first = path[0];
  if (tip === undefined || first === undefined) return;
  const before =
    path.findLast((p) => Math.hypot(p[0] - tip[0], p[1] - tip[1]) > head * 0.5) ?? first;
  const dx = tip[0] - before[0];
  const dy = tip[1] - before[1];
  if (kind === "arrow") return canvas.arrow(tip, dx, dy, head, paint);
  const length = Math.hypot(dx, dy) || 1;
  const centre: Point = [tip[0] - (dx / length) * 2.5 * s, tip[1] - (dy / length) * 2.5 * s];
  if (kind === "circle") {
    canvas.shape(
      ellipse(centre[0], centre[1], 2.2 * s, 2.2 * s),
      [centre[0] - 3 * s, centre[1] - 3 * s, centre[0] + 3 * s, centre[1] + 3 * s],
      { color: look.palette.canvas },
      { paint, width: 0.9 * s },
    );
    return;
  }
  const r = 2 * s;
  canvas.line(
    [
      [centre[0] - r, centre[1] - r],
      [centre[0] + r, centre[1] + r],
    ],
    0.9 * s,
    paint,
  );
  canvas.line(
    [
      [centre[0] - r, centre[1] + r],
      [centre[0] + r, centre[1] - r],
    ],
    0.9 * s,
    paint,
  );
}

/** A loop from a node back to itself, on the side across the flow (right for vertical flows, below for horizontal ones). */
export function paintLoop(
  canvas: Canvas,
  edge: FlowEdge,
  centre: Point,
  size: Size,
  look: Look,
  s: number,
  horizontal: boolean,
  labels: { text: string; at: Point }[],
): void {
  const reach = 16 * s;
  // Local axes: n points away from the node, t runs along its side.
  const toWorld = (n: number, t: number): Point =>
    horizontal
      ? [centre[0] + t, centre[1] + size.height / 2 + n]
      : [centre[0] + size.width / 2 + n, centre[1] + t];
  const spread = (horizontal ? size.width : size.height) * 0.22;
  const a = toWorld(0, -spread);
  const b = toWorld(reach, -spread * 3);
  const c = toWorld(reach, spread * 3);
  const d = toWorld(0, spread);
  const bezier = (t: number): Point => {
    const u = 1 - t;
    return [
      u ** 3 * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t ** 3 * d[0],
      u ** 3 * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t ** 3 * d[1],
    ];
  };
  paintEdge(
    canvas,
    Array.from({ length: 21 }, (_, i) => bezier(i / 20)),
    edge,
    look,
    s,
  );
  if (edge.label === "") return;
  const label = measure(edge.label, s * 0.85);
  labels.push({
    text: edge.label,
    at: horizontal
      ? [centre[0], centre[1] + size.height / 2 + reach + label.height / 2 + 4 * s]
      : [centre[0] + size.width / 2 + reach + (label.width + 6 * s) / 2, centre[1]],
  });
}
