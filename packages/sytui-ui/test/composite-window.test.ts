import { describe, expect, it } from "vitest";

import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import { List, Table, Tree } from "../src/index.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ITEM_COUNT = 40;
const WINDOW_SIZE = 4;

function renderAt(element: UIElement, columns: number): RenderedElement {
  const result = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: 8 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function activeNode(
  rendered: RenderedElement,
  role: "listitem" | "row" | "treeitem",
): RenderedElement["scene"]["nodes"][number] | undefined {
  return rendered.scene.nodes.find(
    (node) => node.semantics?.role === role && node.style.interaction.focusable,
  );
}

function assertActivePlacement(
  rendered: RenderedElement,
  role: "listitem" | "row" | "treeitem",
): void {
  const active = activeNode(rendered, role);
  if (active === undefined) throw new Error(`missing active ${role}`);
  const focusable = rendered.scene.nodes.filter(
    (node) => node.semantics?.role === role && node.style.interaction.focusable,
  );
  expect(focusable).toHaveLength(1);
  const placement = rendered.result.layout.placements.find(
    (candidate) => candidate.id === active.id,
  );
  expect(placement?.visible).toBe(true);
  expect(placement?.clippedRect).not.toBeNull();
}

function assertPointerSelection(
  rendered: RenderedElement,
  role: "listitem" | "row" | "treeitem",
): void {
  const active = activeNode(rendered, role);
  if (active === undefined) throw new Error(`missing active ${role}`);
  expect(active.bindings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ]),
  );
}

function isTableRow(node: RenderedElement["scene"]["nodes"][number]): boolean {
  return node.semantics?.role === "row" && (node.semantics.name?.startsWith("row ") ?? false);
}

describe("@sytui/ui bounded composite windows", () => {
  it.each(VIEWPORTS)("keeps an active list item materialized at %i columns", (columns) => {
    const items = Array.from({ length: ITEM_COUNT }, (_, index) => ({
      id: `item-${String(index)}`,
      label: `Item ${String(index)}`,
    }));
    const rendered = renderAt(
      List({ items, selectedId: "item-39", maxVisibleItems: WINDOW_SIZE }),
      columns,
    );
    const rows = rendered.scene.nodes.filter((node) => node.semantics?.role === "listitem");
    expect(rows).toHaveLength(WINDOW_SIZE);
    expect(rows.some((node) => node.semantics?.name === "Item 39")).toBe(true);
    assertActivePlacement(rendered, "listitem");
    assertPointerSelection(rendered, "listitem");
  });

  it.each(VIEWPORTS)("keeps an active table row materialized at %i columns", (columns) => {
    const rows = Array.from({ length: ITEM_COUNT }, (_, index) => ({
      id: `row-${String(index)}`,
      cells: [`Job ${String(index)}`],
    }));
    const rendered = renderAt(
      Table({
        columns: [{ id: "job", label: "job" }],
        rows,
        selectedId: "row-39",
        maxVisibleItems: WINDOW_SIZE,
        viewportColumns: columns,
      }),
      columns,
    );
    const tableRows = rendered.scene.nodes.filter(isTableRow);
    expect(tableRows).toHaveLength(WINDOW_SIZE);
    expect(tableRows.some((node) => node.semantics?.name === "row row-39")).toBe(true);
    assertActivePlacement(rendered, "row");
    assertPointerSelection(rendered, "row");
  });

  it.each(VIEWPORTS)("keeps an active tree item materialized at %i columns", (columns) => {
    const items = Array.from({ length: ITEM_COUNT }, (_, index) => ({
      id: `node-${String(index)}`,
      label: `Node ${String(index)}`,
    }));
    const rendered = renderAt(
      Tree({ items, selectedId: "node-39", maxVisibleItems: WINDOW_SIZE }),
      columns,
    );
    const treeItems = rendered.scene.nodes.filter((node) => node.semantics?.role === "treeitem");
    expect(treeItems).toHaveLength(WINDOW_SIZE);
    expect(treeItems.some((node) => node.semantics?.name === "Node 39")).toBe(true);
    assertActivePlacement(rendered, "treeitem");
    assertPointerSelection(rendered, "treeitem");
  });
});
