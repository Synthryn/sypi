import { describe, expect, it } from "vitest";

import { createActionRegistry, dispatchControllerAction, Tree } from "../src/index.ts";
import { renderElement } from "@sytui/jsx";
import { childAt, projectUi, requireRender } from "./helpers.ts";
import { TreeController } from "@sytui/controllers";

function requireTreeNode(
  scene: ReturnType<typeof projectUi>,
  name: string,
): ReturnType<typeof projectUi>["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.name === name);
  if (node === undefined) throw new Error(`missing ${name} treeitem`);
  return node;
}

function requireTreeBinding(
  node: ReturnType<typeof projectUi>["nodes"][number],
  commandId: string,
): ReturnType<typeof projectUi>["nodes"][number]["bindings"][number] {
  const binding = node.bindings.find((candidate) => candidate.commandId === commandId);
  if (binding === undefined) throw new Error(`missing ${commandId} binding`);
  return binding;
}

function requireActiveTreeItem(
  nodes: readonly ReturnType<typeof projectUi>["nodes"][number][],
): ReturnType<typeof projectUi>["nodes"][number] {
  const active = nodes.find((node) => node.style.interaction.focusable);
  if (active === undefined) throw new Error("missing active deep tree item");
  return active;
}

describe("@sytui/ui tree", () => {
  it("projects controller focus as one roving treeitem and routes structural keys", () => {
    const controller = new TreeController({
      items: [
        { id: "root", label: "Root", children: [{ id: "child", label: "Child" }] },
        { id: "sibling", label: "Sibling" },
      ],
    });
    const items = [
      { id: "root", label: "Root", children: [{ id: "child", label: "Child" }] },
      { id: "sibling", label: "Sibling" },
    ];

    let tree = Tree({ controller, items });
    expect(childAt(tree, 0).props).toMatchObject({
      style: { interaction: { focusable: true } },
    });
    expect(childAt(tree, 0).props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "tree.child" })]),
    );
    expect(childAt(tree, 1).props).toMatchObject({
      style: { interaction: { focusable: false } },
    });

    expect(
      dispatchControllerAction(controller, {
        nodeId: "tree-root",
        actionId: "root",
        commandId: "tree.child",
        inputRoute: "keyboard",
        key: "ArrowRight",
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { activeId: "root" } } });
    tree = Tree({ controller, items });
    expect(tree.children).toHaveLength(3);
    expect(childAt(tree, 0).props).toMatchObject({
      style: { interaction: { focusable: true } },
    });
    expect(childAt(tree, 1).props).toMatchObject({
      style: { interaction: { focusable: false } },
    });

    expect(
      dispatchControllerAction(controller, {
        nodeId: "tree-root",
        actionId: "root",
        commandId: "tree.child",
        inputRoute: "keyboard",
        key: "ArrowRight",
      }),
    ).toMatchObject({ ok: true, value: { snapshot: { activeId: "child" } } });
    tree = Tree({ controller, items });
    expect(childAt(tree, 1).props).toMatchObject({
      style: { interaction: { focusable: true } },
      semantics: { state: { selected: false } },
    });
    expect(childAt(tree, 0).props).toMatchObject({
      style: { interaction: { focusable: false } },
    });
  });

  it("exposes distinct collapse and expand keyboard bindings without a controller", () => {
    const tree = Tree({
      items: [
        { id: "root", label: "Root", expanded: true, children: [{ id: "child", label: "Child" }] },
      ],
    });
    const bindings = childAt(tree, 0).props.bindings;
    expect(bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "tree.toggle",
          keyboardRoutes: [],
          pointerRoutes: [{ gesture: "context", button: "secondary" }],
        }),
        expect.objectContaining({
          commandId: "tree.collapse",
          keyboardRoutes: [{ keys: ["ArrowLeft"] }],
          pointerRoutes: [],
        }),
        expect.objectContaining({
          commandId: "tree.expand",
          keyboardRoutes: [{ keys: ["ArrowRight"] }],
          pointerRoutes: [],
        }),
      ]),
    );
    expect(bindings).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "tree.toggle",
          keyboardRoutes: [{ keys: ["ArrowLeft"] }, { keys: ["ArrowRight"] }],
        }),
      ]),
    );
  });

  it("puts linear navigation on the active uncontrolled row", () => {
    const tree = Tree({
      selectedId: "second",
      items: [
        { id: "first", label: "First" },
        { id: "second", label: "Second" },
        { id: "third", label: "Third" },
      ],
    });

    expect(childAt(tree, 0).props.bindings).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "tree.previous" }),
        expect.objectContaining({ commandId: "tree.next" }),
      ]),
    );
    expect(childAt(tree, 1).props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "tree.previous",
          keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
        }),
        expect.objectContaining({
          commandId: "tree.next",
          keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }],
        }),
        expect.objectContaining({ commandId: "tree.first", keyboardRoutes: [{ keys: ["Home"] }] }),
        expect.objectContaining({ commandId: "tree.last", keyboardRoutes: [{ keys: ["End"] }] }),
      ]),
    );
  });

  it("keeps wheel scrolling on the active tree item", async () => {
    const controller = new TreeController({
      items: [
        { id: "first", label: "First" },
        { id: "second", label: "Second" },
      ],
    });
    const tree = Tree({
      controller,
      items: [
        { id: "first", label: "First" },
        { id: "second", label: "Second" },
      ],
    });
    const scene = projectUi(tree);
    const active = requireActiveTreeItem(scene.nodes);
    expect(active.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "tree.scroll",
          pointerRoutes: [{ gesture: "scroll", button: null }],
        }),
      ]),
    );

    const registry = createActionRegistry();
    expect(
      registry.register("tree.scroll", (context) => {
        expect(dispatchControllerAction(controller, context, { delta: 1 })).toMatchObject({
          ok: true,
        });
      }),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, active.id, {
        kind: "pointer",
        gesture: "scroll",
        button: null,
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "tree.scroll" } });
    expect(controller.snapshot.activeId).toBe("second");
  });

  it("auto-scrolls a deep uncontrolled selection into a bounded semantic window", async () => {
    const items = Array.from({ length: 4_100 }, (_, index) => ({
      id: `node-${String(index)}`,
      label: `Node ${String(index)}`,
    }));
    const result = renderElement(Tree({ selectedId: "node-4095", items, maxVisibleItems: 4 }), {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 80, rows: 8 },
    });
    const rendered = requireRender(result);

    const rows = rendered.scene.nodes.filter((node) => node.semantics?.role === "treeitem");
    expect(rows.map((node) => node.semantics?.name)).toEqual([
      "Node 4094",
      "Node 4095",
      "Node 4096",
      "Node 4097",
    ]);
    const active = requireActiveTreeItem(rows);
    expect(active).toMatchObject({
      semantics: {
        role: "treeitem",
        name: "Node 4095",
        value: "depth 0",
        state: { selected: true, disabled: false },
      },
    });
    const placement = rendered.result.layout.placements.find(
      (candidate) => candidate.id === active.id,
    );
    expect(placement?.visible).toBe(true);
    expect(rendered.interaction.focusOrder).toEqual([BigInt(active.id)]);

    const registry = createActionRegistry();
    expect(registry.register("tree.next", () => undefined)).toMatchObject({ ok: true });
    const dispatched = await registry.dispatch(rendered.scene, active.id, {
      kind: "keyboard",
      key: "ArrowDown",
    });
    expect(dispatched).toMatchObject({
      ok: true,
      value: { commandId: "tree.next", inputRoute: "keyboard" },
    });
  });

  it("routes a context toggle to its clicked branch through the public registry", async () => {
    const controller = new TreeController({
      items: [
        { id: "active", label: "Active" },
        {
          id: "branch",
          label: "Branch",
          expanded: true,
          children: [{ id: "leaf", label: "Leaf" }],
        },
      ],
    });
    const tree = Tree({
      controller,
      items: [
        { id: "active", label: "Active" },
        {
          id: "branch",
          label: "Branch",
          expanded: true,
          children: [{ id: "leaf", label: "Leaf" }],
        },
      ],
    });
    const scene = projectUi(tree);
    const branch = requireTreeNode(scene, "Branch");
    const selectBinding = branch.bindings.find((binding) => binding.commandId === "tree.select");
    const toggleBinding = branch.bindings.find((binding) => binding.commandId === "tree.toggle");
    expect(toggleBinding?.actionId).toBeDefined();
    expect(toggleBinding?.actionId).not.toBe(selectBinding?.actionId);

    const registry = createActionRegistry();
    expect(
      registry.register("tree.toggle", (context) => {
        const result = dispatchControllerAction(controller, context);
        expect(result).toMatchObject({ ok: true });
      }),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, branch.id, {
        kind: "pointer",
        gesture: "context",
        button: "secondary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "tree.toggle" } });
    expect(controller.snapshot.activeId).toBe("branch");
    expect(controller.snapshot.visibleItems).toEqual([
      expect.objectContaining({ id: "active" }),
      expect.objectContaining({ id: "branch", expanded: false }),
    ]);
  });

  it("keeps disabled rows semantic and bounds controlled projections on resize", () => {
    const controller = new TreeController({
      items: [
        {
          id: "root",
          label: "Root",
          expanded: true,
          children: [
            { id: "disabled", label: "Disabled", disabled: true },
            { id: "child", label: "Child" },
          ],
        },
        { id: "sibling", label: "Sibling" },
      ],
    });
    const tree = Tree({
      id: "disabled-tree",
      controller,
      items: [
        {
          id: "root",
          label: "Root",
          expanded: true,
          children: [
            { id: "disabled", label: "Disabled", disabled: true },
            { id: "child", label: "Child" },
          ],
        },
        { id: "sibling", label: "Sibling" },
      ],
      maxVisibleItems: 2,
    });
    expect(tree.props).toMatchObject({ semantics: { role: "tree", value: "2 visible items" } });
    expect(tree.children).toHaveLength(2);
    expect(childAt(tree, 1).props).toMatchObject({
      id: "disabled-tree:tree-item:key-disabled",
      semantics: { role: "treeitem", state: { disabled: true } },
      style: { interaction: { disabled: true, focusable: false } },
    });
  });

  it("keeps a controlled active descendant visible when the projection is bounded", () => {
    const items = [
      { id: "one", label: "One" },
      { id: "two", label: "Two" },
      { id: "three", label: "Three" },
      { id: "four", label: "Four" },
    ];
    const controller = new TreeController({ items, activeId: "three" });
    const tree = Tree({ id: "active-tree", controller, items, maxVisibleItems: 2 });

    expect(tree.children).toHaveLength(2);
    expect(childAt(tree, 0).props).toMatchObject({
      id: "active-tree:tree-item:key-two",
      style: { interaction: { focusable: false } },
    });
    expect(childAt(tree, 1).props).toMatchObject({
      id: "active-tree:tree-item:key-three",
      style: { interaction: { focusable: true } },
    });
  });

  it("materializes the first enabled nested item after disabled branches", () => {
    const tree = Tree({
      id: "nested-tree",
      maxVisibleItems: 2,
      items: [
        {
          id: "disabled-root",
          label: "Disabled root",
          disabled: true,
          expanded: true,
          children: [{ id: "disabled-child", label: "Disabled child", disabled: true }],
        },
        {
          id: "enabled-root",
          label: "Enabled root",
          expanded: true,
          children: [{ id: "enabled-child", label: "Enabled child" }],
        },
      ],
    });

    expect(tree.children).toHaveLength(2);
    expect(childAt(tree, 0).props).toMatchObject({
      id: "nested-tree:tree-item:key-enabled-root",
      style: { interaction: { disabled: false, focusable: true } },
    });
    expect(childAt(tree, 1).props).toMatchObject({
      id: "nested-tree:tree-item:key-enabled-child",
      style: { interaction: { disabled: false, focusable: false } },
    });
  });

  it("uses the same stable row identity for bounded pointer and keyboard routes", () => {
    const items = [
      { id: "one", label: "One" },
      { id: "two", label: "Two" },
      { id: "three", label: "Three" },
      { id: "four", label: "Four" },
      { id: "five", label: "Five" },
    ];
    const controller = new TreeController({ items, activeId: "four" });
    const scene = projectUi(Tree({ controller, items, maxVisibleItems: 2 }));
    const three = requireTreeNode(scene, "Three");

    expect(
      dispatchControllerAction(controller, {
        nodeId: three.id,
        actionId: "three",
        commandId: "tree.select",
        inputRoute: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).toMatchObject({
      ok: true,
      value: { commandId: "tree.select", snapshot: { activeId: "three" } },
    });

    const activeScene = projectUi(Tree({ controller, items, maxVisibleItems: 2 }));
    const activeThree = requireTreeNode(activeScene, "Three");
    const next = requireTreeBinding(activeThree, "tree.next");

    expect(
      dispatchControllerAction(controller, {
        nodeId: activeThree.id,
        actionId: next.actionId,
        commandId: "tree.next",
        inputRoute: "keyboard",
        key: "ArrowDown",
      }),
    ).toMatchObject({
      ok: true,
      value: { commandId: "tree.next", snapshot: { activeId: "four" } },
    });
  });

  it("keeps the tree root non-focusable and propagates disabled state", () => {
    const tree = Tree({
      style: { interaction: { disabled: true, focusable: true } },
      items: [{ id: "only", label: "Only" }],
    });

    expect(tree.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      semantics: { role: "tree", state: { disabled: true } },
    });
    expect(childAt(tree, 0).props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      semantics: { state: { disabled: true } },
    });
  });

  it("projects current controller state after setItems keeps the tree shape", () => {
    const controller = new TreeController({
      items: [
        { id: "root", label: "controller root" },
        { id: "other", label: "controller other", selected: true },
      ],
      selectedId: "other",
    });
    const items = [
      {
        id: "root",
        label: "prop root",
        description: "prop metadata",
        commandId: "tree.custom",
      },
      { id: "other", label: "prop other" },
    ];

    expect(
      controller.setItems([
        { id: "root", label: "updated root", disabled: true },
        { id: "other", label: "updated other" },
      ]),
    ).toMatchObject({ ok: true });

    const tree = Tree({ controller, items });
    const root = childAt(tree, 0);
    const other = childAt(tree, 1);
    expect(root.props).toMatchObject({
      label: "updated root",
      semantics: { name: "updated root", state: { disabled: true, selected: false } },
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [expect.objectContaining({ commandId: "tree.custom" })],
    });
    expect(childAt(root, 1).props).toMatchObject({ text: "prop metadata" });
    expect(childAt(root, 0).props).toMatchObject({ text: "  updated root" });
    expect(other.props).toMatchObject({
      label: "updated other",
      semantics: { name: "updated other", state: { disabled: false, selected: true } },
    });
    expect(childAt(other, 0).props).toMatchObject({ text: "  updated other" });
  });

  it("fails closed to bounded uncontrolled projection when input contains a cycle", () => {
    type MutableTreeItem = {
      id: string;
      label: string;
      expanded?: boolean;
      children?: MutableTreeItem[];
    };
    const cyclic: MutableTreeItem = { id: "cycle", label: "Cycle", expanded: true };
    cyclic.children = [cyclic];
    const tree = Tree({ id: "cycle-tree", items: [cyclic] });
    expect(tree.children).toHaveLength(1);
    expect(childAt(tree, 0).props).toMatchObject({
      id: "cycle-tree:tree-item:key-cycle",
      semantics: { role: "treeitem", state: { expanded: true } },
    });
  });

  it("keeps duplicate identities from creating multiple focus targets", () => {
    const tree = Tree({
      id: "duplicate-tree",
      selectedId: "duplicate",
      items: [
        { id: "duplicate", label: "First" },
        { id: "duplicate", label: "Second" },
      ],
    });

    expect(tree.children).toHaveLength(1);
    expect(childAt(tree, 0).props).toMatchObject({
      id: "duplicate-tree:tree-item:key-duplicate",
      label: "First",
      style: { interaction: { focusable: true } },
    });
  });
});
