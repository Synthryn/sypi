import type { Spacing } from "./layout.ts";

export interface Item {
  readonly real: boolean;
  /** Extent along the rank axis and across it. */
  readonly along: number;
  readonly across: number;
  rank: number;
  /** Position across the ranks, then along them. */
  c: number;
  r: number;
  readonly preds: Item[];
  readonly succs: Item[];
  readonly key: string;
}

export const item = (key: string, real: boolean, along: number, across: number): Item => ({
  real,
  along,
  across,
  rank: 0,
  c: 0,
  r: 0,
  preds: [],
  succs: [],
  key,
});

/** Crossings between two adjacent layers. */
function crossings(upper: readonly Item[], lower: readonly Item[]): number {
  const index = new Map(lower.map((entry, at) => [entry, at] as const));
  const pairs: [number, number][] = [];
  for (const [from, entry] of upper.entries())
    for (const next of entry.succs) {
      const to = index.get(next);
      if (to !== undefined) pairs.push([from, to]);
    }
  let count = 0;
  for (let i = 0; i < pairs.length; i += 1)
    for (let j = i + 1; j < pairs.length; j += 1) {
      const a = pairs[i] as [number, number];
      const b = pairs[j] as [number, number];
      if ((a[0] - b[0]) * (a[1] - b[1]) < 0) count += 1;
    }
  return count;
}

const total = (layers: readonly (readonly Item[])[]) =>
  layers.reduce(
    (sum, layer, at) => sum + (layers[at + 1] ? crossings(layer, layers[at + 1] as Item[]) : 0),
    0,
  );

/** Barycentre sweeps down and up; keeps the order with the fewest crossings. */
export function sweep(layers: Item[][]): void {
  let best = layers.map((layer) => [...layer]);
  let fewest = total(layers);
  for (let round = 0; round < 12 && fewest > 0; round += 1) {
    const down = round % 2 === 0;
    const sequence = down ? layers.slice(1) : layers.slice(0, -1).toReversed();
    for (const layer of sequence) {
      const at = layers.indexOf(layer);
      const reference = layers[down ? at - 1 : at + 1] as Item[];
      const position = new Map(reference.map((entry, i) => [entry, i] as const));
      const keyed = layer.map((entry, i) => {
        const ends = (down ? entry.preds : entry.succs)
          .map((end) => position.get(end))
          .filter((value): value is number => value !== undefined);
        return {
          entry,
          i,
          value: ends.length === 0 ? i : ends.reduce((a, b) => a + b, 0) / ends.length,
        };
      });
      keyed.sort((a, b) => a.value - b.value || a.i - b.i);
      layer.splice(0, layer.length, ...keyed.map((one) => one.entry));
    }
    const now = total(layers);
    if (now < fewest) {
      fewest = now;
      best = layers.map((layer) => [...layer]);
    }
  }
  for (const [at, layer] of layers.entries())
    layer.splice(0, layer.length, ...(best[at] as Item[]));
}

/** Mean cross position of `ends`, or undefined when there are none. */
const mean = (ends: readonly Item[]) =>
  ends.length === 0 ? undefined : ends.reduce((sum, end) => sum + end.c, 0) / ends.length;

/**
 * Cross positions: least squares towards the neighbours' positions, with the order and the minimum
 * separations kept (pool adjacent violators), alternating down and up a few times.
 */
export function place(layers: readonly Item[][], spacing: Spacing): void {
  const gap = (a: Item, b: Item) =>
    (a.across + b.across) / 2 +
    (a.real && b.real ? spacing.node : a.real || b.real ? spacing.node / 2 : 6);
  for (const layer of layers) {
    let x = 0;
    for (const [i, entry] of layer.entries()) {
      const before = layer[i - 1];
      x = before ? x + gap(before, entry) : 0;
      entry.c = x;
    }
  }
  const settle = (layer: readonly Item[], want: (entry: Item) => number | undefined) => {
    if (layer.length === 0) return;
    const offsets: number[] = [0];
    for (let i = 1; i < layer.length; i += 1)
      offsets.push((offsets[i - 1] as number) + gap(layer[i - 1] as Item, layer[i] as Item));
    const blocks: { sum: number; weight: number; count: number }[] = [];
    for (const [i, entry] of layer.entries()) {
      const target = want(entry);
      const weight = target === undefined ? 0.01 : entry.real ? 1 : 3;
      blocks.push({
        sum: ((target ?? entry.c) - (offsets[i] as number)) * weight,
        weight,
        count: 1,
      });
      while (blocks.length > 1) {
        const top = blocks[blocks.length - 1] as { sum: number; weight: number; count: number };
        const below = blocks[blocks.length - 2] as { sum: number; weight: number; count: number };
        if (below.sum / below.weight <= top.sum / top.weight) break;
        blocks.splice(-2, 2, {
          sum: below.sum + top.sum,
          weight: below.weight + top.weight,
          count: below.count + top.count,
        });
      }
    }
    let at = 0;
    for (const block of blocks)
      for (let n = 0; n < block.count; n += 1, at += 1)
        (layer[at] as Item).c = block.sum / block.weight + (offsets[at] as number);
  };
  for (let round = 0; round < 4; round += 1) {
    for (const layer of layers.slice(1)) settle(layer, (entry) => mean(entry.preds));
    for (const layer of layers.slice(0, -1).toReversed())
      settle(layer, (entry) => mean(entry.succs));
  }
  for (let round = 0; round < 10; round += 1) {
    for (const layer of round % 2 === 0 ? layers : layers.toReversed())
      settle(layer, (entry) => mean([...entry.preds, ...entry.succs]));
  }
}
