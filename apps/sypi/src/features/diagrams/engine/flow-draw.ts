import {
  box,
  measure,
  type Canvas,
  type Point,
} from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import { paintEdge, paintLoop } from "./edges.ts";
import type { Flow, FlowEdge, FlowNode } from "./flow-parse.ts";
import { arrange } from "./arrange.ts";
import type { LayoutEdge, LayoutNode, Placed } from "./layout.ts";
import { paintNode, SPREAD, sizeOf, type Size } from "./shapes.ts";
import { MIN_SCALE, type Look, type Scene } from "./scene.ts";

export class TooLarge extends Error {}
const MAX_NODES = 300;

/** Lays the flow out and returns how to paint it. Throws `TooLarge` past the node limit. */
export function flowScene(flow: Flow, look: Look): Scene {
  const s = look.textSize;
  if (flow.nodes.size > MAX_NODES)
    throw new TooLarge(
      `the built-in renderer draws at most ${MAX_NODES} nodes (this has ${flow.nodes.size})`,
    );
  const ids = [...flow.nodes.keys()];
  const sizes = new Map(ids.map((id) => [id, sizeOf(flow.nodes.get(id) as FlowNode, s)] as const));
  const looped = new Set(
    flow.edges.filter((edge) => edge.from === edge.to).map((edge) => edge.from),
  );
  const grouped = flow.groups.length > 0;
  const nodes: LayoutNode[] = ids.map((id) => {
    const size = sizes.get(id) as Size;
    return {
      id,
      width: size.width,
      height: size.height,
      spread: SPREAD.includes((flow.nodes.get(id) as FlowNode).shape),
      room: looped.has(id) ? 22 * s : 0,
    };
  });
  const drawn = flow.edges.filter((edge) => flow.nodes.has(edge.from) && flow.nodes.has(edge.to));
  const edges: LayoutEdge[] = drawn.map((edge) => {
    const label = edge.label === "" ? undefined : measure(edge.label, s * 0.85);
    return {
      from: edge.from,
      to: edge.to,
      labelWidth: label ? label.width + 8 * s : 0,
      labelHeight: label ? label.height + 6 * s : 0,
    };
  });
  const spacing = {
    node: (grouped ? 18 : 12) * s,
    rank: (grouped ? 22 : 14) * s,
    margin: 8 * s,
  };
  // The ids of a group and of the groups around it, itself first.
  const lineage = (id: string | undefined): string[] => {
    const group = flow.groups.find((one) => one.id === id);
    return group ? [group.id, ...lineage(group.parent)] : [];
  };
  const depth = (id: string): number => lineage(id).length;
  const pad = 9 * s;
  const titleHeight = 12 * s;

  let placed = arrange(nodes, edges, flow.direction, spacing);
  const horizontal = flow.direction === "LR" || flow.direction === "RL";
  const limit = look.wrapWidth;
  if (limit !== undefined && horizontal && placed.width * MIN_SCALE > limit) {
    const nested = Math.max(0, ...flow.groups.map((group) => depth(group.id)));
    placed = arrange(nodes, edges, flow.direction, {
      ...spacing,
      wrap: limit - 2 * spacing.margin,
      // A group is never split between rows, so its box covers no other row.
      together: flow.groups.map((outer) =>
        flow.groups.flatMap((group) => (lineage(group.id).includes(outer.id) ? group.members : [])),
      ),
      boxes: { above: nested * (pad + titleHeight), below: nested * pad },
    });
  }

  // Group boxes around their members, outermost first.
  const rects = flow.groups
    .filter((group) => group.members.some((id) => placed.nodes.has(id)))
    .map((group) => {
      const live = group.members.filter((id) => placed.nodes.has(id));
      const x0 = Math.min(
        ...live.map((id) => (placed.nodes.get(id) as Point)[0] - (sizes.get(id) as Size).width / 2),
      );
      const x1 = Math.max(
        ...live.map((id) => (placed.nodes.get(id) as Point)[0] + (sizes.get(id) as Size).width / 2),
      );
      const y0 = Math.min(
        ...live.map(
          (id) => (placed.nodes.get(id) as Point)[1] - (sizes.get(id) as Size).height / 2,
        ),
      );
      const y1 = Math.max(
        ...live.map(
          (id) => (placed.nodes.get(id) as Point)[1] + (sizes.get(id) as Size).height / 2,
        ),
      );
      return {
        group,
        x0: x0 - pad,
        y0: y0 - pad - titleHeight,
        x1: x1 + pad,
        y1: y1 + pad,
        inner: depth(group.id),
      };
    })
    .toSorted((a, b) => a.inner - b.inner);
  // Nested boxes: an outer box grows to hold the ring of the boxes inside it.
  for (const rect of rects.toReversed())
    for (const parent of rects) {
      if (parent.group.id !== rect.group.parent) continue;
      parent.x0 = Math.min(parent.x0, rect.x0 - pad);
      parent.y0 = Math.min(parent.y0, rect.y0 - pad - titleHeight * 0.6);
      parent.x1 = Math.max(parent.x1, rect.x1 + pad);
      parent.y1 = Math.max(parent.y1, rect.y1 + pad);
    }
  const margin = 8 * s;
  const minX = Math.min(0, ...rects.map((rect) => rect.x0 - margin));
  const minY = Math.min(0, ...rects.map((rect) => rect.y0 - margin));
  const maxX = Math.max(placed.width, ...rects.map((rect) => rect.x1 + margin));
  const maxY = Math.max(placed.height, ...rects.map((rect) => rect.y1 + margin));
  const width = maxX - minX;
  const height = maxY - minY;

  return {
    width,
    height,
    paint: (canvas) =>
      paintFlow(canvas, flow, look, placed, { x: -minX, y: -minY }, sizes, drawn, rects, s),
  };
}

interface Rect {
  readonly group: { readonly title: string };
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

function paintFlow(
  canvas: Canvas,
  flow: Flow,
  look: Look,
  placed: Placed,
  shift: { x: number; y: number },
  sizes: ReadonlyMap<string, Size>,
  drawn: readonly FlowEdge[],
  rects: readonly Rect[],
  s: number,
): void {
  const { palette } = look;
  const at = (p: Point): Point => [p[0] + shift.x, p[1] + shift.y];
  const ink = { color: palette.ink };

  for (const rect of rects) {
    const x0 = rect.x0 + shift.x;
    const y0 = rect.y0 + shift.y;
    canvas.shape(
      box(
        (x0 + rect.x1 + shift.x) / 2,
        (y0 + rect.y1 + shift.y) / 2,
        (rect.x1 - rect.x0) / 2,
        (rect.y1 - rect.y0) / 2,
        5 * s,
      ),
      [x0, y0, rect.x1 + shift.x, rect.y1 + shift.y],
      { color: palette.raised, opacity: 0.55 },
      { paint: { color: palette.border }, width: 0.7 * s },
    );
    canvas.text(rect.group.title, x0 + 5 * s, y0 + 4 * s, s * 0.85, { color: palette.subtle });
  }

  // Edges first, so nodes and labels sit on top of their ends.
  const labels: { text: string; at: Point }[] = [];
  for (const [i, edge] of drawn.entries()) {
    if (edge.from === edge.to) {
      paintLoop(
        canvas,
        edge,
        at(placed.nodes.get(edge.from) as Point),
        sizes.get(edge.from) as Size,
        look,
        s,
        flow.direction === "LR" || flow.direction === "RL",
        labels,
      );
      continue;
    }
    const path = (placed.paths[i] ?? []).map(at);
    if (path.length < 2 || edge.line === "invisible") continue;
    paintEdge(canvas, path, edge, look, s);
    const label = placed.labels[i];
    if (label && edge.label !== "") labels.push({ text: edge.label, at: at(label) });
  }

  for (const [id, node] of flow.nodes) {
    const centre = at(placed.nodes.get(id) as Point);
    paintNode(canvas, node, centre, sizes.get(id) as Size, look, s);
  }

  const small = s * 0.85;
  for (const label of labels) {
    const size = measure(label.text, small);
    const w = size.width + 6 * s;
    const h = size.height + 4 * s;
    canvas.shape(
      box(label.at[0], label.at[1], w / 2, h / 2, 3 * s),
      [label.at[0] - w / 2, label.at[1] - h / 2, label.at[0] + w / 2, label.at[1] + h / 2],
      { color: palette.surface },
      { paint: { color: palette.border }, width: 0.5 * s },
    );
    canvas.text(label.text, label.at[0], label.at[1] - size.height / 2, small, ink, "center");
  }
}
