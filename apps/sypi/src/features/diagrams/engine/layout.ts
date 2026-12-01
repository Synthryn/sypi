import type { Point } from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import { item, place, sweep, type Item } from "./order.ts";

export interface LayoutNode {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** Several edges may leave from different points of this node's sides. */
  readonly spread: boolean;
  /** Extra room kept beside the node (for a loop back to itself). */
  readonly room: number;
}

export interface LayoutEdge {
  readonly from: string;
  readonly to: string;
  /** Label size in drawing units; 0 for none. */
  readonly labelWidth: number;
  readonly labelHeight: number;
}

export interface Spacing {
  /** Between nodes of a rank. */
  readonly node: number;
  /** Between ranks. */
  readonly rank: number;
  readonly margin: number;
}

export interface Placed {
  /** Node centres by id. */
  readonly nodes: ReadonlyMap<string, Point>;
  /** One path per edge, in the edges' order, from `from` to `to`; sampled, so safe to draw as a polyline. */
  readonly paths: readonly (readonly Point[])[];
  /** Where each edge's label is centred (the edge's own path point), or undefined. */
  readonly labels: readonly (Point | undefined)[];
  readonly width: number;
  readonly height: number;
}

export type Direction = "TB" | "BT" | "LR" | "RL";

/**
 * A layered layout: ranks by longest path (cycles broken by reversing the edges that close them),
 * every edge cut into dummy stops at every other rank so parallel edges and labels get their own
 * room, rank order by barycentre sweeps, cross positions by weighted least squares, and smooth
 * curves through each edge's stops.
 */
export function layered(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  direction: Direction,
  spacing: Spacing,
): Placed {
  const horizontal = direction === "LR" || direction === "RL";
  const items = new Map<string, Item>();
  for (const node of nodes) {
    const along = horizontal ? node.width : node.height;
    const across = (horizontal ? node.height : node.width) + node.room;
    items.set(node.id, item(node.id, true, along, across));
  }
  const real = nodes.map((node) => items.get(node.id) as Item);

  // Edges as pairs of items; loops are drawn by the renderer and do not shape the layout.
  interface Link {
    readonly index: number;
    readonly from: Item;
    readonly to: Item;
    reversed: boolean;
  }
  const links: Link[] = [];
  for (const [index, edge] of edges.entries()) {
    const from = items.get(edge.from);
    const to = items.get(edge.to);
    if (from && to && from !== to) links.push({ index, from, to, reversed: false });
  }

  // Break cycles: reverse the edges that point back to a node on the current path.
  const state = new Map<Item, 1 | 2>();
  const outgoing = new Map<Item, Link[]>();
  for (const link of links) outgoing.set(link.from, [...(outgoing.get(link.from) ?? []), link]);
  const visit = (start: Item): void => {
    const stack: { item: Item; next: number }[] = [{ item: start, next: 0 }];
    state.set(start, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as { item: Item; next: number };
      const link = outgoing.get(top.item)?.[top.next];
      top.next += 1;
      if (!link) {
        state.set(top.item, 2);
        stack.pop();
      } else if (state.get(link.to) === 1) link.reversed = true;
      else if (!state.has(link.to)) {
        state.set(link.to, 1);
        stack.push({ item: link.to, next: 0 });
      }
    }
  };
  for (const node of real) if (!state.has(node)) visit(node);
  const dag = links.map((link) => ({
    link,
    source: link.reversed ? link.to : link.from,
    target: link.reversed ? link.from : link.to,
  }));
  const inbound = new Map<Item, number>();
  for (const { target } of dag) inbound.set(target, (inbound.get(target) ?? 0) + 1);

  // Longest-path ranks, then lift nodes that have no inbound edge next to what they feed.
  const incoming = new Map<Item, Item[]>();
  for (const { source, target } of dag)
    incoming.set(target, [...(incoming.get(target) ?? []), source]);
  const order: Item[] = [];
  const seen = new Set<Item>();
  const topological = (node: Item): void => {
    if (seen.has(node)) return;
    seen.add(node);
    for (const parent of incoming.get(node) ?? []) topological(parent);
    order.push(node);
  };
  for (const node of real) topological(node);
  for (const node of order)
    node.rank = Math.max(0, ...(incoming.get(node) ?? []).map((parent) => parent.rank + 1));
  for (const node of order.toReversed()) {
    if (inbound.has(node)) continue;
    const below = dag.filter(({ source }) => source === node).map(({ target }) => target.rank);
    if (below.length > 0) node.rank = Math.min(...below) - 1;
  }
  const lowest = Math.min(0, ...real.map((node) => node.rank));
  for (const node of real) node.rank = (node.rank - lowest) * 2;

  // Stops: every dag edge visits an item at each rank between its ends.
  const stops = new Map<Link, Item[]>();
  const all: Item[] = [...real];
  for (const { link, source, target } of dag) {
    const edge = edges[link.index] as LayoutEdge;
    const run = target.rank - source.rank;
    const labelled = edge.labelWidth > 0;
    const chain: Item[] = [];
    let last = source;
    for (let step = 1; step < run; step += 1) {
      const label = labelled && step === Math.ceil(run / 2);
      const along = label ? (horizontal ? edge.labelWidth : edge.labelHeight) : 0;
      const across = label ? (horizontal ? edge.labelHeight : edge.labelWidth) : 8;
      const stop = item(`${link.index}.${step}`, false, along, across);
      stop.rank = source.rank + step;
      stop.preds.push(last);
      last.succs.push(stop);
      chain.push(stop);
      all.push(stop);
      last = stop;
    }
    last.succs.push(target);
    target.preds.push(last);
    stops.set(link, chain);
  }

  const maxRank = Math.max(0, ...all.map((entry) => entry.rank));
  const layers: Item[][] = Array.from({ length: maxRank + 1 }, () => []);
  // Initial order: the order the nodes were declared, dummies where their edges lead.
  for (const entry of all.filter((one) => one.real)) layers[entry.rank]?.push(entry);
  for (const entry of all.filter((one) => !one.real)) layers[entry.rank]?.push(entry);
  sweep(layers);
  place(layers, spacing);

  // Positions along the rank axis.
  let cursor = 0;
  let previous: number | undefined;
  for (const layer of layers) {
    const thickness = Math.max(0, ...layer.map((entry) => entry.along));
    cursor = previous === undefined ? thickness / 2 : previous + spacing.rank / 2 + thickness / 2;
    for (const entry of layer) entry.r = cursor;
    previous = cursor + thickness / 2;
  }
  const rankSize = previous ?? 0;
  const lows = Math.min(...all.map((entry) => entry.c - entry.across / 2));
  const highs = Math.max(...all.map((entry) => entry.c + entry.across / 2));
  const crossSize = Number.isFinite(lows) ? highs - lows : 0;
  const shift = spacing.margin - (Number.isFinite(lows) ? lows : 0);

  // Edge anchors spread along a side by the order their other ends have.
  const anchors = new Map<string, number>();
  for (const entry of real) {
    for (const side of ["preds", "succs"] as const) {
      const ends = entry[side];
      if (ends.length < 2) continue;
      const spread = nodes.find((node) => node.id === entry.key)?.spread ?? false;
      if (!spread) continue;
      const sorted = ends.toSorted((a, b) => a.c - b.c);
      const step = Math.min(16, (entry.across * 0.7) / sorted.length);
      for (const [at, end] of sorted.entries())
        anchors.set(`${entry.key}|${side}|${end.key}`, (at - (sorted.length - 1) / 2) * step);
    }
  }

  const map = (r: number, c: number): Point => {
    const along = spacing.margin + r;
    const across = c + shift;
    const flipped =
      direction === "BT" || direction === "RL" ? rankSize - r + spacing.margin : along;
    return horizontal ? [flipped, across] : [across, flipped];
  };
  const centres = new Map<string, Point>();
  for (const entry of real) centres.set(entry.key, map(entry.r, entry.c));

  const paths: Point[][] = edges.map(() => []);
  const labels: (Point | undefined)[] = edges.map(() => undefined);
  for (const { link, source, target } of dag) {
    const chain = stops.get(link) ?? [];
    const edge = edges[link.index] as LayoutEdge;
    const first = chain[0] ?? target;
    const last = chain[chain.length - 1] ?? source;
    const start: [number, number] = [
      source.r + source.along / 2,
      source.c + (anchors.get(`${source.key}|succs|${first.key}`) ?? 0),
    ];
    const end: [number, number] = [
      target.r - target.along / 2,
      target.c + (anchors.get(`${target.key}|preds|${last.key}`) ?? 0),
    ];
    const through: [number, number][] = [
      start,
      ...chain.map((stop): [number, number] => [stop.r, stop.c]),
      end,
    ];
    const curve = hermite(through).map(([r, c]) => map(r, c));
    paths[link.index] = link.reversed ? curve.toReversed() : curve;
    if (edge.labelWidth > 0) {
      const middle = chain.find((stop) => stop.along > 0 || stop.across > 8);
      if (middle) labels[link.index] = map(middle.r, middle.c);
    }
  }
  const width = (horizontal ? rankSize : crossSize) + spacing.margin * 2;
  const height = (horizontal ? crossSize : rankSize) + spacing.margin * 2;
  return { nodes: centres, paths, labels, width, height };
}

/** Samples a curve through `stops` (rank, cross) that leaves and enters each stop along the rank axis. */
function hermite(stops: readonly (readonly [number, number])[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 1; i < stops.length; i += 1) {
    const [r0, c0] = stops[i - 1] as readonly [number, number];
    const [r1, c1] = stops[i] as readonly [number, number];
    const pull = Math.max(8, Math.abs(r1 - r0)) * 0.9;
    const count = 14;
    for (let s = i === 1 ? 0 : 1; s <= count; s += 1) {
      const t = s / count;
      const h00 = 2 * t ** 3 - 3 * t ** 2 + 1;
      const h10 = t ** 3 - 2 * t ** 2 + t;
      const h01 = -2 * t ** 3 + 3 * t ** 2;
      const h11 = t ** 3 - t ** 2;
      out.push([h00 * r0 + h10 * pull + h01 * r1 + h11 * pull, h00 * c0 + h01 * c1]);
    }
  }
  return out;
}
