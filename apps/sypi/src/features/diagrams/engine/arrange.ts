import type { Point } from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import {
  layered,
  type Direction,
  type LayoutEdge,
  type LayoutNode,
  type Placed,
  type Spacing,
} from "./layout.ts";

/**
 * Lays each connected part of the graph out on its own and stacks the parts across the ranks, so
 * unrelated parts never share a rank (or a group box).
 */
export function arrange(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  direction: Direction,
  spacing: Spacing,
): Placed {
  const parent = new Map(nodes.map((node) => [node.id, node.id] as const));
  const root = (id: string): string => {
    let at = id;
    while (parent.get(at) !== at) at = parent.get(at) as string;
    return at;
  };
  for (const edge of edges) {
    if (parent.has(edge.from) && parent.has(edge.to)) parent.set(root(edge.from), root(edge.to));
  }
  // A set that must share a row is ranked as one part, or its box would reach over other rows.
  if (spacing.wrap !== undefined)
    for (const set of spacing.together ?? []) {
      const [first, ...rest] = set.filter((id) => parent.has(id));
      if (first !== undefined) for (const id of rest) parent.set(root(id), root(first));
    }
  const parts = new Map<string, { nodes: LayoutNode[]; edges: number[] }>();
  for (const node of nodes) {
    const key = root(node.id);
    parts.set(key, {
      nodes: [...(parts.get(key)?.nodes ?? []), node],
      edges: parts.get(key)?.edges ?? [],
    });
  }
  for (const [index, edge] of edges.entries()) parts.get(root(edge.from))?.edges.push(index);

  const horizontal = direction === "LR" || direction === "RL";
  const centres = new Map<string, Point>();
  const paths: (readonly Point[])[] = edges.map(() => []);
  const labels: (Point | undefined)[] = edges.map(() => undefined);
  let offset = 0;
  let width = 0;
  let height = 0;
  for (const part of parts.values()) {
    const placed = layered(
      part.nodes,
      part.edges.map((index) => edges[index] as LayoutEdge),
      direction,
      spacing,
    );
    const move = (p: Point): Point => (horizontal ? [p[0], p[1] + offset] : [p[0] + offset, p[1]]);
    for (const [id, centre] of placed.nodes) centres.set(id, move(centre));
    for (const [at, index] of part.edges.entries()) {
      paths[index] = (placed.paths[at] ?? []).map(move);
      const label = placed.labels[at];
      labels[index] = label && move(label);
    }
    const end = offset + (horizontal ? placed.height : placed.width);
    width = Math.max(width, horizontal ? placed.width : end);
    height = Math.max(height, horizontal ? end : placed.height);
    offset = end - 2 * spacing.margin + spacing.node;
  }
  return { nodes: centres, paths, labels, width, height };
}
