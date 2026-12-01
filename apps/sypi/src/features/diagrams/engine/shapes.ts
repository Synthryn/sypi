import {
  box,
  ellipse,
  measure,
  polygon,
  type Canvas,
  type Distance,
  type Point,
} from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import type { FlowNode } from "./flow-parse.ts";
import { blend } from "../../../../../../packages/plugin-sdk/src/draw/hex.ts";
import type { Look } from "./scene.ts";

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** A node's box for its text: shapes that waste room around their text are made bigger. */
export function sizeOf(node: FlowNode, s: number): Size {
  const text = node.text === "" ? { width: 0, height: 0 } : measure(node.text, s);
  const padX = 7 * s;
  const padY = 5 * s;
  const width = Math.max(text.width + padX * 2, 14 * s);
  const height = Math.max(text.height + padY * 2, 12 * s);
  switch (node.shape) {
    case "diamond":
      return { width: Math.max(width * 1.5, 26 * s), height: Math.max(height * 1.9, 22 * s) };
    case "circle":
    case "doublecircle": {
      const d = Math.hypot(text.width, text.height) + padX * (node.shape === "circle" ? 1 : 1.8);
      return { width: Math.max(d, 18 * s), height: Math.max(d, 18 * s) };
    }
    case "hexagon":
    case "parallelogram":
    case "parallelogram-alt":
    case "trapezoid":
    case "trapezoid-alt":
    case "flag":
      return { width: width + height * 0.7, height };
    case "stadium":
      return { width: width + height * 0.4, height };
    case "cylinder":
      return { width, height: height + 8 * s };
    case "start":
    case "end":
      return { width: 11 * s, height: 11 * s };
    case "bar":
      return { width: 36 * s, height: 4 * s };
    default:
      return { width, height };
  }
}

export const SPREAD = [
  "rect",
  "round",
  "stadium",
  "subroutine",
  "parallelogram",
  "parallelogram-alt",
  "trapezoid",
  "trapezoid-alt",
  "flag",
  "cylinder",
  "bar",
] as string[];

/** The outline of `node` centred at `at`, and the box that bounds it. */
function outline(node: FlowNode, at: Point, size: Size, s: number): Distance {
  const [cx, cy] = at;
  const hw = size.width / 2;
  const hh = size.height / 2;
  const skew = hh * 0.6;
  switch (node.shape) {
    case "round":
      return box(cx, cy, hw, hh, 4 * s);
    case "stadium":
      return box(cx, cy, hw, hh, hh);
    case "circle":
    case "doublecircle":
    case "start":
    case "end":
      return ellipse(cx, cy, hw, hh);
    case "diamond":
      return polygon([
        [cx, cy - hh],
        [cx + hw, cy],
        [cx, cy + hh],
        [cx - hw, cy],
      ]);
    case "hexagon":
      return polygon([
        [cx - hw + skew, cy - hh],
        [cx + hw - skew, cy - hh],
        [cx + hw, cy],
        [cx + hw - skew, cy + hh],
        [cx - hw + skew, cy + hh],
        [cx - hw, cy],
      ]);
    case "parallelogram":
      return polygon([
        [cx - hw + skew, cy - hh],
        [cx + hw, cy - hh],
        [cx + hw - skew, cy + hh],
        [cx - hw, cy + hh],
      ]);
    case "parallelogram-alt":
      return polygon([
        [cx - hw, cy - hh],
        [cx + hw - skew, cy - hh],
        [cx + hw, cy + hh],
        [cx - hw + skew, cy + hh],
      ]);
    case "trapezoid":
      return polygon([
        [cx - hw + skew, cy - hh],
        [cx + hw - skew, cy - hh],
        [cx + hw, cy + hh],
        [cx - hw, cy + hh],
      ]);
    case "trapezoid-alt":
      return polygon([
        [cx - hw, cy - hh],
        [cx + hw, cy - hh],
        [cx + hw - skew, cy + hh],
        [cx - hw + skew, cy + hh],
      ]);
    case "flag":
      return polygon([
        [cx - hw + skew, cy],
        [cx - hw, cy - hh],
        [cx + hw, cy - hh],
        [cx + hw, cy + hh],
        [cx - hw, cy + hh],
      ]);
    default:
      return box(cx, cy, hw, hh, 1.5 * s);
  }
}

export function paintNode(
  canvas: Canvas,
  node: FlowNode,
  centre: Point,
  size: Size,
  look: Look,
  s: number,
): void {
  const { palette } = look;
  const [cx, cy] = centre;
  const hw = size.width / 2;
  const hh = size.height / 2;
  const area: [number, number, number, number] = [cx - hw, cy - hh, cx + hw, cy + hh];
  const fillColor = node.style.fill ?? palette.surface;
  const strokeColor = node.style.stroke ?? palette.accent;
  const stroke = { paint: { color: strokeColor }, width: (node.style.strokeWidth ?? 1) * 0.9 * s };
  const textColor = { color: node.style.color ?? palette.ink };
  const shape = node.shape;
  if (shape === "start") return canvas.shape(ellipse(cx, cy, hw, hh), area, { color: palette.ink });
  if (shape === "end") {
    canvas.shape(ellipse(cx, cy, hw, hh), area, undefined, {
      paint: { color: palette.ink },
      width: 0.9 * s,
    });
    return canvas.shape(ellipse(cx, cy, hw * 0.55, hh * 0.55), area, { color: palette.ink });
  }
  if (shape === "bar") return canvas.shape(box(cx, cy, hw, hh, hh), area, { color: palette.ink });
  if (shape === "cylinder") {
    const ry = 4 * s;
    canvas.shape(ellipse(cx, cy + hh - ry, hw, ry), area, { color: fillColor }, stroke);
    canvas.shape(
      box(cx, cy, hw - stroke.width / 2, hh - ry, 0),
      [cx - hw, cy - hh + ry, cx + hw, cy + hh - ry],
      { color: fillColor },
    );
    canvas.line(
      [
        [cx - hw, cy - hh + ry],
        [cx - hw, cy + hh - ry],
      ],
      stroke.width,
      stroke.paint,
    );
    canvas.line(
      [
        [cx + hw, cy - hh + ry],
        [cx + hw, cy + hh - ry],
      ],
      stroke.width,
      stroke.paint,
    );
    canvas.shape(
      ellipse(cx, cy - hh + ry, hw, ry),
      area,
      { color: blend(palette.raised, fillColor) },
      stroke,
    );
    canvas.text(
      node.text,
      cx,
      cy + ry * 0.6 - measure(node.text, s).height / 2,
      s,
      textColor,
      "center",
    );
    return;
  }
  canvas.shape(outline(node, centre, size, s), area, { color: fillColor }, stroke);
  if (shape === "doublecircle")
    canvas.shape(ellipse(cx, cy, hw - 2.4 * s, hh - 2.4 * s), area, undefined, stroke);
  if (shape === "subroutine") {
    canvas.line(
      [
        [cx - hw + 4 * s, cy - hh],
        [cx - hw + 4 * s, cy + hh],
      ],
      stroke.width,
      stroke.paint,
    );
    canvas.line(
      [
        [cx + hw - 4 * s, cy - hh],
        [cx + hw - 4 * s, cy + hh],
      ],
      stroke.width,
      stroke.paint,
    );
  }
  const text = measure(node.text, s);
  canvas.text(node.text, cx, cy - text.height / 2, s, textColor, "center");
}
