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
  /** Ranks past this length continue on a new row beneath; unset keeps one row. */
  readonly wrap?: number;
  /** Sets of node ids that are never split between rows, such as the members of a group. */
  readonly together?: readonly (readonly string[])[];
  /** Room the boxes drawn around those sets need above and below (and beside) a row. */
  readonly boxes?: { readonly above: number; readonly below: number };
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

  // The ranks a set spans stay in one row: each of these continues the row of the one before.
  const joined = new Set<number>();
  for (const set of spacing.together ?? []) {
    const ranks = set.flatMap((id) => items.get(id)?.rank ?? []);
    for (let rank = Math.min(...ranks) + 1; rank <= Math.max(...ranks); rank += 1) joined.add(rank);
  }
  const thick = layers.map((layer) => Math.max(0, ...layer.map((entry) => entry.along)));
  let previous: number | undefined;
  let rankSize = 0;
  let band = 0;
  const bands = new Map<Item, number>();
  for (const [rank, layer] of layers.entries()) {
    const thickness = thick[rank] ?? 0;
    let cursor =
      previous === undefined ? thickness / 2 : previous + spacing.rank / 2 + thickness / 2;
    if (spacing.wrap !== undefined && previous !== undefined && !joined.has(rank)) {
      // Where the ranks that must stay together with this one would end on this row.
      let end = cursor + thickness / 2;
      for (let next = rank + 1; joined.has(next); next += 1)
        end += spacing.rank / 2 + (thick[next] ?? 0);
      if (end > spacing.wrap) {
        band += 1;
        cursor = thickness / 2;
      }
    }
    for (const entry of layer) {
      entry.r = cursor;
      bands.set(entry, band);
    }
    previous = cursor + thickness / 2;
    rankSize = Math.max(rankSize, previous);
  }
  const row = (entry: Item): number => bands.get(entry) ?? 0;
  const lows = Math.min(...all.map((entry) => entry.c - entry.across / 2));
  const highs = Math.max(...all.map((entry) => entry.c + entry.across / 2));
  const rowSize = Number.isFinite(lows) ? highs - lows : 0;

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

  // Each edge's stops, with the cross position inside its row.
  const routes = dag.map(({ link, source, target }) => {
    const chain = stops.get(link) ?? [];
    const first = chain[0] ?? target;
    const last = chain[chain.length - 1] ?? source;
    const through = [source, ...chain, target].map((stop) => {
      let r = stop.r;
      let c = stop.c;
      if (stop === source) {
        r += stop.along / 2;
        c += anchors.get(`${source.key}|succs|${first.key}`) ?? 0;
      } else if (stop === target) {
        r -= stop.along / 2;
        c += anchors.get(`${target.key}|preds|${last.key}`) ?? 0;
      }
      return { r, c, row: row(stop) };
    });
    return { link, chain, through };
  });

  // Every line that changes rows gets a track of its own in the gap under the upper row: the one
  // that leaves lowest turns first, so the tracks nest instead of crossing.
  const turns = Array.from({ length: band }, (): { c: number; lane: number }[] => []);
  const crossings = new Map<object, { c: number; lane: number }>();
  for (const { through } of routes)
    for (const [at, stop] of through.entries()) {
      const before = through[at - 1];
      if (!before || before.row === stop.row) continue;
      const turn = { c: before.c, lane: 0 };
      turns[before.row]?.push(turn);
      crossings.set(stop, turn);
    }
  for (const gap of turns)
    for (const [lane, turn] of gap.toSorted((a, b) => b.c - a.c).entries()) turn.lane = lane;
  const lanes = Math.max(0, ...turns.map((gap) => gap.length));
  // Tracks move closer when there are many, so the picture does not grow without end.
  const track = lanes > 1 ? Math.min(spacing.rank / 4, (spacing.rank * 3) / (lanes - 1)) : 0;
  const spread = Math.max(0, lanes - 1) * track;
  const above = band > 0 ? (spacing.boxes?.above ?? 0) : 0;
  const below = band > 0 ? (spacing.boxes?.below ?? 0) : 0;
  const pitch = rowSize + above + below + spacing.rank + spread;
  const crossSize = rowSize + band * pitch;
  const shift = spacing.margin - (Number.isFinite(lows) ? lows : 0);
  // Room for the outermost turn, which lies half a rank gap beyond the rows.
  const edgeRoom =
    spread + Math.max(spacing.margin, lanes === 0 ? 0 : below + spacing.rank / 2 + 2);

  const map = (r: number, c: number): Point => {
    const flipped = direction === "BT" || direction === "RL" ? rankSize - r : r;
    const along = edgeRoom + flipped;
    const across = c + shift;
    return horizontal ? [along, across] : [across, along];
  };
  const down = (entry: Item): number => entry.c + row(entry) * pitch;
  const centres = new Map<string, Point>();
  for (const entry of real) centres.set(entry.key, map(entry.r, down(entry)));

  const paths: Point[][] = edges.map(() => []);
  const labels: (Point | undefined)[] = edges.map(() => undefined);
  for (const { link, chain, through } of routes) {
    const edge = edges[link.index] as LayoutEdge;
    // One smooth run per row; between rows the line turns back through the gap under the upper one.
    const route: [number, number][] = [];
    let run: [number, number][] = [];
    for (const [at, stop] of through.entries()) {
      const before = through[at - 1];
      const turn = crossings.get(stop);
      const c = stop.c + stop.row * pitch;
      if (before && turn) {
        route.push(...hermite(run));
        const gap = spacing.rank / 2;
        const side = below + gap;
        const under = lows + rowSize + side + before.row * pitch + turn.lane * track;
        const inner = turn.lane * track;
        const outer = ((turns[before.row]?.length ?? 1) - 1 - turn.lane) * track;
        const left = before.c + before.row * pitch;
        // Turn outside both rows, so the way back never runs down a column of boxes.
        route.push(
          [before.r, left],
          [rankSize + side + inner, left],
          [rankSize + side + inner, under],
          [-side - outer, under],
          [-side - outer, c],
          [stop.r, c],
        );
        run = [];
      }
      run.push([stop.r, c]);
    }
    route.push(...hermite(run));
    const curve = route.map(([r, c]) => map(r, c));
    paths[link.index] = link.reversed ? curve.toReversed() : curve;
    if (edge.labelWidth > 0) {
      const middle = chain.find((stop) => stop.along > 0 || stop.across > 8);
      if (middle) labels[link.index] = map(middle.r, down(middle));
    }
  }
  const alongSize = rankSize + edgeRoom * 2;
  const acrossSize = crossSize + spacing.margin * 2;
  const width = horizontal ? alongSize : acrossSize;
  const height = horizontal ? acrossSize : alongSize;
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
