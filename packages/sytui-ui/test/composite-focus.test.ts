import { describe, expect, it } from "vitest";

import { FocusManager } from "@sytui/core";
import { renderElement, View, type RenderedElement, type UIElement } from "@sytui/jsx";
import {
  Button,
  List,
  ListController,
  Table,
  Tabs,
  TabsController,
  Tree,
  createActionBinding,
  dispatchControllerAction,
  createActionRegistry,
} from "../src/index.ts";
import type { SceneSnapshot } from "@sytui/spec";

function render(element: UIElement): RenderedElement {
  const result = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 80, rows: 20 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function roleNodes(scene: SceneSnapshot, role: "listitem" | "row" | "tab" | "treeitem") {
  return scene.nodes.filter((node) => node.semantics?.role === role);
}

function activeNode(
  scene: SceneSnapshot,
  role: "listitem" | "row" | "tab" | "treeitem",
): SceneSnapshot["nodes"][number] {
  const node = roleNodes(scene, role).find((candidate) => candidate.style.interaction.focusable);
  if (node === undefined) throw new Error(`missing active ${role}`);
  return node;
}

function requireRoleNode(
  scene: SceneSnapshot,
  role: "list" | "listitem" | "row" | "tab" | "treeitem",
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === role);
  if (node === undefined) throw new Error(`missing semantic ${role}`);
  return node;
}

function requireFirstNode(
  nodes: readonly SceneSnapshot["nodes"][number][],
): SceneSnapshot["nodes"][number] {
  const node = nodes[0];
  if (node === undefined) throw new Error("missing semantic focus node");
  return node;
}

function requireThreeStops(stops: readonly bigint[]): readonly [bigint, bigint, bigint] {
  const [before, composite, after] = stops;
  if (before === undefined || composite === undefined || after === undefined) {
    throw new Error("missing composite focus trace");
  }
  return [before, composite, after];
}

describe("@sytui/ui composite focus contracts", () => {
  it("publishes one roving tab stop and keeps focus state aligned with selection", () => {
    const cases: readonly Readonly<{
      readonly element: UIElement;
      readonly role: "listitem" | "row" | "tab" | "treeitem";
    }>[] = [
      {
        role: "tab",
        element: Tabs({
          activeId: "logs",
          items: [
            { id: "overview", label: "Overview" },
            { id: "logs", label: "Logs" },
            { id: "disabled", label: "Disabled", disabled: true },
          ],
        }),
      },
      {
        role: "listitem",
        element: List({
          selectedId: "logs",
          items: [
            { id: "overview", label: "Overview" },
            { id: "logs", label: "Logs" },
            { id: "disabled", label: "Disabled", disabled: true },
          ],
        }),
      },
      {
        role: "row",
        element: Table({
          selectedId: "logs",
          columns: [{ id: "name", label: "Name" }],
          rows: [
            { id: "overview", cells: ["Overview"] },
            { id: "logs", cells: ["Logs"] },
            { id: "disabled", cells: ["Disabled"], disabled: true },
          ],
        }),
      },
      {
        role: "treeitem",
        element: Tree({
          selectedId: "logs",
          items: [
            {
              id: "root",
              label: "Root",
              expanded: true,
              children: [{ id: "logs", label: "Logs" }],
            },
            { id: "other", label: "Other" },
          ],
        }),
      },
    ];

    for (const testCase of cases) {
      const rendered = render(testCase.element);
      const semanticNodes = roleNodes(rendered.scene, testCase.role);
      const focusable = semanticNodes.filter((node) => node.style.interaction.focusable);
      const selected = semanticNodes.filter((node) => node.semantics?.state.selected === true);
      const active = requireFirstNode(focusable);

      expect(focusable).toHaveLength(1);
      expect(rendered.interaction.focusOrder).toEqual([BigInt(active.id)]);
      expect(selected).toHaveLength(1);
      expect(active.semantics?.state.selected).toBe(true);
    }
  });

  it("keeps Tab and Shift+Tab on the composite's single stop", () => {
    const rendered = render(
      View({
        children: [
          Button({ id: "before", children: "before" }),
          List({
            id: "files",
            selectedId: "second",
            items: [
              { id: "first", label: "First" },
              { id: "second", label: "Second" },
              { id: "third", label: "Third" },
            ],
          }),
          Button({ id: "after", children: "after" }),
        ],
      }),
    );
    expect(rendered.interaction.focusOrder).toHaveLength(3);

    const focus = new FocusManager();
    expect(focus.replaceScopes(rendered.interaction.focusScopes)).toMatchObject({ ok: true });
    const [before, list, after] = requireThreeStops(rendered.interaction.focusOrder);
    expect(focus.focus(before)).toMatchObject({ ok: true, value: before });
    expect(focus.move("next")).toMatchObject({ ok: true, value: list });
    expect(focus.move("next")).toMatchObject({ ok: true, value: after });
    expect(focus.move("previous")).toMatchObject({ ok: true, value: list });
    expect(focus.move("previous")).toMatchObject({ ok: true, value: before });
  });

  it("routes arrows from the active item instead of the non-focusable parent", async () => {
    const controller = new ListController({
      items: [
        { id: "first", label: "First" },
        { id: "second", label: "Second" },
      ],
      loop: true,
    });
    const list = List({
      id: "files",
      controller,
      items: [
        { id: "first", label: "First" },
        { id: "second", label: "Second" },
      ],
    });
    const rendered = render(list);
    const active = activeNode(rendered.scene, "listitem");
    const root = requireRoleNode(rendered.scene, "list");
    expect(root.style.interaction.focusable).toBe(false);
    expect(active.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "selection.previous" }),
        expect.objectContaining({ commandId: "selection.next" }),
      ]),
    );
    expect(root.bindings).toHaveLength(0);

    const registry = createActionRegistry();
    expect(
      registry.register("selection.next", (context) => {
        expect(dispatchControllerAction(controller, context)).toMatchObject({ ok: true });
      }),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(rendered.scene, active.id, { kind: "keyboard", key: "ArrowDown" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "selection.next" } });
    expect(controller.snapshot.activeIndex).toBe(1);
  });

  it("puts horizontal arrow routes on the active tab", () => {
    const controller = new TabsController({
      items: [
        { id: "first", label: "First" },
        { id: "second", label: "Second" },
      ],
      loop: true,
    });
    const rendered = render(
      Tabs({
        controller,
        items: [
          { id: "first", label: "First" },
          { id: "second", label: "Second" },
        ],
      }),
    );
    const tabs = roleNodes(rendered.scene, "tab");
    expect(tabs.filter((node) => node.style.interaction.focusable)).toHaveLength(1);
    const active = tabs.find((node) => node.style.interaction.focusable);
    expect(active?.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "tabs.select",
          keyboardRoutes: [
            { keys: ["Enter"] },
            { keys: [" "] },
            { keys: ["ArrowLeft"] },
            { keys: ["ArrowRight"] },
          ],
        }),
      ]),
    );
  });

  it("routes caller bindings to the active item without adding a focus stop", async () => {
    const binding = createActionBinding({
      commandId: "surface.refresh",
      title: "refresh surface",
      keyboardRoutes: [{ keys: ["Control+R"] }],
      pointerRoutes: [],
    });
    const rendered = render(
      View({
        children: [
          List({
            id: "files",
            selectedId: "second",
            bindings: [binding],
            items: [
              { id: "first", label: "First" },
              { id: "second", label: "Second" },
            ],
          }),
          Table({
            id: "jobs",
            selectedId: "running",
            bindings: [binding],
            columns: [{ id: "name", label: "name" }],
            rows: [
              { id: "queued", cells: ["queued"] },
              { id: "running", cells: ["running"] },
            ],
          }),
        ],
      }),
    );
    const activeList = activeNode(rendered.scene, "listitem");
    const activeTableRows = roleNodes(rendered.scene, "row").filter(
      (node) => node.semantics?.name?.startsWith("row ") === true,
    );
    const activeTable = requireFirstNode(
      activeTableRows.filter((node) => node.style.interaction.focusable),
    );
    const compositeRoles = new Set(["list", "grid"]);
    const roots = rendered.scene.nodes.filter((node) =>
      compositeRoles.has(String(node.semantics?.role)),
    );

    expect(rendered.interaction.focusOrder).toEqual([
      BigInt(activeList.id),
      BigInt(activeTable.id),
    ]);
    expect(roots.every((node) => node.bindings.length === 0)).toBe(true);
    expect(activeList.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "surface.refresh" })]),
    );
    expect(activeTable.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "surface.refresh" })]),
    );

    const registry = createActionRegistry();
    let dispatches = 0;
    expect(
      registry.register("surface.refresh", () => {
        dispatches += 1;
      }),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(rendered.scene, activeList.id, {
        kind: "keyboard",
        key: "r",
        modifiers: ["control"],
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "surface.refresh" } });
    expect(dispatches).toBe(1);

    const disabled = render(
      List({
        style: { interaction: { disabled: true } },
        bindings: [binding],
        items: [{ id: "only", label: "Only" }],
      }),
    );
    const disabledItem = requireFirstNode(
      roleNodes(disabled.scene, "listitem").filter((node) =>
        node.bindings.some((candidate) => candidate.commandId === "surface.refresh"),
      ),
    );
    expect(disabled.interaction.focusOrder).toEqual([]);
    expect(disabledItem.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "surface.refresh", disabled: true }),
      ]),
    );

    const tabs = render(
      Tabs({
        id: "views",
        activeId: "second",
        bindings: [binding],
        items: [
          { id: "first", label: "First" },
          { id: "second", label: "Second" },
        ],
      }),
    );
    const activeTab = requireFirstNode(
      roleNodes(tabs.scene, "tab").filter((node) => node.style.interaction.focusable),
    );
    expect(activeTab.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "surface.refresh" })]),
    );
    expect(
      tabs.scene.nodes.find((node) => node.semantics?.role === "tablist")?.bindings,
    ).toHaveLength(0);

    const tree = render(
      Tree({
        id: "files-tree",
        selectedId: "second",
        bindings: [binding],
        items: [
          { id: "first", label: "First" },
          { id: "second", label: "Second" },
        ],
      }),
    );
    const activeTreeItem = requireFirstNode(
      roleNodes(tree.scene, "treeitem").filter((node) => node.style.interaction.focusable),
    );
    expect(activeTreeItem.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "surface.refresh" })]),
    );
    expect(tree.scene.nodes.find((node) => node.semantics?.role === "tree")?.bindings).toHaveLength(
      0,
    );

    const disabledTabs = render(
      Tabs({
        style: { interaction: { disabled: true } },
        bindings: [binding],
        items: [{ id: "only", label: "Only" }],
      }),
    );
    expect(disabledTabs.interaction.focusOrder).toEqual([]);
    expect(
      disabledTabs.scene.nodes.find((node) => node.semantics?.role === "tablist"),
    ).toMatchObject({
      semantics: { state: { disabled: true } },
      style: { interaction: { disabled: true, focusable: false } },
    });
  });
});
