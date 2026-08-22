import { describe, expect, it } from "vitest";

import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import {
  Dialog,
  Editor,
  Input,
  List,
  Panel,
  ScrollArea,
  Stack,
  Table,
  Text,
} from "../src/index.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const ROWS = 16;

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
});
