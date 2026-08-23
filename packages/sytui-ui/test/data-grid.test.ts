import { describe, expect, it } from "vitest";

import { DataGrid, type DataGridProps } from "../src/index.ts";
import type { UIElement } from "@sytui/jsx";

function grid(overrides: Partial<DataGridProps> = {}): UIElement {
  return DataGrid({
    id: "jobs-grid",
    label: "jobs",
    viewportColumns: 80,
    columns: [
      { id: "name", label: "name" },
      { id: "state", label: "state" },
    ],
    rows: [
      { id: "build", cells: ["build", "ready"] },
      { id: "test", cells: ["tests", "running"], selected: true },
    ],
    ...overrides,
  });
}

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing grid child ${index}`);
  return child;
}

describe("@sytui/ui DataGrid", () => {
  it("exposes grid relationships and keeps active and selected rows distinct", () => {
    const element = grid({ activeId: "build" });
    const header = childAt(element, 0);
    const active = childAt(element, 1);
    const selected = childAt(element, 2);

    expect(element.props).toMatchObject({
      semantics: {
        role: "grid",
        name: "jobs",
        relationships: ["jobs-grid:header", "build", "test"],
      },
    });
    expect(header.props).toMatchObject({
      semantics: { role: "row", name: "jobs columns" },
    });
    expect(header.children[0]?.props).toMatchObject({
      semantics: { role: "columnheader", name: "name" },
    });
    expect(active.props).toMatchObject({
      style: { interaction: { focusable: true, disabled: false } },
      semantics: { role: "row", state: { selected: false } },
    });
    const activation = active.props.bindings;
    expect(activation).toBeDefined();
    expect(activation).toContainEqual(
      expect.objectContaining({
        commandId: "data-grid.select",
        actionId: "build",
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    );
    expect(active.children[0]?.props).toMatchObject({
      semantics: { role: "cell", name: "name" },
    });
    expect(selected.props).toMatchObject({
      style: { interaction: { focusable: false, disabled: false } },
      semantics: { role: "row", state: { selected: true } },
    });
  });

  it("uses labeled records at the 20-column boundary", () => {
    const element = grid({ viewportColumns: 20 });
    const header = childAt(element, 0);
    const firstRow = childAt(element, 1);

    expect(header.props).toMatchObject({
      label: "jobs records",
      style: { layout: { direction: "column", overflow: "clip" } },
    });
    expect(header.children[1]?.props).toMatchObject({ text: "name, state" });
    expect(firstRow.props).toMatchObject({
      style: { layout: { direction: "column", overflow: "clip" } },
    });
    expect(firstRow.children[0]?.props).toMatchObject({ text: "name: build" });
    expect(firstRow.children[1]?.props).toMatchObject({ text: "state: ready" });
    expect(firstRow.children[0]?.props).toMatchObject({
      semantics: { role: "cell", name: "name" },
    });
  });

  it("materializes only a bounded window while retaining the active row", () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({
      id: `row-${String(index)}`,
      cells: [String(index)],
    }));
    const element = grid({
      columns: [{ id: "value", label: "value" }],
      rows,
      activeId: "row-75",
      maxMaterializedRows: 3,
    });

    expect(element.children).toHaveLength(4);
    expect(element.children.slice(1).map((row) => row.props.id)).toEqual([
      "row-74",
      "row-75",
      "row-76",
    ]);
    expect(childAt(element, 2).props).toMatchObject({
      style: { interaction: { focusable: true } },
    });
  });

  it("renders an explicit empty state and disables caller bindings with no enabled rows", () => {
    const element = grid({
      rows: [{ id: "blocked", cells: ["blocked"], disabled: true }],
      bindings: [
        {
          commandId: "jobs.refresh",
          keyboardRoutes: [{ keys: ["r"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    expect(element.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
    });
    expect(childAt(element, 1).props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [expect.objectContaining({ commandId: "data-grid.select", disabled: true })],
    });

    const empty = grid({ rows: [] });
    expect(childAt(empty, 1).props).toMatchObject({
      text: "no rows",
      style: { paint: { foreground: "muted" } },
    });
  });
});
