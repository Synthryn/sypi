import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { Alert, ConfirmDialog, Progress, SplitPane, Text, Toast } from "../src/index.ts";
import { childAt, propArrayItem, requireRender } from "./helpers.ts";

const ROWS = 16;

function renderAt(element: UIElement, columns: number): RenderedElement {
  return requireRender(
    renderElement(element, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows: ROWS },
    }),
  );
}

function expectBounded(rendered: RenderedElement, columns: number): void {
  expect(rendered.cellFrame).toMatchObject({ columns, rows: ROWS });
  expect(rendered.cellFrame.cells).toHaveLength(columns * ROWS);
  for (const placement of rendered.result.layout.placements) {
    const rect = placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(columns);
    expect(rect.y + rect.height).toBeLessThanOrEqual(ROWS);
  }
}

describe("@sytui/ui feedback and layout contracts", () => {
  it("uses theme defaults while preserving caller classes", () => {
    expect(
      Alert({ tone: "danger", className: "underline", message: "failed" }).props.className,
    ).toBe("col gap-1 p-1 bg-surface fg-danger border-danger bold underline");
    expect(
      Toast({ loading: true, className: "underline", message: "working" }).props,
    ).toMatchObject({
      className: "col gap-1 p-1 bg-surface fg-accent border-accent dim underline",
    });
    expect(ConfirmDialog({ open: true, className: "p-2" }).props.className).toContain(
      "border-accent",
    );
    expect(ConfirmDialog({ open: true, className: "p-2" }).props.className).toContain("p-2");
    expect(Progress({ value: 25, className: "bold" }).props.className).toContain("bg-surface");
    expect(
      SplitPane({ panes: [Text({ text: "a" }), Text({ text: "b" })] }).props.className,
    ).toContain("bg-surface");
  });

  it("keeps feedback and progress usable at the 20-column boundary", () => {
    const surfaces = [
      Alert({ tone: "danger", title: "failure", message: "retry", dismissible: true }),
      Toast({ open: true, loading: true, message: "uploading" }),
      ConfirmDialog({ open: true, columns: 20, message: "continue?" }),
      Progress({ value: 42, columns: 20, label: "upload" }),
    ];
    expect(surfaces).toHaveLength(4);
    for (const surface of surfaces) expectBounded(renderAt(surface, 20), 20);
  });

  it("keeps the compact split pane inert and pairs divider keyboard and pointer routes", () => {
    const split = SplitPane({
      columns: 20,
      panes: [Text({ text: "left" }), Text({ text: "right" })],
    });
    const divider = childAt(split, 1);
    expect(divider.props).toMatchObject({
      semantics: { role: "separator", value: "stacked", state: { disabled: true } },
      style: { interaction: { disabled: true, focusable: false } },
    });
    expect(propArrayItem(divider, "bindings", 3)).toMatchObject({
      commandId: "split-pane.resize",
      disabled: true,
      keyboardRoutes: [{ keys: ["Enter"] }],
      pointerRoutes: [{ gesture: "drag", button: "primary" }],
    });
    expectBounded(renderAt(split, 20), 20);
  });
});
