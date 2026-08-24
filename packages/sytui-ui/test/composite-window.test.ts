import { describe, expect, it } from "vitest";

import { FocusManager } from "@sytui/core";
import { TreeController } from "@sytui/controllers";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import {
  createActionRegistry,
  dispatchControllerAction,
  List,
  ListController,
  Table,
  TableController,
  Tree,
  type TreeItem,
} from "../src/index.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ITEM_COUNT = 40;
const WINDOW_SIZE = 4;
const TWO_COLUMN_TABLE_ACTIVE_OFFSETS: Readonly<Record<(typeof VIEWPORTS)[number], number>> = {
  20: 6,
  40: 3,
  80: 3,
  120: 3,
};

function renderAt(element: UIElement, columns: number, rows = 8): RenderedElement {
  const result = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows },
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

function requiredActiveNode(
  rendered: RenderedElement,
  role: "listitem" | "row" | "treeitem",
): RenderedElement["scene"]["nodes"][number] {
  const active = activeNode(rendered, role);
  if (active === undefined) throw new Error(`missing active ${role}`);
  return active;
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
  expect(rendered.interaction.focusOrder).toEqual([BigInt(active.id)]);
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

function assertHostFocusTrace(
  rendered: RenderedElement,
  role: "listitem" | "row" | "treeitem",
): void {
  const active = requiredActiveNode(rendered, role);
  const nodeId = BigInt(active.id);
  const focus = new FocusManager();
  expect(focus.replaceScopes(rendered.interaction.focusScopes)).toMatchObject({ ok: true });
  expect(focus.state.focusedNodeId).toBe(nodeId);
  expect(focus.focus(nodeId)).toMatchObject({ ok: true, value: nodeId });
  expect(focus.state.focusedNodeId).toBe(nodeId);
}

function isTableRow(node: RenderedElement["scene"]["nodes"][number]): boolean {
  return node.semantics?.role === "row" && (node.semantics.name?.startsWith("row ") ?? false);
}

function firstText(
  rendered: RenderedElement,
  node: RenderedElement["scene"]["nodes"][number],
): string | undefined {
  const pending = [...node.children];
  while (pending.length > 0) {
    const childId = pending.shift();
    if (childId === undefined) continue;
    const child = rendered.scene.nodes.find((candidate) => candidate.id === childId);
    if (child === undefined) continue;
    if (child.props.kind === "text") return child.props.text;
    pending.push(...child.children);
  }
  return undefined;
}

describe("@sytui/ui bounded composite windows", () => {
  async function assertActiveAction(
    rendered: RenderedElement,
    role: "listitem" | "row" | "treeitem",
    commandId: string,
  ): Promise<void> {
    const active = requiredActiveNode(rendered, role);
    const registry = createActionRegistry();
    expect(registry.register(commandId, () => undefined)).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(rendered.scene, active.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId } });
  }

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

  it.each(VIEWPORTS)(
    "places the default-window active row inside a short host viewport at %i columns",
    async (columns) => {
      const items = Array.from({ length: 40 }, (_, index) => ({
        id: `default-${String(index)}`,
        label: `Default ${String(index)}`,
      }));
      const list = renderAt(List({ items, selectedId: "default-39" }), columns, 2);
      expect(list.scene.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
        offsetRow: 15,
      });
      assertActivePlacement(list, "listitem");
      assertHostFocusTrace(list, "listitem");
      await assertActiveAction(list, "listitem", "list.select");

      const rows = items.map((item) => ({ id: item.id, cells: [item.label] }));
      const table = renderAt(
        Table({ columns: [{ id: "name", label: "name" }], rows, selectedId: "default-39" }),
        columns,
        2,
      );
      expect(table.scene.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
        offsetRow: 16,
      });
      assertActivePlacement(table, "row");
      assertHostFocusTrace(table, "row");
      await assertActiveAction(table, "row", "table.select");

      const tree = renderAt(Tree({ items, selectedId: "default-39" }), columns, 2);
      expect(tree.scene.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
        offsetRow: 15,
      });
      assertActivePlacement(tree, "treeitem");
      assertHostFocusTrace(tree, "treeitem");
      await assertActiveAction(tree, "treeitem", "tree.select");
    },
  );

  it.each(VIEWPORTS)(
    "reveals an active list item when every logical row is materialized at %i columns",
    (columns) => {
      const items = Array.from({ length: 4 }, (_, index) => ({
        id: `item-${String(index)}`,
        label: `Item ${String(index)}`,
        description: "details",
      }));
      const controller = new ListController({
        items: items.map(({ id, label }) => ({ id, label })),
        selectedIndex: items.length - 1,
      });
      const rendered = renderAt(List({ items, controller, maxVisibleItems: 8 }), columns, 2);
      const rows = rendered.scene.nodes.filter((node) => node.semantics?.role === "listitem");
      expect(rows).toHaveLength(items.length);
      expect(rendered.scene.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
        offsetRow: 6,
      });
      assertActivePlacement(rendered, "listitem");
      assertHostFocusTrace(rendered, "listitem");
    },
  );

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
    for (const row of tableRows) {
      expect(row.children).toHaveLength(1);
      const cellId = row.children[0];
      expect(rendered.scene.nodes.find((node) => node.id === cellId)?.semantics?.role).toBe("cell");
    }
    assertActivePlacement(rendered, "row");
    assertPointerSelection(rendered, "row");
  });

  it.each(VIEWPORTS)(
    "reveals an active table row when every logical row is materialized at %i columns",
    (columns) => {
      const rows = Array.from({ length: 3 }, (_, index) => ({
        id: `row-${String(index)}`,
        cells: [`Job ${String(index)}`, "ready"],
      }));
      const controller = new TableController({
        items: rows.map(({ id }) => ({ id, label: id })),
        selectedIndex: rows.length - 1,
      });
      const rendered = renderAt(
        Table({
          columns: [
            { id: "job", label: "job" },
            { id: "state", label: "state" },
          ],
          rows,
          controller,
          maxVisibleItems: 8,
          viewportColumns: columns,
        }),
        columns,
        2,
      );
      const tableRows = rendered.scene.nodes.filter((node) =>
        node.semantics?.name?.startsWith("row "),
      );
      expect(tableRows).toHaveLength(rows.length);
      expect(tableRows.map((row) => row.semantics?.role)).toEqual(rows.map(() => "row"));
      expect(rendered.scene.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
        offsetRow: TWO_COLUMN_TABLE_ACTIVE_OFFSETS[columns],
      });
      assertActivePlacement(rendered, "row");
      assertHostFocusTrace(rendered, "row");
    },
  );

  it.each(VIEWPORTS)("reveals a stacked active table record at %i columns", (columns) => {
    const table = Table({
      id: "releases-table",
      label: "releases",
      viewportColumns: columns,
      columns: ["name", "state", "owner", "age", "action"].map((id) => ({
        id,
        label: id,
      })),
      rows: Array.from({ length: ITEM_COUNT }, (_, index) => ({
        id: `release-${String(index)}`,
        cells: ["sytui", "ready", "platform", "2m", "promote"],
      })),
      selectedId: "release-39",
      maxVisibleItems: WINDOW_SIZE,
    });
    const rendered = renderAt(table, columns);
    const active = requiredActiveNode(rendered, "row");
    expect(active.semantics?.name).toBe("row release-39");
    expect(active.children).toHaveLength(5);
    assertActivePlacement(rendered, "row");

    const grid = rendered.scene.nodes.find((node) => node.semantics?.role === "grid");
    expect(grid?.semantics?.relationships).toHaveLength(WINDOW_SIZE + 1);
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

  it.each(VIEWPORTS)(
    "routes an offscreen list selection through its exact active item at %i columns",
    async (columns) => {
      const items = Array.from({ length: 80 }, (_, index) => ({
        id: `item-${String(index)}`,
        label: `Item ${String(index)}`,
      }));
      const controller = new ListController({ items, selectedIndex: 73 });
      const renderList = (): RenderedElement =>
        renderAt(List({ controller, items, maxVisibleItems: WINDOW_SIZE }), columns);
      const initial = renderList();
      const active = requiredActiveNode(initial, "listitem");
      expect(active.semantics?.name).toBe("Item 73");
      expect(initial.interaction.focusOrder).toEqual([BigInt(active.id)]);

      const registry = createActionRegistry();
      expect(
        registry.register("list.select", (context) => {
          expect(dispatchControllerAction(controller, context)).toMatchObject({ ok: true });
        }),
      ).toMatchObject({ ok: true });
      await expect(
        registry.dispatch(initial.scene, active.id, {
          kind: "pointer",
          gesture: "activate",
          button: "primary",
        }),
      ).resolves.toMatchObject({ ok: true, value: { commandId: "list.select" } });
      expect(controller.snapshot.activeIndex).toBe(73);

      expect(
        registry.register("selection.next", (context) => {
          expect(dispatchControllerAction(controller, context)).toMatchObject({ ok: true });
        }),
      ).toMatchObject({ ok: true });
      await expect(
        registry.dispatch(initial.scene, active.id, { kind: "keyboard", key: "ArrowDown" }),
      ).resolves.toMatchObject({ ok: true, value: { commandId: "selection.next" } });
      const next = renderList();
      const nextActive = requiredActiveNode(next, "listitem");
      expect(nextActive.semantics?.name).toBe("Item 74");
      assertActivePlacement(next, "listitem");
    },
  );

  it.each(VIEWPORTS)("keeps a high-offset list active at %i columns", (columns) => {
    const items = Array.from({ length: 65_537 }, (_, index) => ({
      id: `item-${String(index)}`,
      label: `Item ${String(index)}`,
    }));
    const rendered = renderAt(
      List({
        id: "high-offset-list",
        items,
        selectedId: "item-65536",
        maxVisibleItems: WINDOW_SIZE,
      }),
      columns,
    );
    const active = requiredActiveNode(rendered, "listitem");
    expect(active.semantics?.name).toBe("Item 65536");
    assertActivePlacement(rendered, "listitem");
    const list = rendered.scene.nodes.find((node) => node.semantics?.role === "list");
    expect(list?.semantics?.relationships).toHaveLength(WINDOW_SIZE);
  });

  it.each(VIEWPORTS)(
    "keeps wrapped offscreen composite actions placed at %i columns",
    async (columns) => {
      expect(columns).toBeGreaterThan(0);
      const longText = "x".repeat(1_000);
      const list = renderAt(
        List({
          items: Array.from({ length: ITEM_COUNT }, (_, index) => ({
            id: `wrapped-item-${String(index)}`,
            label: `Wrapped item ${String(index)}`,
            description: longText,
          })),
          selectedId: "wrapped-item-39",
          maxVisibleItems: WINDOW_SIZE,
        }),
        columns,
        2,
      );
      assertActivePlacement(list, "listitem");
      await assertActiveAction(list, "listitem", "list.select");

      const table = renderAt(
        Table({
          columns: ["name", "state", "owner", "age", "action"].map((id) => ({
            id,
            label: id,
          })),
          rows: Array.from({ length: ITEM_COUNT }, (_, index) => ({
            id: `wrapped-row-${String(index)}`,
            cells: [longText, longText, longText, longText, longText],
          })),
          selectedId: "wrapped-row-39",
          maxVisibleItems: WINDOW_SIZE,
          viewportColumns: columns,
        }),
        columns,
        2,
      );
      assertActivePlacement(table, "row");
      await assertActiveAction(table, "row", "table.select");

      const tree = renderAt(
        Tree({
          items: Array.from({ length: ITEM_COUNT }, (_, index) => ({
            id: `wrapped-node-${String(index)}`,
            label: `Wrapped node ${String(index)}`,
            description: longText,
          })),
          selectedId: "wrapped-node-39",
          maxVisibleItems: WINDOW_SIZE,
        }),
        columns,
        2,
      );
      assertActivePlacement(tree, "treeitem");
      await assertActiveAction(tree, "treeitem", "tree.select");
    },
  );

  it.each(VIEWPORTS)(
    "reveals an active tree item when every logical row is materialized at %i columns",
    (columns) => {
      const items = Array.from({ length: 4 }, (_, index) => ({
        id: `tree-item-${String(index)}`,
        label: `Tree item ${String(index)}`,
      }));
      const rendered = renderAt(
        Tree({ items, selectedId: "tree-item-3", maxVisibleItems: 8 }),
        columns,
        2,
      );
      expect(rendered.scene.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
        offsetRow: 3,
      });
      assertActivePlacement(rendered, "treeitem");
      assertHostFocusTrace(rendered, "treeitem");
    },
  );

  it.each(VIEWPORTS)("keeps a high-offset flat tree active at %i columns", (columns) => {
    const items = Array.from({ length: 65_537 }, (_, index) => ({
      id: `node-${String(index)}`,
      label: `Node ${String(index)}`,
    }));
    const rendered = renderAt(
      Tree({
        id: "high-offset-tree",
        items,
        selectedId: "node-65536",
        maxVisibleItems: WINDOW_SIZE,
      }),
      columns,
    );
    const active = requiredActiveNode(rendered, "treeitem");
    expect(active.semantics?.name).toBe("Node 65536");
    assertActivePlacement(rendered, "treeitem");
    const tree = rendered.scene.nodes.find((node) => node.semantics?.role === "tree");
    expect(tree?.semantics?.relationships).toHaveLength(WINDOW_SIZE);
  });

  it.each(VIEWPORTS)(
    "keeps offscreen tree context and arrow routes on the exact item at %i columns",
    async (columns) => {
      const items = [
        ...Array.from({ length: 73 }, (_, index) => ({
          id: `node-${String(index)}`,
          label: `Node ${String(index)}`,
        })),
        {
          id: "node-73",
          label: "Node 73",
          expanded: true,
          children: [{ id: "node-73-child", label: "Node 73 child" }],
        },
        ...Array.from({ length: 6 }, (_, index) => ({
          id: `node-${String(index + 74)}`,
          label: `Node ${String(index + 74)}`,
        })),
      ];
      const controller = new TreeController({ items, activeId: "node-73" });
      const renderTree = (): RenderedElement =>
        renderAt(Tree({ controller, items, maxVisibleItems: WINDOW_SIZE }), columns);
      const initial = renderTree();
      const active = requiredActiveNode(initial, "treeitem");
      expect(active.semantics?.name).toBe("Node 73");
      expect(initial.interaction.focusOrder).toEqual([BigInt(active.id)]);

      const registry = createActionRegistry();
      expect(
        registry.register("tree.toggle", (context) => {
          expect(dispatchControllerAction(controller, context)).toMatchObject({ ok: true });
        }),
      ).toMatchObject({ ok: true });
      await expect(
        registry.dispatch(initial.scene, active.id, {
          kind: "pointer",
          gesture: "context",
          button: "secondary",
        }),
      ).resolves.toMatchObject({ ok: true, value: { commandId: "tree.toggle" } });
      expect(controller.snapshot.activeId).toBe("node-73");
      expect(controller.snapshot.visibleItems).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: "node-73-child" })]),
      );

      expect(
        registry.register("tree.next", (context) => {
          expect(dispatchControllerAction(controller, context)).toMatchObject({ ok: true });
        }),
      ).toMatchObject({ ok: true });
      const collapsed = renderTree();
      const collapsedActive = requiredActiveNode(collapsed, "treeitem");
      expect(collapsedActive.semantics?.name).toBe("Node 73");
      await expect(
        registry.dispatch(collapsed.scene, collapsedActive.id, {
          kind: "keyboard",
          key: "ArrowDown",
        }),
      ).resolves.toMatchObject({ ok: true, value: { commandId: "tree.next" } });
      expect(controller.snapshot.activeId).toBe("node-74");
      const next = renderTree();
      const nextActive = requiredActiveNode(next, "treeitem");
      expect(nextActive.semantics?.name).toBe("Node 74");
      assertActivePlacement(next, "treeitem");
    },
  );

  it.each(VIEWPORTS)(
    "caps deep tree indentation without losing active visibility at %i columns",
    (columns) => {
      let nested: TreeItem = { id: "depth-60", label: "Deep leaf" };
      for (let depth = 59; depth >= 0; depth -= 1) {
        nested = {
          id: `depth-${String(depth)}`,
          label: `Depth ${String(depth)}`,
          expanded: true,
          children: [nested],
        };
      }
      const rendered = renderAt(
        Tree({ items: [nested], selectedId: "depth-60", maxVisibleItems: WINDOW_SIZE }),
        columns,
      );
      const active = requiredActiveNode(rendered, "treeitem");
      expect(active.semantics).toMatchObject({ name: "Deep leaf", value: "depth 60" });
      expect(firstText(rendered, active)).toBe(`${"  ".repeat(8)}  Deep leaf`);
      assertActivePlacement(rendered, "treeitem");
    },
  );

  it("caps large list and table windows before scene admission", () => {
    const items = Array.from({ length: 2_048 }, (_, index) => ({
      id: `item-${String(index)}`,
      label: `Item ${String(index)}`,
    }));
    const list = renderAt(
      List({ items, selectedId: "item-2047", maxVisibleItems: 2_048 }),
      80,
      512,
    );
    const listItems = list.scene.nodes.filter((node) => node.semantics?.role === "listitem");
    expect(listItems).toHaveLength(512);
    const activeListItem = requiredActiveNode(list, "listitem");
    expect(activeListItem.semantics?.name).toBe("Item 2047");
    expect(list.interaction.focusOrder).toEqual([BigInt(activeListItem.id)]);

    const tree = renderAt(
      Tree({ items, selectedId: "item-2047", maxVisibleItems: 2_048 }),
      80,
      512,
    );
    const treeItems = tree.scene.nodes.filter((node) => node.semantics?.role === "treeitem");
    expect(treeItems).toHaveLength(512);
    const activeTreeItem = requiredActiveNode(tree, "treeitem");
    expect(activeTreeItem.semantics?.name).toBe("Item 2047");
    expect(tree.interaction.focusOrder).toEqual([BigInt(activeTreeItem.id)]);

    const rows = Array.from({ length: 2_048 }, (_, index) => ({
      id: `row-${String(index)}`,
      cells: [`Job ${String(index)}`],
    }));
    const table = renderAt(
      Table({
        columns: [{ id: "job", label: "job" }],
        rows,
        selectedId: "row-2047",
        maxVisibleItems: 2_048,
        viewportColumns: 80,
      }),
      80,
      513,
    );
    const tableRows = table.scene.nodes.filter(isTableRow);
    expect(tableRows).toHaveLength(512);
    const activeTableRow = requiredActiveNode(table, "row");
    expect(activeTableRow.semantics?.name).toBe("row row-2047");
    expect(table.interaction.focusOrder).toEqual([BigInt(activeTableRow.id)]);
  }, 20_000);

  it("keeps wide table rows bounded when each row has many cells", () => {
    const columns = Array.from({ length: 8 }, (_, index) => ({
      id: `field-${String(index)}`,
      label: `field ${String(index)}`,
    }));
    const rows = Array.from({ length: 512 }, (_, index) => ({
      id: `row-${String(index)}`,
      cells: columns.map((column) => `${column.id}-${String(index)}`),
    }));
    const rendered = renderAt(
      Table({
        columns,
        rows,
        selectedId: "row-511",
        maxVisibleItems: rows.length,
        viewportColumns: 80,
      }),
      80,
      372,
    );
    const tableRows = rendered.scene.nodes.filter(isTableRow);
    expect(tableRows.length).toBeLessThanOrEqual(371);
    const activeTableRow = requiredActiveNode(rendered, "row");
    expect(activeTableRow.semantics?.name).toBe("row row-511");
    expect(rendered.interaction.focusOrder).toEqual([BigInt(activeTableRow.id)]);
    expect(rendered.scene.nodes.length).toBeLessThanOrEqual(4_096);
  }, 20_000);
});
