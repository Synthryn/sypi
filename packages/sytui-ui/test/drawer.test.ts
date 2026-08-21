import { describe, expect, it } from "vitest";

import { Button, Drawer, List, ResponsiveShell, Text, type UIElement } from "../src/index.ts";
import { renderElement } from "@sytui/jsx";

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${index}`);
  return child;
}

function requireRender<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (!result.ok || result.value === undefined) throw new Error("render failed");
  return result.value;
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("expected a rendered node");
  return value;
}

describe("@sytui/ui drawer interaction", () => {
  it("renders a full-width modal with a non-focusable primary-click backdrop", () => {
    const drawer = Drawer({
      id: "drawer",
      open: true,
      label: "navigation",
      children: List({
        label: "navigation items",
        items: [{ id: "home", label: "home" }],
      }),
    });

    expect(drawer).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        style: {
          layout: {
            direction: "row",
            width: { kind: "percent", basisPoints: 10_000 },
            height: { kind: "percent", basisPoints: 10_000 },
          },
        },
      },
    });
    const panel = childAt(drawer, 0);
    const backdrop = childAt(drawer, 1);
    expect(panel.props).toMatchObject({ style: { layout: { direction: "column" } } });
    expect(backdrop).toMatchObject({
      kind: "view",
      props: {
        semantics: { role: "region", name: "close navigation" },
        style: {
          layout: {
            width: { kind: "fraction", weight: 1 },
            height: { kind: "percent", basisPoints: 10_000 },
          },
          interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
        },
        bindings: [
          {
            commandId: "popover.close",
            pointerRoutes: [
              { gesture: "activate", button: "primary" },
              { gesture: "context", button: "secondary" },
            ],
          },
        ],
      },
    });

    const rendered = requireRender(
      renderElement(
        ResponsiveShell({
          id: "shell",
          columns: 20,
          drawerOpen: true,
          sidebar: List({
            label: "navigation",
            items: [{ id: "home", label: "home" }],
          }),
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
    const modal = required(rendered.interaction.focusScopes.find((scope) => scope.modal === true));
    expect(modal.nodeIds.length).toBeGreaterThan(0);
    const backgroundButton = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "open sidebar"),
    );
    expect(modal.nodeIds).not.toContain(BigInt(backgroundButton.id));
    const backdropNode = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "close sidebar"),
    );
    expect(backdropNode?.style.interaction.focusable).toBe(false);
    expect(backdropNode?.bindings).toMatchObject([
      {
        commandId: "shell.drawer.close",
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "context", button: "secondary" },
        ],
      },
    ]);
    const backdropPlacement = required(
      rendered.result.layout.placements.find((placement) => placement.id === backdropNode.id),
    );
    expect(backdropPlacement.rect).toMatchObject({ x: 15, y: 0, width: 5, height: 8 });
  });

  it("keeps Escape and primary backdrop clicks on one close command", () => {
    const drawer = Drawer({
      open: true,
      label: "quick menu",
      closeCommandId: "drawer.dismiss",
      children: Text({ text: "menu" }),
    });
    const rootBindings = drawer.props.bindings;
    const backdropBindings = childAt(drawer, 1).props.bindings;
    expect(rootBindings).toMatchObject([
      {
        commandId: "drawer.dismiss",
        keyboardRoutes: [{ keys: ["Escape"] }],
      },
    ]);
    expect(backdropBindings).toMatchObject([
      {
        commandId: "drawer.dismiss",
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "context", button: "secondary" },
        ],
      },
    ]);
  });

  it("allows callers to replace the backdrop command without losing modal semantics", () => {
    const drawer = Drawer({
      open: true,
      label: "files",
      closeCommandId: "files.close",
      backdropCommandId: "files.backdrop",
      backdropLabel: "dismiss files",
      children: Button({ label: "Open file", commandId: "files.open" }),
    });

    expect(drawer.props).toMatchObject({ layer: "modal", semantics: { role: "menu" } });
    expect(childAt(drawer, 1).props).toMatchObject({
      label: "dismiss files",
      bindings: [
        {
          commandId: "files.backdrop",
          pointerRoutes: [
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ],
        },
      ],
    });
  });
});
