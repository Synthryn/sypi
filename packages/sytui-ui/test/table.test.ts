import { describe, expect, it } from "vitest";

import { renderElement, type UIElement } from "@sytui/jsx";
import { Table } from "../src/index.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

function tableAt(columns: number): UIElement {
  return Table({
    label: "jobs",
    viewportColumns: columns,
    columns: [
      { id: "name", label: "name" },
      { id: "state", label: "state" },
    ],
    rows: [
      { id: "build", cells: ["build", "ready"] },
      { id: "test", cells: ["tests", "running"], selected: true },
    ],
  });
}

function renderAt(element: UIElement, columns: number) {
  const rendered = renderElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows: 12 },
  });
  if (!rendered.ok) throw new Error(rendered.error.code);
  return rendered.value;
}

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing table child ${index}`);
  return child;
}

function assertBounded(rendered: ReturnType<typeof renderAt>, columns: number): void {
  for (const placement of rendered.result.layout.placements) {
    const clipped = placement.clippedRect;
    expect(placement.visible).toBe(clipped !== null);
    if (clipped === null) continue;
    expect(clipped.x).toBeGreaterThanOrEqual(0);
    expect(clipped.y).toBeGreaterThanOrEqual(0);
    expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
    expect(clipped.y + clipped.height).toBeLessThanOrEqual(12);
  }
}

describe("@sytui/ui responsive table", () => {
  it("projects grid rows, cells, and column headers with accurate roles", () => {
    const table = tableAt(80);
    const header = childAt(table, 0);
    const row = childAt(table, 1);

    expect(table.props).toMatchObject({ semantics: { role: "grid", name: "jobs" } });
    expect(header.props).toMatchObject({ semantics: { role: "row" } });
    expect(header.children[0]?.props).toMatchObject({
      semantics: { role: "columnheader", name: "name" },
    });
    expect(row.props).toMatchObject({ semantics: { role: "row", name: "row build" } });
    expect(row.children[0]?.props).toMatchObject({ semantics: { role: "cell", name: "name" } });
  });

  it.each(VIEWPORTS)("keeps every table surface bounded at %i columns", (columns) => {
    const element = tableAt(columns);
    const rendered = renderAt(element, columns);

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.rows).toBe(12);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 12);
    assertBounded(rendered, columns);
  });

  it("uses labeled records at narrow widths without dropping fields", () => {
    const table = tableAt(20);
    const header = childAt(table, 0);
    const firstRow = childAt(table, 1);

    expect(header.props).toMatchObject({
      label: "jobs records",
      style: { layout: { direction: "column" } },
    });
    expect(header.children[1]?.props).toMatchObject({ text: "name, state" });
    expect(firstRow.props).toMatchObject({
      style: { layout: { direction: "column", overflow: "clip" } },
    });
    expect(firstRow.children[0]?.props).toMatchObject({ text: "name: build" });
    expect(firstRow.children[1]?.props).toMatchObject({ text: "state: ready" });

    const rendered = renderAt(table, 20);
    const frameText = rendered.cellFrame.spans.map((span) => span.text).join("");
    expect(frameText).toContain("name: build");
    expect(frameText).toContain("state: ready");
    expect(frameText).toContain("name: tests");
    expect(frameText).toContain("state: running");
  });

  it("keeps the equal-track table at the wide boundary and above", () => {
    const table = tableAt(40);
    const header = childAt(table, 0);
    const firstRow = childAt(table, 1);

    expect(header.props).toMatchObject({
      label: "jobs columns",
      style: { layout: { direction: "row" } },
    });
    expect(firstRow.props).toMatchObject({
      style: { layout: { direction: "row", overflow: "clip" } },
    });
    expect(firstRow.children[0]?.props).toMatchObject({ text: "build" });
    expect(firstRow.children[1]?.props).toMatchObject({ text: "ready" });
  });
});
