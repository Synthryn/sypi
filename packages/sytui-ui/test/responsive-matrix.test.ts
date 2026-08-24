import { describe, expect, it } from "vitest";

import { renderElement, type RenderedElement, type UIElement, type UIPropValue } from "@sytui/jsx";
import {
  AppShell,
  Button,
  ConfirmDialog,
  Dialog,
  Editor,
  Input,
  List,
  Navbar,
  Panel,
  ScrollArea,
  Stack,
  Table,
  Text,
} from "../src/index.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ROWS = 16;
const EXPECTED_NAVIGATION_LAYOUT = new Map([
  [20, { direction: "column", width: { kind: "percent", basisPoints: 10_000 } }],
  [40, { direction: "row", width: { kind: "auto" } }],
  [80, { direction: "row", width: { kind: "auto" } }],
  [120, { direction: "row", width: { kind: "auto" } }],
] as const);

function renderAt(element: UIElement, columns: number): RenderedElement {
  const rendered = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: ROWS },
  });
  if (!rendered.ok) throw new Error(rendered.error.code);
  return rendered.value;
}

function boundedSurface(rendered: RenderedElement, columns: number): void {
  expect(rendered.cellFrame.columns).toBe(columns);
  expect(rendered.cellFrame.rows).toBe(ROWS);
  expect(rendered.cellFrame.cells).toHaveLength(columns * ROWS);

  for (const placement of rendered.result.layout.placements) {
    const clippedRect = placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(placement.visible).toBe(placement.clippedRect !== null);
    expect(clippedRect.x).toBeGreaterThanOrEqual(0);
    expect(clippedRect.y).toBeGreaterThanOrEqual(0);
    expect(clippedRect.x + clippedRect.width).toBeLessThanOrEqual(columns);
    expect(clippedRect.y + clippedRect.height).toBeLessThanOrEqual(ROWS);
  }
}

describe("@sytui/ui responsive component matrix", () => {
  it.each(VIEWPORTS)(
    "passes the live shell width to nested responsive children at %i columns",
    (columns) => {
      const shell = AppShell({
        columns: "auto",
        rows: "auto",
        children: Stack({
          children: [
            Navbar({
              label: "nested navigation",
              children: Text({ text: "nested actions" }),
            }),
            Panel({
              label: "nested panel",
              children: Text({ text: "nested content" }),
            }),
          ],
        }),
      });

      const rendered = renderAt(shell, columns);
      boundedSurface(rendered, columns);
      const navigation = rendered.scene.nodes.find(
        (node) => node.semantics?.name === "nested navigation",
      );
      const expected = EXPECTED_NAVIGATION_LAYOUT.get(columns);
      expect(navigation).toBeDefined();
      expect(expected).toBeDefined();
      expect(navigation?.style.layout.direction).toBe(expected?.direction);
      expect(navigation?.style.layout.width).toEqual(expected?.width);
    },
  );

  it.each(VIEWPORTS)("keeps panel, table, list, and forms bounded at %i columns", (columns) => {
    const surface = Stack({
      children: [
        Panel({
          label: "summary",
          children: Text({ text: "a panel remains a bounded region" }),
        }),
        Table({
          label: "jobs",
          columns: [
            { id: "name", label: "name" },
            { id: "state", label: "state" },
          ],
          rows: [
            { id: "build", cells: ["long-build-name", "running"] },
            { id: "test", cells: ["test", "ready"] },
          ],
        }),
        List({
          label: "files",
          items: [
            { id: "readme", label: "README.md", description: "project documentation" },
            { id: "package", label: "package.json" },
          ],
        }),
        Input({ label: "filter", value: "a long filter value that must clip safely" }),
        Editor({ label: "notes", value: "draft text", height: 3 }),
      ],
    });

    const rendered = renderAt(surface, columns);
    expect(rendered.cellFrame.columns).toBe(columns);
    boundedSurface(rendered, columns);
  });

  it.each(VIEWPORTS)("keeps dialogs and scroll surfaces bounded at %i columns", (columns) => {
    const scrollContent = Stack({
      children: Array.from({ length: 24 }, (_, index) =>
        Text({ text: `line ${String(index + 1)}: scrollable content` }),
      ),
    });
    const surface = Stack({
      children: [
        Dialog({
          open: true,
          label: "confirm",
          description: "confirm this action",
          dismissible: true,
          children: Text({ text: "continue?" }),
        }),
        ScrollArea({
          label: "activity",
          offsetRow: 4,
          children: scrollContent,
          style: { layout: { height: { kind: "cells", value: 8 } } },
        }),
      ],
    });

    const rendered = renderAt(surface, columns);
    expect(rendered.cellFrame.columns).toBe(columns);
    boundedSurface(rendered, columns);
    expect(rendered.interaction.focusScopes.length).toBeGreaterThan(0);
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "confirm")).toBe(true);
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "activity")).toBe(true);
  });

  it("uses reachable narrow variants for command bars, editors, sheets, and confirmations", () => {
    const narrowNavbar = Navbar({
      columns: 20,
      children: [
        Button({ label: "files", commandId: "nav.files", children: Text({ text: "files" }) }),
        Button({ label: "quit", commandId: "nav.quit", children: Text({ text: "quit" }) }),
      ],
    });
    const wideNavbar = Navbar({
      columns: 40,
      children: [Button({ label: "files", children: Text({ text: "files" }) })],
    });
    expect(narrowNavbar.props).toMatchObject({
      style: {
        layout: {
          direction: "column",
          width: { kind: "percent", basisPoints: 10_000 },
        },
      },
    });
    expect(narrowNavbar.props.style).not.toHaveProperty("layout.height");
    expect(wideNavbar.props).toMatchObject({
      style: { layout: { direction: "row", height: { kind: "cells", value: 1 } } },
    });

    const editor = Editor({ columns: 20, label: "notes", value: "draft", height: 3 });
    expect(editor.props).toMatchObject({
      style: {
        layout: {
          width: { kind: "percent", basisPoints: 10_000 },
          height: { kind: "cells", value: 3 },
        },
      },
    });

    const dialog = Dialog({
      columns: 20,
      open: true,
      label: "delete file",
      children: Text({ text: "continue?" }),
    });
    expect(dialog.props).toMatchObject({
      style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
    });

    const confirmation = ConfirmDialog({
      columns: 20,
      open: true,
      label: "delete file",
      message: "remove the selected file?",
      confirmLabel: "delete",
      cancelLabel: "keep file",
    });
    const actionRow = descendant(confirmation, (candidate) =>
      candidate.children.some((child) => semanticName(child) === "delete"),
    );
    expect(actionRow?.props).toMatchObject({
      style: { layout: { direction: "column", width: { kind: "percent", basisPoints: 10_000 } } },
    });

    for (const [label, surface, expected] of [
      ["navbar", narrowNavbar, "files"],
      ["editor", editor, "draft"],
      ["dialog", dialog, "continue?"],
      ["confirmation", confirmation, "delete"],
    ] as const) {
      const rendered = renderAt(surface, 20);
      boundedSurface(rendered, 20);
      const text = rendered.cellFrame.spans.map((span) => span.text).join("");
      expect(text, label).toContain(expected);
    }

    const renderedNavbar = renderAt(narrowNavbar, 20);
    for (const action of ["files", "quit"]) expectVisibleAction(renderedNavbar, action);
    const renderedConfirmation = renderAt(confirmation, 20);
    for (const action of ["delete", "keep file"]) {
      expectVisibleAction(renderedConfirmation, action);
    }

    const shell = AppShell({
      columns: 20,
      navbar: [
        Button({ label: "files", commandId: "nav.files", children: Text({ text: "files" }) }),
        Button({ label: "quit", commandId: "nav.quit", children: Text({ text: "quit" }) }),
      ],
      sidebar: Text({ text: "sidebar" }),
      children: Text({ text: "content" }),
    });
    const renderedShell = renderAt(shell, 20);
    const navNode = renderedShell.scene.nodes.find((node) => node.semantics?.name === "navigation");
    expect(navNode).toBeDefined();
    expect(navNode?.style.layout).toMatchObject({
      direction: "column",
      width: { kind: "percent", basisPoints: 10_000 },
    });
    expect(
      renderedShell.result.layout.placements.find((placement) => placement.id === navNode?.id)
        ?.visible,
    ).toBe(true);
  });
});

function descendant(
  element: UIElement,
  predicate: (candidate: UIElement) => boolean,
): UIElement | undefined {
  if (predicate(element)) return element;
  for (const child of element.children) {
    const match = descendant(child, predicate);
    if (match !== undefined) return match;
  }
  return undefined;
}

function semanticName(element: UIElement): string | undefined {
  const semantics = element.props.semantics;
  if (semantics === undefined || !isPropRecord(semantics)) return undefined;
  const name = semantics.name;
  return typeof name === "string" ? name : undefined;
}

function isPropRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectVisibleAction(rendered: RenderedElement, name: string): void {
  const node = rendered.scene.nodes.find((candidate) => candidate.semantics?.name === name);
  expect(node, `missing action ${name}`).toBeDefined();
  if (node === undefined) return;
  expect(node.style.interaction.focusable, `action ${name} is not focusable`).toBe(true);
  const placement = rendered.result.layout.placements.find((candidate) => candidate.id === node.id);
  expect(placement, `missing action placement ${name}`).toBeDefined();
  expect(placement?.visible, `action ${name} is clipped`).toBe(true);
}
