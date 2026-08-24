import { describe, expect, it } from "vitest";

import {
  List,
  Button,
  AppShell,
  Drawer,
  Navbar,
  Panel,
  ResponsiveShell,
  Sidebar,
  Stack,
  Text,
  responsiveMode,
  boundedColumns,
  createActionRegistry,
} from "../src/index.ts";
import {
  boundedRows,
  boundedShellViewport,
  coalesceShellViewport,
  compactShell,
  resolveShellRowBudget,
} from "../src/catalogue/shell-policy.ts";
import { renderElement } from "@sytui/jsx";
import { childAt, dispatchPair, nodeForRole, projectUi, requireRender } from "./helpers.ts";

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function isContentNode(node: {
  readonly semantics: { readonly role: string; readonly name?: string } | null;
}): boolean {
  return (
    node.semantics?.role === "region" &&
    (node.semantics.name === "application content" || node.semantics.name === "main content")
  );
}

function isDrawerNavigation(node: {
  readonly semantics: { readonly role: string; readonly name?: string } | null;
}): boolean {
  return node.semantics?.role === "list" && node.semantics.name === "sidebar";
}

const EXPECTED_SHELL_RELATIONSHIP_COUNT: Readonly<Record<20 | 40 | 80 | 120, number>> = {
  20: 2,
  40: 6,
  80: 6,
  120: 6,
};

function expectedShellRelationshipCount(columns: number): number {
  if (columns !== 20 && columns !== 40 && columns !== 80 && columns !== 120) {
    throw new Error(`unexpected shell width ${String(columns)}`);
  }
  return EXPECTED_SHELL_RELATIONSHIP_COUNT[columns];
}

describe("@sytui/ui responsive shell", () => {
  it("keeps auto width bounded until the renderer supplies its viewport", () => {
    expect(boundedColumns("auto")).toBe(80);
    expect(boundedColumns(undefined)).toBe(80);
  });

  it("bounds row-aware compact policy and coalesces repeated resize dimensions", () => {
    expect(boundedRows(0)).toBe(1);
    expect(boundedRows(Number.POSITIVE_INFINITY)).toBe(1);
    expect(boundedRows(40_000)).toBe(32_768);
    expect(boundedShellViewport(20, 2)).toEqual({ columns: 20, rows: 2 });
    expect(compactShell(20, 2)).toBe(true);
    expect(compactShell(40, 2)).toBe(false);
    expect(compactShell(20, 7)).toBe(false);

    const first = coalesceShellViewport(undefined, { columns: 20, rows: 2 });
    expect(coalesceShellViewport(first, { columns: 20, rows: 2 })).toBe(first);
    expect(coalesceShellViewport(first, { columns: 120, rows: 40 })).toEqual({
      columns: 120,
      rows: 40,
    });
    expect(resolveShellRowBudget(2, { commandBar: true, navbar: true, status: true })).toEqual({
      viewport: 2,
      commandBar: 1,
      navbar: 0,
      body: 1,
      legend: 0,
      status: 0,
    });
  });

  it("exports composable shell primitives with semantic roles", () => {
    const shell = Stack({
      children: [
        Navbar({ children: Text({ text: "SyTUI" }) }),
        Sidebar({ children: Text({ text: "Files" }) }),
        Panel({ label: "content", children: Text({ text: "Ready" }) }),
      ],
    });

    expect(shell.kind).toBe("view");
    expect(shell.children).toHaveLength(3);
    expect(shell.children[0]?.props).toMatchObject({ semantics: { role: "application" } });
    expect(shell.children[1]?.props).toMatchObject({ semantics: { role: "list" } });
    expect(shell.children[2]?.props).toMatchObject({ semantics: { role: "region" } });
  });

  it("keeps a soft command bar reachable before the body at a short narrow height", () => {
    const shell = AppShell({
      id: "compact-app",
      columns: 20,
      rows: 2,
      softCommandBar: [
        Button({ label: "run", commandId: "task.run", children: Text({ text: "run" }) }),
        Button({ label: "stop", commandId: "task.stop", children: Text({ text: "stop" }) }),
      ],
      sidebar: Text({ text: "files" }),
      children: Button({
        label: "open",
        commandId: "content.open",
        children: Text({ text: "open" }),
      }),
    });
    const rendered = requireRender(
      renderElement(shell, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );
    const toolbar = required(
      rendered.scene.nodes.find((node) => node.semantics?.role === "toolbar"),
      "missing soft command bar",
    );
    const run = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "run"),
      "missing run command",
    );
    expect(
      rendered.result.layout.placements.find((candidate) => candidate.id === toolbar.id)?.visible,
    ).toBe(true);
    expect(
      rendered.result.layout.placements.find((candidate) => candidate.id === run.id)?.visible,
    ).toBe(true);
    const content = required(rendered.scene.nodes.find(isContentNode), "missing main content");
    expect(
      rendered.result.layout.placements.find((candidate) => candidate.id === content.id)?.visible,
    ).toBe(true);
    const runBinding = required(
      run.bindings.find((binding) => binding.commandId === "task.run"),
      "missing run binding",
    );
    expect(runBinding.keyboardRoutes).toEqual([{ keys: ["Enter"] }, { keys: [" "] }]);
    expect(runBinding.pointerRoutes).toEqual([{ gesture: "activate", button: "primary" }]);
  });

  it("admits only budgeted chrome at compact heights", () => {
    const noActionAtOneRow = AppShell({
      id: "one-row-shell",
      columns: 20,
      rows: 1,
      navbar: Text({ text: "workspace" }),
      legend: Text({ text: "shortcuts" }),
      statusBar: Text({ text: "ready" }),
      children: Text({ text: "content" }),
    });
    expect(noActionAtOneRow.children).toHaveLength(1);
    expect(noActionAtOneRow.props).toMatchObject({
      semantics: {
        relationships: ["one-row-shell:content"],
      },
    });

    const allChromeAtTwoRows = AppShell({
      id: "two-row-shell",
      columns: 20,
      rows: 2,
      softCommandBar: Text({ text: "commands" }),
      navbar: Text({ text: "workspace" }),
      legend: Text({ text: "shortcuts" }),
      statusBar: Text({ text: "ready" }),
      sidebar: Text({ text: "files" }),
      children: Text({ text: "content" }),
    });
    expect(allChromeAtTwoRows.props).toMatchObject({
      semantics: {
        relationships: ["two-row-shell:soft-command-bar", "two-row-shell:content"],
      },
    });
    expect(
      requireRender(
        renderElement(allChromeAtTwoRows, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 2 },
        }),
      ).scene.nodes.length,
    ).toBeGreaterThan(0);
  });

  it.each([
    { rows: 1, relationships: ["compact-1:content"] },
    { rows: 2, relationships: ["compact-2:soft-command-bar", "compact-2:content"] },
  ])("keeps the body visible with all optional chrome at 20x$rows", ({ rows, relationships }) => {
    const shell = AppShell({
      id: `compact-${rows}`,
      columns: 20,
      rows,
      softCommandBar: Text({ text: "commands" }),
      navbar: Text({ text: "workspace" }),
      legend: Text({ text: "shortcuts" }),
      statusBar: Text({ text: "ready" }),
      sidebar: Text({ text: "files" }),
      children: Text({ text: "content" }),
    });
    const rendered = requireRender(
      renderElement(shell, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows },
      }),
    );
    const content = required(rendered.scene.nodes.find(isContentNode), "missing main content");
    expect(
      rendered.result.layout.placements.find((candidate) => candidate.id === content.id)?.visible,
    ).toBe(true);
    const semantics = shell.props.semantics;
    expect(semantics).toMatchObject({ relationships });
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "navigation")).toBe(false);
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "shortcuts")).toBe(false);
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "status")).toBe(false);
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "open sidebar")).toBe(
      false,
    );
  });

  it.each([20, 40, 80, 120])(
    "keeps compact shell relationships real and bounded at %i columns",
    (columns) => {
      const id = "o".repeat(128);
      const shell = AppShell({
        id,
        columns,
        rows: 2,
        softCommandBar: Text({ text: "commands" }),
        navbar: Text({ text: "workspace" }),
        legend: Text({ text: "shortcuts" }),
        statusBar: Text({ text: "ready" }),
        sidebar: Text({ text: "files" }),
        children: Text({ text: "content" }),
      });
      const rendered = requireRender(
        renderElement(shell, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 2 },
        }),
      );
      const application = required(
        rendered.scene.nodes.find((node) => node.semantics?.role === "application"),
        "missing application landmark",
      );
      const nodeIds = new Set(rendered.scene.nodes.map((node) => node.id));
      const relationships = required(application.semantics?.relationships, "missing relationships");

      expect(rendered.scene.nodes.every((node) => node.id.length <= 128)).toBe(true);
      expect(relationships.every((relationship) => nodeIds.has(relationship))).toBe(true);
      expect(relationships.length).toBe(expectedShellRelationshipCount(columns));
    },
  );

  it("applies one narrow policy to stack and drawer shell layouts", async () => {
    expect(responsiveMode(20)).toBe("narrow");
    expect(responsiveMode(39)).toBe("narrow");
    expect(responsiveMode(40)).toBe("wide");
    expect(responsiveMode(80)).toBe("wide");
    expect(responsiveMode(Number.NaN)).toBe("narrow");

    const sidebar = List({
      id: "navigation-list",
      label: "navigation",
      items: [{ id: "home", label: "home", commandId: "navigation.home" }],
    });
    const stacked = ResponsiveShell({
      id: "stacked-shell",
      columns: 20,
      narrowMode: "stack",
      sidebar,
      children: Text({ text: "main content" }),
    });
    expect(stacked.props).toMatchObject({
      style: { layout: { direction: "column" } },
      semantics: { role: "application", name: "application" },
    });
    expect(childAt(stacked, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 20 } } },
    });

    const open = ResponsiveShell({
      id: "drawer-shell",
      columns: 20,
      sidebar,
      drawerOpen: true,
      children: Text({ text: "main content" }),
    });
    const toggle = childAt(open, 0);
    const drawer = childAt(open, 2);
    expect(
      Drawer({ open: true, label: "quick menu", children: Text({ text: "menu" }) }),
    ).toMatchObject({ kind: "overlay", props: { semantics: { role: "menu" } } });
    expect(
      Drawer({
        open: true,
        dismissible: false,
        label: "persistent menu",
        children: Text({ text: "menu" }),
      }).props,
    ).not.toHaveProperty("bindings");
    expect(toggle.props).toMatchObject({
      semantics: { role: "button", name: "open sidebar" },
      bindings: [
        {
          commandId: "shell.drawer.toggle",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    expect(toggle.props).toMatchObject({ semantics: { state: { expanded: true } } });
    expect(drawer).toMatchObject({
      kind: "overlay",
      props: {
        semantics: { role: "menu", name: "sidebar" },
        bindings: [
          {
            commandId: "shell.drawer.close",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });

    const scene = projectUi(open);
    const registry = createActionRegistry();
    const calls: string[] = [];
    for (const commandId of ["shell.drawer.toggle", "shell.drawer.close"]) {
      expect(
        registry.register(commandId, () => {
          calls.push(commandId);
        }),
      ).toMatchObject({ ok: true });
    }
    await dispatchPair(registry, scene, "shell.drawer.toggle", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "shell.drawer.close", "Escape", "context", "secondary");
    expect(calls).toEqual([
      "shell.drawer.toggle",
      "shell.drawer.toggle",
      "shell.drawer.close",
      "shell.drawer.close",
    ]);

    const rendered = requireRender(
      renderElement(open, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    const toggleNode = nodeForRole(rendered.scene, "button");
    const menuNode = nodeForRole(rendered.scene, "menu");
    expect(rendered.interaction.focusOrder).toContain(BigInt(toggleNode.id));
    expect(rendered.interaction.focusOrder).toContain(BigInt(menuNode.id));
    expect(
      rendered.interaction.hitRegions.some((region) => region.targetId === BigInt(toggleNode.id)),
    ).toBe(true);
    expect(
      rendered.interaction.hitRegions.some((region) => region.targetId === BigInt(menuNode.id)),
    ).toBe(true);
  });

  it("keeps the wide shell as a fixed sidebar and flexible content row", () => {
    const shell = ResponsiveShell({
      id: "wide-shell",
      columns: 80,
      sidebarWidth: 18,
      sidebar: Text({ text: "navigation" }),
      children: Text({ text: "content" }),
    });

    expect(shell.props).toMatchObject({ style: { layout: { direction: "row" } } });
    expect(childAt(shell, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 18 } } },
    });
    expect(childAt(shell, 1).props).toMatchObject({
      style: { layout: { width: { kind: "fraction", weight: 1 } } },
    });
    expect(shell.children).toHaveLength(2);
  });

  it.each([40, 80, 120])("keeps content visible at %i columns", (columns) => {
    const rendered = requireRender(
      renderElement(
        ResponsiveShell({
          id: `wide-${columns}`,
          columns,
          sidebar: Text({ text: "navigation" }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        },
      ),
    );
    const content = required(
      rendered.scene.nodes.find(isContentNode),
      `missing content node at ${columns} columns`,
    );
    const placement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === content.id),
      `missing content placement at ${columns} columns`,
    );
    expect(placement.visible).toBe(true);
    expect(placement.rect).toMatchObject({ x: 24, width: columns - 24 });
  });

  it("keeps a narrow stacked shell usable at twenty columns", () => {
    const rendered = requireRender(
      renderElement(
        ResponsiveShell({
          id: "narrow-stack",
          columns: 20,
          narrowMode: "stack",
          sidebar: Text({ text: "navigation" }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    const navigation = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "sidebar"),
      "missing narrow navigation",
    );
    const content = required(rendered.scene.nodes.find(isContentNode), "missing narrow content");
    const navigationPlacement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === navigation.id),
      "missing narrow navigation placement",
    );
    const contentPlacement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === content.id),
      "missing narrow content placement",
    );
    expect(navigationPlacement).toMatchObject({ visible: true, rect: { x: 0, width: 20 } });
    expect(contentPlacement.visible).toBe(true);
  });

  it("fits an open drawer and its navigation panel inside twenty columns", () => {
    const rendered = requireRender(
      renderElement(
        ResponsiveShell({
          id: "narrow-drawer",
          columns: 20,
          drawerOpen: true,
          sidebar: Text({ text: "navigation" }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    const drawerNavigation = required(
      rendered.scene.nodes.find(isDrawerNavigation),
      "missing drawer navigation",
    );
    const placement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === drawerNavigation.id),
      "missing drawer navigation placement",
    );
    expect(placement).toMatchObject({ visible: true, rect: { x: 0, width: 15 } });
    expect(placement.rect.width).toBeLessThanOrEqual(20);
  });

  it("lets a focus model expand the sidebar without changing shell semantics", () => {
    const collapsed = ResponsiveShell({
      columns: 80,
      sidebarExpanded: false,
      sidebar: Text({ text: "navigation" }),
      children: Text({ text: "content" }),
    });
    const expanded = ResponsiveShell({
      columns: 80,
      sidebarExpanded: true,
      sidebar: Text({ text: "navigation" }),
      children: Text({ text: "content" }),
    });
    expect(childAt(collapsed, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 3 } } },
      semantics: { state: { expanded: false } },
    });
    expect(childAt(expanded, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 24 } } },
      semantics: { state: { expanded: true } },
    });
  });
});
