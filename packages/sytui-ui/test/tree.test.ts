import { describe, expect, it } from "vitest";

import { Tree } from "../src/index.ts";
import { childAt } from "./helpers.ts";
import { dispatchControllerAction } from "../src/controllers.ts";
import { TreeController } from "@sytui/controllers";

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
      id: "disabled",
      semantics: { role: "treeitem", state: { disabled: true } },
      style: { interaction: { disabled: true, focusable: false } },
    });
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
    const tree = Tree({ items: [cyclic] });
    expect(tree.children).toHaveLength(1);
    expect(childAt(tree, 0).props).toMatchObject({
      id: "cycle",
      semantics: { role: "treeitem", state: { expanded: true } },
    });
  });
});
