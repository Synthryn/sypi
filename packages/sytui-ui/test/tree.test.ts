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
});
