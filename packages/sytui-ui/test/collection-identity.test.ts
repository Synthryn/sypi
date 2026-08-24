import { describe, expect, it } from "vitest";

import { DataGrid, List, Table, Tree } from "../src/index.ts";
import type { UIElement } from "@sytui/jsx";

function childIds(element: UIElement, offset: number): readonly string[] {
  return element.children.slice(offset).map((child) => {
    const id = child.props.id;
    if (typeof id !== "string") throw new Error("expected a stable collection child id");
    return id;
  });
}

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${String(index)}`);
  return child;
}

function table(
  rows: readonly { readonly id: string; readonly cells: readonly string[] }[],
): UIElement {
  return Table({
    id: "stable-table",
    columns: [{ id: "value", label: "value" }],
    rows,
  });
}

function grid(
  filterQuery: string | undefined,
  rows: readonly { readonly id: string }[],
): UIElement {
  return DataGrid({
    id: "stable-grid",
    columns: [{ id: "state", label: "state" }],
    rows: rows.map((row) => ({ id: row.id, cells: [row.id] })),
    filterQuery,
  });
}

describe("@sytui/ui collection identity", () => {
  it("keeps list descendants keyed when filtering or reordering", () => {
    const first = List({
      id: "stable-list",
      items: [
        { id: "alpha", label: "alpha" },
        { id: "beta", label: "beta" },
        { id: "gamma", label: "gamma" },
      ],
    });
    const filtered = List({
      id: "stable-list",
      items: [
        { id: "gamma", label: "gamma" },
        { id: "alpha", label: "alpha" },
      ],
    });

    expect(childIds(first, 0)).toEqual([
      "stable-list:list-item:key-alpha",
      "stable-list:list-item:key-beta",
      "stable-list:list-item:key-gamma",
    ]);
    expect(childIds(filtered, 0)).toEqual([
      "stable-list:list-item:key-gamma",
      "stable-list:list-item:key-alpha",
    ]);
  });

  it("keeps table descendants keyed when rows reorder", () => {
    expect(
      childIds(
        table([
          { id: "beta", cells: ["b"] },
          { id: "alpha", cells: ["a"] },
        ]),
        1,
      ),
    ).toEqual(["stable-table:table-row:key-beta", "stable-table:table-row:key-alpha"]);
    expect(
      childIds(
        table([
          { id: "alpha", cells: ["a"] },
          { id: "beta", cells: ["b"] },
        ]),
        1,
      ),
    ).toEqual(["stable-table:table-row:key-alpha", "stable-table:table-row:key-beta"]);
  });

  it("keeps tree descendants keyed when the visible window shifts", () => {
    const items = [
      { id: "alpha", label: "alpha" },
      { id: "beta", label: "beta" },
      { id: "gamma", label: "gamma" },
    ];
    const tree = Tree({ id: "stable-tree", items, selectedId: "gamma", maxVisibleItems: 2 });

    expect(childIds(tree, 0)).toEqual([
      "stable-tree:tree-item:key-beta",
      "stable-tree:tree-item:key-gamma",
    ]);
  });

  it("keeps data-grid rows keyed across filtering and uses index only for duplicates", () => {
    expect(childIds(grid(undefined, [{ id: "alpha" }, { id: "beta" }]), 1)).toEqual([
      "stable-grid:data-grid-row:key-alpha",
      "stable-grid:data-grid-row:key-beta",
    ]);
    expect(childIds(grid("beta", [{ id: "alpha" }, { id: "beta" }]), 1)).toEqual([
      "stable-grid:data-grid-row:key-beta",
    ]);
    const duplicateGrid = grid(undefined, [{ id: "same" }, { id: "same" }]);
    expect(childIds(duplicateGrid, 1)).toEqual([
      "stable-grid:data-grid-row:key-same",
      "stable-grid:data-grid-row:index-1",
    ]);
    expect(childIds(childAt(duplicateGrid, 2), 0)).toEqual([
      "stable-grid:data-grid-cell:key-index-1:0",
    ]);
  });
});
