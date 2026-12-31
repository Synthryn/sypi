import { describe, expect, it } from "vitest";
import { arrange } from "../../../../../../../apps/sypi/src/features/diagrams/engine/arrange.ts";
import type {
  LayoutEdge,
  LayoutNode,
  Direction,
} from "../../../../../../../apps/sypi/src/features/diagrams/engine/layout.ts";

const node = (id: string, width = 80, height = 40): LayoutNode => ({
  id,
  width,
  height,
  spread: true,
  room: 0,
});
const edge = (from: string, to: string, labelWidth = 0): LayoutEdge => ({
  from,
  to,
  labelWidth,
  labelHeight: labelWidth > 0 ? 20 : 0,
});
const spacing = { node: 24, rank: 36, margin: 16 };
const place = (nodes: LayoutNode[], edges: LayoutEdge[], direction: Direction = "TB") =>
  arrange(nodes, edges, direction, spacing);
function first<T>(list: readonly T[] | undefined): T {
  const [one] = list ?? [];
  if (one === undefined) throw new Error("expected an entry");
  return one;
}
const at = (placed: ReturnType<typeof place>, id: string) => placed.nodes.get(id) ?? [NaN, NaN];

describe("layered layout", () => {
  it("puts a node below what feeds it (TB) and beside it (LR), flipped for BT and RL", () => {
    const nodes = [node("a"), node("b"), node("c")];
    const edges = [edge("a", "b"), edge("b", "c")];
    const tb = place(nodes, edges, "TB");
    expect(at(tb, "a")[1]).toBeLessThan(at(tb, "b")[1]);
    expect(at(tb, "b")[1]).toBeLessThan(at(tb, "c")[1]);
    const lr = place(nodes, edges, "LR");
    expect(at(lr, "a")[0]).toBeLessThan(at(lr, "b")[0]);
    expect(at(lr, "a")[1]).toBeCloseTo(at(lr, "c")[1], 0);
    const bt = place(nodes, edges, "BT");
    expect(at(bt, "a")[1]).toBeGreaterThan(at(bt, "b")[1]);
    const rl = place(nodes, edges, "RL");
    expect(at(rl, "a")[0]).toBeGreaterThan(at(rl, "b")[0]);
  });

  it("keeps siblings of a rank apart and centres a parent over them", () => {
    const placed = place(
      [node("p"), node("x"), node("y"), node("z")],
      [edge("p", "x"), edge("p", "y"), edge("p", "z")],
    );
    const xs = ["x", "y", "z"].map((id) => at(placed, id)[0]);
    expect(xs.toSorted((a, b) => a - b)).toEqual(xs);
    expect((xs[1] ?? 0) - (xs[0] ?? 0)).toBeGreaterThanOrEqual(80 + 24 - 0.01);
    expect(at(placed, "p")[0]).toBeCloseTo(xs[1] ?? Number.NaN, 0);
  });

  it("lays out a cycle without looping, drawing the back edge against the ranks", () => {
    const placed = place(
      [node("a"), node("b"), node("c")],
      [edge("a", "b"), edge("b", "c"), edge("c", "a")],
    );
    expect(at(placed, "a")[1]).toBeLessThan(at(placed, "c")[1]);
    const back = placed.paths[2] ?? [];
    // From c (low) up to a (high): the path runs against the ranks and still ends at a.
    expect(first(back)[1]).toBeGreaterThan(first(back.toReversed())[1]);
  });

  it("gives an edge label its own room", () => {
    const plain = place([node("a"), node("b")], [edge("a", "b")]);
    const labelled = place([node("a"), node("b")], [edge("a", "b", 120)]);
    expect(labelled.labels[0]).toBeDefined();
    expect(plain.labels[0]).toBeUndefined();
    expect(labelled.height).toBeGreaterThan(plain.height);
    const [, y] = first([labelled.labels[0]]) ?? [0, 0];
    expect(y).toBeGreaterThan(at(labelled, "a")[1] + 20);
    expect(y).toBeLessThan(at(labelled, "b")[1] - 20);
  });

  it("starts every edge at its source and ends it at its target boundary", () => {
    const placed = place([node("a"), node("b")], [edge("a", "b")]);
    const path = placed.paths[0] ?? [];
    expect(first(path)[1]).toBeCloseTo(at(placed, "a")[1] + 20, 0);
    expect(first(path.toReversed())[1]).toBeCloseTo(at(placed, "b")[1] - 20, 0);
  });

  it("stacks unconnected parts instead of mixing them into one rank", () => {
    const placed = place(
      [node("a"), node("b"), node("c"), node("d")],
      [edge("a", "b"), edge("c", "d")],
      "LR",
    );
    expect(Math.abs(at(placed, "a")[0] - at(placed, "c")[0])).toBeLessThan(1);
    expect(Math.abs(at(placed, "c")[1] - at(placed, "a")[1])).toBeGreaterThanOrEqual(
      40 + 24 - 0.01,
    );
  });

  it("fits every node inside the drawing, whatever the direction", () => {
    for (const direction of ["TB", "BT", "LR", "RL"] as const) {
      const placed = place(
        [node("a"), node("b", 200, 60), node("c"), node("d")],
        [edge("a", "b"), edge("a", "c", 50), edge("b", "d"), edge("c", "d"), edge("d", "a")],
        direction,
      );
      expect(placed.nodes.size, direction).toBe(4);
      for (const [id, [x, y]] of placed.nodes) {
        const w = id === "b" ? 200 : 80;
        const h = id === "b" ? 60 : 40;
        expect(x - w / 2, `${direction} ${id}`).toBeGreaterThanOrEqual(0);
        expect(y - h / 2, `${direction} ${id}`).toBeGreaterThanOrEqual(0);
        expect(x + w / 2, `${direction} ${id}`).toBeLessThanOrEqual(placed.width);
        expect(y + h / 2, `${direction} ${id}`).toBeLessThanOrEqual(placed.height);
      }
    }
  });

  it("gives every line that changes rows of a wrapped flow its own track", () => {
    const nodes = Array.from({ length: 14 }, (_, i) => node(`n${i}`));
    const edges = nodes.slice(1).map((to, i) => edge(`n${i}`, to.id));
    edges.push(edge("n12", "n1"), edge("n13", "n3"), edge("n11", "n2"), edge("n9", "n4"));
    for (const direction of ["LR", "RL"] as const) {
      const placed = arrange(nodes, edges, direction, { ...spacing, wrap: 600 });
      expect(placed.height).toBeGreaterThan(200);
      // Straight runs of two different lines never lie on top of one another.
      const straight = placed.paths.flatMap((path, line) =>
        path.slice(1).flatMap((to, i) => {
          const from = path[i] ?? to;
          return ([0, 1] as const)
            .filter((axis) => Math.abs(from[axis] - to[axis]) < 0.01)
            .map((axis) => {
              const ends = [from[axis ? 0 : 1], to[axis ? 0 : 1]] as const;
              return {
                line,
                axis,
                at: from[axis],
                low: Math.min(...ends),
                high: Math.max(...ends),
              };
            })
            .filter((run) => run.high - run.low > 30);
        }),
      );
      const shared = straight.filter((a) =>
        straight.some(
          (b) =>
            a.line !== b.line &&
            a.axis === b.axis &&
            Math.abs(a.at - b.at) < 4 &&
            Math.min(a.high, b.high) - Math.max(a.low, b.low) > 4,
        ),
      );
      expect(shared, direction).toEqual([]);
      const points = placed.paths.flat();
      expect(points.length).toBeGreaterThan(0);
      expect(
        points.filter(([x, y]) => x < 0 || x > placed.width || y < 0 || y > placed.height),
      ).toEqual([]);
    }
  });

  it("never splits a set that must stay together between the rows of a wrapped flow", () => {
    const nodes = Array.from({ length: 14 }, (_, i) => node(`n${i}`));
    const edges = nodes.slice(1).map((to, i) => edge(`n${i}`, to.id));
    const together = [["n2", "n3", "n4", "n5", "n6"]];
    const rows = (placed: ReturnType<typeof place>) =>
      new Set(together.flat().map((id) => Math.round(at(placed, id)[1])));
    const wrap = { ...spacing, wrap: 600 };
    expect(rows(arrange(nodes, edges, "LR", wrap)).size).toBe(2);
    const kept = arrange(nodes, edges, "LR", { ...wrap, together });
    expect(rows(kept).size).toBe(1);
    expect(at(kept, "n13")[1]).toBeGreaterThan(at(kept, "n0")[1]);
    // Its box gets its own room: the rows move further apart.
    const boxed = arrange(nodes, edges, "LR", {
      ...wrap,
      together,
      boxes: { above: 40, below: 20 },
    });
    expect(boxed.height).toBeGreaterThan(kept.height + 60);
  });
});
