import { describe, expect, it } from "vitest";

import {
  List,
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
import { renderElement } from "@sytui/jsx";
import { childAt, dispatchPair, nodeForRole, projectUi, requireRender } from "./helpers.ts";

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function isContentNode(node: {
  readonly semantics: { readonly role: string; readonly name?: string } | null;
}): boolean {
  return node.semantics?.role === "region" && node.semantics.name === "application content";
}

function isDrawerNavigation(node: {
  readonly semantics: { readonly role: string; readonly name?: string } | null;
}): boolean {
  return node.semantics?.role === "list" && node.semantics.name === "sidebar";
}

describe("@sytui/ui responsive shell", () => {
  it("keeps auto width bounded until the renderer supplies its viewport", () => {
    expect(boundedColumns("auto")).toBe(80);
    expect(boundedColumns(undefined)).toBe(80);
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
