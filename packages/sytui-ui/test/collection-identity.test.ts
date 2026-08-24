import { describe, expect, it } from "vitest";

import { Breadcrumb, DataGrid, List, Stack, Table, Tree } from "../src/index.ts";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";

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

function render(element: UIElement): RenderedElement {
  const result = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function descendantIds(element: UIElement): readonly string[] {
  const ids: string[] = [];
  const visit = (current: UIElement): void => {
    const id = current.props.id;
    if (typeof id === "string") ids.push(id);
    for (const child of current.children) visit(child);
  };
  visit(element);
  return ids;
}

function isBreadcrumbItem(node: RenderedElement["scene"]["nodes"][number]): boolean {
  return node.semantics?.role === "button" || node.semantics?.role === "link";
}

function isAlphaListItem(node: RenderedElement["scene"]["nodes"][number]): boolean {
  return node.semantics?.role === "listitem" && node.semantics.name === "alpha";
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
  it("admits separate breadcrumb instances that reuse item IDs", () => {
    const items = [
      { id: "shared", label: "shared" },
      { id: "other", label: "other" },
    ];
    const rendered = render(
      Stack({
        children: [
          Breadcrumb({ id: "left-breadcrumb", items }),
          Breadcrumb({ id: "right-breadcrumb", items }),
        ],
      }),
    );
    const rows = rendered.scene.nodes.filter(isBreadcrumbItem);

    expect(rows).toHaveLength(4);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
  });

  it("bounds long collection owner and item IDs before scene admission", () => {
    const ownerId = "o".repeat(128);
    const itemId = "i".repeat(128);
    const element = List({ id: ownerId, items: [{ id: itemId, label: "bounded" }] });

    expect(descendantIds(element).every((id) => id.length <= 128)).toBe(true);
    expect(() => render(element)).not.toThrow();
  });

  it("bounds long table and grid descendants before scene admission", () => {
    const ownerId = "o".repeat(128);
    const itemId = "i".repeat(128);
    const tableElement = Table({
      id: ownerId,
      columns: [{ id: "value", label: "value" }],
      rows: [{ id: itemId, cells: ["bounded"] }],
    });
    const gridElement = DataGrid({
      id: ownerId,
      columns: [{ id: "value", label: "value" }],
      rows: [{ id: itemId, cells: ["bounded"] }],
    });

    for (const element of [tableElement, gridElement]) {
      expect(descendantIds(element).every((id) => id.length <= 128)).toBe(true);
      expect(() => render(element)).not.toThrow();
    }
  });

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

  it("keeps unlabelled keyed list descendants stable when rows reorder", () => {
    const first = List({
      items: [
        { id: "alpha", label: "alpha" },
        { id: "beta", label: "beta" },
      ],
    });
    const reordered = List({
      items: [
        { id: "beta", label: "beta" },
        { id: "alpha", label: "alpha" },
      ],
    });

    expect(first.children[0]?.key).toBe(reordered.children[1]?.key);
    const firstAlpha = render(first).scene.nodes.find(isAlphaListItem);
    const reorderedAlpha = render(reordered).scene.nodes.find(isAlphaListItem);
    expect(firstAlpha?.id).toBe(reorderedAlpha?.id);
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
