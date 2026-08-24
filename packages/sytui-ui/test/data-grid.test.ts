import { describe, expect, it } from "vitest";

import { DataGrid, type DataGridProps } from "../src/index.ts";
import { renderElement, type UIElement } from "@sytui/jsx";
import { requireRender } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;
const EXPECTED_LIVE_LAYOUT: Readonly<
  Record<
    (typeof VIEWPORTS)[number],
    {
      readonly header: string;
      readonly direction: "column" | "row";
      readonly sample: string;
    }
  >
> = {
  20: { header: "jobs records", direction: "column", sample: "name: build" },
  40: { header: "jobs columns", direction: "row", sample: "build" },
  80: { header: "jobs columns", direction: "row", sample: "build" },
  120: { header: "jobs columns", direction: "row", sample: "build" },
};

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
        relationships: [
          "jobs-grid:header",
          "jobs-grid:data-grid-row:key-build",
          "jobs-grid:data-grid-row:key-test",
        ],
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
    expect(header.children).toHaveLength(2);
    expect(header.children[0]?.props).toMatchObject({
      text: "name",
      semantics: { role: "columnheader", name: "name" },
    });
    expect(header.children[1]?.props).toMatchObject({
      text: "state",
      semantics: { role: "columnheader", name: "state" },
    });
    expect(header.props).toMatchObject({
      semantics: {
        role: "row",
        relationships: ["jobs-grid:header:cell-0", "jobs-grid:header:cell-1"],
      },
    });
    expect(firstRow.props).toMatchObject({
      style: { layout: { direction: "column", overflow: "clip" } },
    });
    expect(firstRow.children[0]?.props).toMatchObject({ text: "name: build" });
    expect(firstRow.children[1]?.props).toMatchObject({ text: "state: ready" });
    expect(firstRow.children[0]?.props).toMatchObject({
      semantics: { role: "cell", name: "name" },
    });
  });

  it.each(VIEWPORTS)(
    "uses the renderer viewport when the width is omitted at %i columns",
    (columns) => {
      const element = grid({ viewportColumns: undefined });
      const rendered = requireRender(
        renderElement(element, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      const expected = EXPECTED_LIVE_LAYOUT[columns];
      const header = rendered.scene.nodes.find((node) => node.semantics?.name === expected.header);
      const row = rendered.scene.nodes.find((node) => node.semantics?.name === "row build");

      expect(header?.style.layout.direction).toBe(expected.direction);
      expect(row?.style.layout.direction).toBe(expected.direction);
      expect(rendered.cellFrame.spans.map((span) => span.text).join("")).toContain(expected.sample);

      const explicit = requireRender(
        renderElement(grid({ viewportColumns: 80 }), {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      expect(
        explicit.scene.nodes.find((node) => node.semantics?.name === "jobs columns")?.style.layout
          .direction,
      ).toBe("row");
    },
  );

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
      "jobs-grid:data-grid-row:key-row-74",
      "jobs-grid:data-grid-row:key-row-75",
      "jobs-grid:data-grid-row:key-row-76",
    ]);
    expect(childAt(element, 2).props).toMatchObject({
      style: { interaction: { focusable: true } },
    });
  });

  it("stacks dense records before values become unreadable at a wide boundary", () => {
    const element = grid({
      viewportColumns: 40,
      columns: ["name", "state", "owner", "age", "action"].map((id) => ({
        id,
        label: id,
      })),
      rows: [
        {
          id: "release",
          cells: ["sytui", "ready", "platform", "2m", "promote"],
        },
      ],
    });
    const row = childAt(element, 1);

    expect(row.props).toMatchObject({
      style: { layout: { direction: "column", height: { kind: "cells", value: 5 } } },
    });
    expect(row.children.map((child) => child.props.text)).toEqual([
      "name: sytui",
      "state: ready",
      "owner: platform",
      "age: 2m",
      "action: promote",
    ]);
  });

  it("reveals an active record when the caller opts into a bounded window", () => {
    const rows = Array.from({ length: 3 }, (_, index) => ({
      id: `row-${String(index)}`,
      cells: [String(index), "ready"],
    }));
    const element = grid({
      viewportColumns: 20,
      columns: [
        { id: "value", label: "value" },
        { id: "state", label: "state" },
      ],
      rows,
      activeId: "row-2",
      maxVisibleItems: 8,
    });
    const rendered = requireRender(
      renderElement(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );

    expect(rendered.scene.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
      offsetRow: 6,
    });
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "row row-2")).toBe(true);
  });

  it("filters rows by a bounded query while retaining row selection semantics", () => {
    const element = grid({
      filterQuery: "\nRUN",
      filterColumnIds: ["state"],
      activeId: "test",
    });
    const row = childAt(element, 1);

    expect(element.props).toMatchObject({
      semantics: {
        role: "grid",
        value: "1 matching row for RUN",
        relationships: ["jobs-grid:header", "jobs-grid:data-grid-row:key-test"],
      },
    });
    expect(element.children).toHaveLength(2);
    expect(row.props).toMatchObject({
      id: "jobs-grid:data-grid-row:key-test",
      style: { interaction: { focusable: true, disabled: false } },
    });
    expect(row.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "data-grid.select",
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
  });

  it("keeps filter column selection deterministic and exposes a useful empty result", () => {
    const empty = grid({ filterQuery: "ready", filterColumnIds: ["name"] });
    const match = grid({ filterQuery: "ready", filterColumnIds: ["state"] });

    expect(empty.props).toMatchObject({
      semantics: { value: "0 matching rows for ready", relationships: ["jobs-grid:header"] },
    });
    expect(empty.children).toHaveLength(2);
    expect(childAt(empty, 1).props).toMatchObject({ text: "no rows" });
    expect(match.props).toMatchObject({
      semantics: {
        value: "1 matching row for ready",
        relationships: ["jobs-grid:header", "jobs-grid:data-grid-row:key-build"],
      },
    });
    expect(childAt(match, 1).props).toMatchObject({ id: "jobs-grid:data-grid-row:key-build" });
  });

  it("sorts controlled rows stably with numeric values and keeps empty cells last", () => {
    const element = grid({
      columns: [
        { id: "name", label: "name" },
        { id: "score", label: "score" },
      ],
      rows: [
        { id: "ten", cells: ["ten", "10"] },
        { id: "two", cells: ["two", "2"] },
        { id: "same", cells: ["same", "2"] },
        { id: "empty", cells: ["empty", undefined] },
      ],
      activeId: "same",
      sortColumnId: "score",
      sortDirection: "asc",
    });

    expect(element.children.slice(1).map((row) => row.props.id)).toEqual([
      "jobs-grid:data-grid-row:key-two",
      "jobs-grid:data-grid-row:key-same",
      "jobs-grid:data-grid-row:key-ten",
      "jobs-grid:data-grid-row:key-empty",
    ]);
    expect(childAt(element, 0).children[1]?.props).toMatchObject({
      text: "score [ascending]",
      semantics: { value: "sorted ascending" },
      style: { interaction: { focusable: true, disabled: false } },
    });
    expect(childAt(element, 0).children[1]?.props.bindings).toContainEqual(
      expect.objectContaining({
        commandId: "data-grid.sort",
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      }),
    );
    expect(childAt(element, 2).props).toMatchObject({
      style: { interaction: { focusable: true } },
      semantics: { state: { selected: false } },
    });
  });

  it("keeps descending sort deterministic and does not reorder equal values", () => {
    const element = grid({
      columns: [{ id: "score", label: "score" }],
      rows: [
        { id: "first", cells: [2] },
        { id: "second", cells: [2] },
        { id: "largest", cells: [10] },
        { id: "blank", cells: [""] },
      ],
      sortColumnId: "score",
      sortDirection: "descending",
    });

    expect(element.children.slice(1).map((row) => row.props.id)).toEqual([
      "jobs-grid:data-grid-row:key-largest",
      "jobs-grid:data-grid-row:key-first",
      "jobs-grid:data-grid-row:key-second",
      "jobs-grid:data-grid-row:key-blank",
    ]);
    expect(childAt(element, 0).children[0]?.props).toMatchObject({
      text: "score [descending]",
    });
  });

  it("uses bounded fixed widths in wide mode and preserves a horizontal scroll offset", () => {
    const element = grid({
      viewportColumns: 120,
      offsetColumn: 37,
      columns: [
        { id: "id", label: "id", width: 12 },
        { id: "state", label: "state", width: 0 },
        { id: "owner", label: "owner", width: 10_000 },
      ],
      rows: [{ id: "job", cells: ["a", "ready", "platform"] }],
    });
    const header = childAt(element, 0);
    const row = childAt(element, 1);

    expect(element.props).toMatchObject({ offsetColumn: 37 });
    expect(header.children.map((cell) => cell.props.style)).toEqual([
      {
        layout: { width: { kind: "cells", value: 12 }, overflow: "clip" },
        interaction: { disabled: false, focusable: true },
      },
      {
        layout: { width: { kind: "cells", value: 1 }, overflow: "clip" },
        interaction: { disabled: false, focusable: true },
      },
      {
        layout: { width: { kind: "cells", value: 512 }, overflow: "clip" },
        interaction: { disabled: false, focusable: true },
      },
    ]);
    expect(row.children.map((cell) => cell.props.style)).toEqual([
      {
        layout: {
          width: { kind: "cells", value: 12 },
          overflow: "clip",
          height: { kind: "cells", value: 1 },
        },
      },
      {
        layout: {
          width: { kind: "cells", value: 1 },
          overflow: "clip",
          height: { kind: "cells", value: 1 },
        },
      },
      {
        layout: {
          width: { kind: "cells", value: 512 },
          overflow: "clip",
          height: { kind: "cells", value: 1 },
        },
      },
    ]);
  });

  it("keeps non-sortable headers out of the keyboard focus order", () => {
    const element = grid({
      columns: [
        { id: "name", label: "name", sortable: false },
        { id: "state", label: "state" },
      ],
    });
    const header = childAt(element, 0);

    expect(header.children[0]?.props).toMatchObject({
      style: { interaction: { disabled: false, focusable: false } },
    });
    expect(header.children[0]?.props.bindings).toBeUndefined();
    expect(header.children[1]?.props).toMatchObject({
      style: { interaction: { disabled: false, focusable: true } },
    });
    expect(header.children[1]?.props.bindings).toBeDefined();
  });

  it.each([20, 40, 80, 120])("keeps filtered records bounded at %i columns", (columns) => {
    const element = grid({ filterQuery: "running", viewportColumns: columns });
    const rendered = requireRender(
      renderElement(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 8 },
      }),
    );

    expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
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
    expect(childAt(element, 0).children[0]?.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      semantics: { state: { disabled: true } },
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
