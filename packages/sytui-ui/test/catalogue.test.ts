import { describe, expect, it } from "vitest";

import { AppShell, Button, Chart, CommandPalette, StatusBar, Text, Tree } from "../src/index.ts";
import { childAt, projectUi, requireRender } from "./helpers.ts";
import { renderElement, type UIElement, type UIPropValue } from "@sytui/jsx";

function semanticRelationships(element: UIElement): readonly UIPropValue[] {
  const semantics = element.props.semantics;
  if (semantics === undefined || !isPropRecord(semantics)) {
    throw new Error("missing semantic metadata");
  }
  const relationships = semantics.relationships;
  if (!isPropArray(relationships)) throw new Error("missing semantic relationships");
  return relationships;
}

function isPropRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPropArray(value: UIPropValue): value is readonly UIPropValue[] {
  return Array.isArray(value);
}

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

describe("@sytui/ui component catalogue", () => {
  it("keeps app landmarks and changes navigation structure below the narrow breakpoint", () => {
    const wide = AppShell({
      id: "app",
      columns: 80,
      navbar: Text({ text: "workspace" }),
      sidebar: Text({ text: "files" }),
      statusBar: Text({ text: "ready" }),
      children: Text({ text: "content" }),
    });
    const narrow = AppShell({
      id: "app",
      columns: 20,
      sidebar: Text({ text: "files" }),
      sidebarOpen: true,
      children: Text({ text: "content" }),
    });

    expect(wide.props).toMatchObject({
      semantics: {
        role: "application",
        name: "application",
        relationships: ["app:navbar", "app:sidebar", "app:content", "app:status"],
      },
    });
    expect(wide.children).toHaveLength(3);
    expect(childAt(childAt(wide, 1), 0).props).toMatchObject({
      semantics: { role: "list", name: "sidebar" },
    });
    expect(narrow.children).toHaveLength(1);
    expect(childAt(childAt(narrow, 0), 0).props).toMatchObject({
      semantics: { role: "button", state: { expanded: true } },
      bindings: [{ commandId: "shell.sidebar.toggle", pointerRoutes: [{ gesture: "activate" }] }],
    });
    expect(childAt(childAt(narrow, 0), 2).props).toMatchObject({
      semantics: { role: "menu", name: "sidebar" },
    });

    const closedNarrow = AppShell({
      id: "app",
      columns: 20,
      sidebar: Text({ text: "files" }),
      children: Text({ text: "content" }),
    });
    expect(semanticRelationships(closedNarrow)).toEqual(["app:content"]);
    expect(
      renderElement(closedNarrow, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 8 },
      }).ok,
    ).toBe(true);
  });

  it.each([
    { columns: 20, drawer: true },
    { columns: 40, drawer: false },
  ])("derives omitted shell columns from the renderer at $columns cells", ({ columns, drawer }) => {
    const shell = AppShell({
      id: `auto-shell-${String(columns)}`,
      sidebar: Button({
        id: "task",
        label: "run task",
        commandId: "task.run",
        children: Text({ text: "run task" }),
      }),
      sidebarOpen: true,
      children: Text({ text: "content" }),
    });
    const rendered = requireRender(
      renderElement(shell, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns, rows: 8 },
      }),
    );
    const task = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "run task"),
      `missing task at ${String(columns)} columns`,
    );
    const placement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === task.id),
      `missing task placement at ${String(columns)} columns`,
    );
    expect(placement.visible).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "menu")).toBe(drawer);
    expect(rendered.scene.nodes.some((node) => node.semantics?.role === "list")).toBe(true);
  });

  it("gives actionable status items paired routes while keeping passive status semantic", () => {
    const status = StatusBar({
      items: [
        { id: "branch", label: "branch", value: "main" },
        { id: "sync", label: "sync", value: "push", commandId: "sync.push", tone: "accent" },
      ],
    });

    expect(status.props).toMatchObject({
      semantics: { role: "status", value: "2 status items", live: "polite" },
    });
    expect(childAt(status, 0).props).toMatchObject({
      semantics: { role: "status", value: "main" },
    });
    expect(childAt(status, 2).props).toMatchObject({
      semantics: { role: "button" },
      bindings: [
        {
          commandId: "sync.push",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });
  });

  it("keeps command palette filtering controlled and exposes query plus result semantics", () => {
    const closed = CommandPalette({ items: [], open: false });
    const open = CommandPalette({
      id: "palette",
      open: true,
      query: "bu",
      items: [{ id: "build", label: "Build", description: "run checks", commandId: "task.build" }],
    });

    expect(closed.children).toHaveLength(0);
    expect(open.props).toMatchObject({ semantics: { role: "dialog", name: "command palette" } });
    const content = childAt(open, 0);
    expect(childAt(content, 0).props).toMatchObject({
      semantics: {
        role: "textbox",
        name: "command search",
        value: "bu",
        relationships: ["palette:results"],
      },
    });
    expect(childAt(content, 1).props).toMatchObject({
      semantics: { role: "list", name: "command palette results" },
    });
    expect(semanticRelationships(childAt(content, 1))).toEqual(
      expect.arrayContaining(["palette:query", "palette:results:list-item:key-build"]),
    );
    const result = childAt(childAt(content, 1), 0);
    expect(result.props).toMatchObject({ semantics: { role: "listitem", name: "Build" } });
    expect(result.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "task.build" })]),
    );
  });

  it("keeps narrow drawer tasks, content, focus, and outside-click dismissal reachable", () => {
    const shell = AppShell({
      id: "responsive-app",
      columns: 20,
      sidebar: Button({
        id: "task",
        label: "run task",
        commandId: "task.run",
        children: Text({ text: "run task" }),
      }),
      sidebarOpen: true,
      children: Button({
        id: "content-action",
        label: "open content",
        commandId: "content.open",
        children: Text({ text: "open content" }),
      }),
    });
    const rendered = requireRender(
      renderElement(shell, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    const task = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "run task"),
      "missing run task action",
    );
    const content = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "main content"),
      "missing main content",
    );
    const drawer = required(
      rendered.scene.nodes.find((node) => node.semantics?.role === "menu"),
      "missing sidebar drawer",
    );
    const backdrop = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "close sidebar"),
      "missing sidebar backdrop",
    );
    expect(backdrop).toMatchObject({
      style: { interaction: { focusable: false, pointerEvents: "auto" } },
      bindings: [
        {
          commandId: "shell.sidebar.close",
          pointerRoutes: [
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ],
        },
      ],
    });
    for (const node of [task, content, drawer, backdrop]) {
      const placement = rendered.result.layout.placements.find(
        (candidate) => candidate.id === node.id,
      );
      expect(placement, `missing placement for ${node.id}`).toMatchObject({
        visible: true,
      });
    }
    expect(rendered.interaction.focusOrder).toContain(BigInt(task.id));
    expect(rendered.interaction.focusOrder).toContain(BigInt(drawer.id));
    expect(rendered.interaction.hitRegions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetId: BigInt(task.id) }),
        expect.objectContaining({ targetId: BigInt(backdrop.id) }),
      ]),
    );
    const closeBinding = rendered.scene.nodes
      .flatMap((node) => node.bindings)
      .find((binding) => binding.commandId === "shell.sidebar.close");
    expect(closeBinding?.keyboardRoutes).toEqual([{ keys: ["Escape"] }]);
    expect(closeBinding?.pointerRoutes).toEqual([{ gesture: "context", button: "secondary" }]);
  });

  it("flattens expanded tree branches with separate select and toggle routes", () => {
    const tree = Tree({
      id: "tree",
      selectedId: "child",
      items: [
        {
          id: "root",
          label: "Root",
          expanded: true,
          children: [{ id: "child", label: "Child" }],
        },
        { id: "other", label: "Other" },
      ],
    });

    expect(tree.props).toMatchObject({
      semantics: { role: "tree", value: "3 visible items" },
    });
    expect(tree.children).toHaveLength(3);
    expect(childAt(tree, 0).props).toMatchObject({
      semantics: { role: "treeitem", state: { expanded: true, selected: false } },
      bindings: [
        { commandId: "tree.select", keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }] },
        {
          commandId: "tree.toggle",
          keyboardRoutes: [],
          pointerRoutes: [{ gesture: "context", button: "secondary" }],
        },
        { commandId: "tree.collapse", keyboardRoutes: [{ keys: ["ArrowLeft"] }] },
        { commandId: "tree.expand", keyboardRoutes: [{ keys: ["ArrowRight"] }] },
      ],
    });
    expect(childAt(tree, 1).props).toMatchObject({
      semantics: {
        role: "treeitem",
        name: "Child",
        relationships: ["tree"],
        state: { selected: true, expanded: null },
      },
    });
  });

  it("keeps chart values accessible and switches to a linear summary at twenty columns", () => {
    const chart = Chart({
      id: "usage-chart",
      columns: 20,
      points: [
        { id: "one", label: "one", value: 3 },
        { id: "two", label: "two", value: 7 },
      ],
      valueSuffix: "%",
    });

    expect(chart.props).toMatchObject({
      semantics: {
        role: "chart",
        value: "one: 3%, two: 7%",
        relationships: ["usage-chart:chart-point:key-one", "usage-chart:chart-point:key-two"],
      },
    });
    expect(chart.children[0]?.children[0]?.props).toMatchObject({ text: "one: 3%" });
    const rendered = requireRender(
      renderElement(chart, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    expect(rendered.cellFrame).toMatchObject({ columns: 20, rows: 4 });
    expect(projectUi(chart).nodes.some((node) => node.semantics?.role === "chart")).toBe(true);
  });
});
