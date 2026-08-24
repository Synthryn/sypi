import { describe, expect, it } from "vitest";

import {
  List,
  ListController,
  Stack,
  createActionRegistry,
  dispatchControllerAction,
} from "../src/index.ts";
import type { UIActionContext, UIElement } from "@sytui/jsx";
import { projectUi } from "./helpers.ts";

const ITEMS = [
  { id: "shared", label: "Shared" },
  { id: "second", label: "Second" },
] as const;

function listItemNodes(
  scene: ReturnType<typeof projectUi>,
): readonly ReturnType<typeof projectUi>["nodes"][number][] {
  return scene.nodes.filter((node) => node.semantics?.role === "listitem");
}

function listItemBinding(
  node: ReturnType<typeof projectUi>["nodes"][number],
): ReturnType<typeof projectUi>["nodes"][number]["bindings"][number] {
  const binding = node.bindings.find((candidate) => candidate.commandId === "list.select");
  if (binding === undefined) throw new Error("missing list selection binding");
  return binding;
}

function requireListItem(
  nodes: readonly ReturnType<typeof projectUi>["nodes"][number][],
  name: string,
  occurrence: number,
): ReturnType<typeof projectUi>["nodes"][number] {
  const node = nodes.filter((candidate) => candidate.semantics?.name === name)[occurrence];
  if (node === undefined) throw new Error(`missing ${name} list item ${String(occurrence)}`);
  return node;
}

function listPair(left: ListController, right: ListController): UIElement {
  return Stack({
    children: [
      List({ id: "left-list", controller: left, items: ITEMS }),
      List({ id: "right-list", controller: right, items: ITEMS }),
    ],
  });
}

function dispatchOrThrow(controller: ListController, context: UIActionContext): void {
  const result = dispatchControllerAction(controller, context);
  if (!result.ok) throw new Error(result.error.code);
}

describe("collection action identity", () => {
  it("admits two lists with the same domain IDs and keeps reorder identity stable", () => {
    const items = [ITEMS[1], ITEMS[0]] as const;
    const first = projectUi(
      Stack({
        children: [List({ id: "left-list", items: ITEMS }), List({ id: "right-list", items })],
      }),
    );
    const rows = listItemNodes(first);
    const actionIds = rows.map((node) => listItemBinding(node).actionId);

    expect(rows).toHaveLength(4);
    expect(new Set(actionIds).size).toBe(actionIds.length);
    expect(actionIds).not.toContain(undefined);

    const reordered = projectUi(List({ id: "left-list", items }));
    const reorderedSecond = requireListItem(listItemNodes(reordered), "Second", 0);
    const initialSecond = requireListItem(
      listItemNodes(projectUi(List({ id: "left-list", items: ITEMS }))),
      "Second",
      0,
    );
    expect(reorderedSecond.id).toBe(initialSecond.id);
    expect(listItemBinding(reorderedSecond).actionId).toBe(listItemBinding(initialSecond).actionId);
  });

  it("routes keyboard and pointer activation to the correct controller instance", async () => {
    const left = new ListController({ items: ITEMS, selectedIndex: 0 });
    const right = new ListController({ items: ITEMS, selectedIndex: 0 });
    const scene = projectUi(listPair(left, right));
    const rows = listItemNodes(scene);
    const leftSecond = requireListItem(rows, "Second", 0);
    const rightSecond = requireListItem(rows, "Second", 1);

    const registry = createActionRegistry();
    expect(
      registry.register("list.select", (context) => {
        dispatchOrThrow(controllerForNode(context, leftSecond.id, left, right), context);
      }),
    ).toMatchObject({ ok: true });

    await expect(
      registry.dispatch(scene, leftSecond.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    await expect(
      registry.dispatch(scene, rightSecond.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });

    expect(left.snapshot.activeIndex).toBe(1);
    expect(right.snapshot.activeIndex).toBe(1);
  });
});

function controllerForNode(
  context: UIActionContext,
  leftNodeId: string,
  left: ListController,
  right: ListController,
): ListController {
  return context.nodeId === leftNodeId ? left : right;
}
