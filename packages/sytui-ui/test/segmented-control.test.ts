import { describe, expect, it } from "vitest";

import { renderElement } from "@sytui/jsx";
import { SegmentedControl } from "../src/segmented-control.ts";
import { childAt, propArrayItem, requireRender } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

describe("@sytui/ui segmented control", () => {
  it("renders one selected tab and paired activation routes", () => {
    const control = SegmentedControl({
      label: "view",
      activeId: "logs",
      items: [
        { id: "summary", label: "Summary" },
        { id: "logs", label: "Logs", displayLabel: "Log" },
        { id: "disabled", label: "Disabled", disabled: true },
      ],
    });
    const selected = childAt(control, 1);
    const disabled = childAt(control, 2);

    expect(control.props).toMatchObject({
      semantics: { role: "tablist", name: "view", value: "Logs" },
      style: { layout: { direction: "row", overflow: "scroll" } },
    });
    expect(selected.props).toMatchObject({
      semantics: { role: "tab", name: "Logs", state: { selected: true, disabled: false } },
      style: { interaction: { focusable: true, disabled: false } },
    });
    expect(propArrayItem(selected, "bindings", 0)).toMatchObject({
      commandId: "segmented.select",
      actionId: "logs",
      keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    });
    expect(propArrayItem(selected, "bindings", 1)).toMatchObject({
      commandId: "selection.previous",
      keyboardRoutes: [{ keys: ["ArrowLeft"] }],
    });
    expect(propArrayItem(selected, "bindings", 2)).toMatchObject({
      commandId: "selection.next",
      keyboardRoutes: [{ keys: ["ArrowRight"] }],
    });
    expect(disabled.props).toMatchObject({
      semantics: { role: "tab", state: { selected: false, disabled: true } },
      style: { interaction: { focusable: false, disabled: true } },
    });
    expect(propArrayItem(disabled, "bindings", 0)).toMatchObject({
      commandId: "segmented.select",
      disabled: true,
    });
    expect(propArrayItem(disabled, "bindings", 1)).toMatchObject({
      commandId: "selection.previous",
      disabled: true,
    });
  });

  it("uses vertical roving keys and preserves accessible labels", () => {
    const control = SegmentedControl({
      label: "section",
      orientation: "vertical",
      items: [{ id: "one", label: "First section", displayLabel: "1st" }],
    });
    const item = childAt(control, 0);

    expect(item.props).toMatchObject({
      label: "First section",
      semantics: { role: "tab", name: "First section", state: { selected: true } },
    });
    expect(propArrayItem(item, "bindings", 1)).toMatchObject({
      commandId: "selection.previous",
      keyboardRoutes: [{ keys: ["ArrowUp"] }],
    });
    expect(propArrayItem(item, "bindings", 2)).toMatchObject({
      commandId: "selection.next",
      keyboardRoutes: [{ keys: ["ArrowDown"] }],
    });
    expect(item.children.at(-1)?.props).toMatchObject({ text: "1st" });
    expect(control.props).toMatchObject({ style: { layout: { direction: "column" } } });
  });

  it.each(VIEWPORTS)("stays bounded at %i columns", (columns) => {
    const rendered = requireRender(
      renderElement(
        SegmentedControl({
          label: "views",
          items: [
            { id: "one", label: "a very long first view" },
            { id: "two", label: "a very long second view" },
            { id: "three", label: "a very long third view" },
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 4 },
        },
      ),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 4);
  });
});
