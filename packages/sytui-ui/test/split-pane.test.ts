import { renderElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { Button, Panel } from "../src/index.ts";
import { SplitPane } from "../src/split-pane.ts";
import { childAt, propArrayItem, requireRender } from "./helpers.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

function paneChildren() {
  return [
    Panel({ label: "left", children: Button({ label: "left action" }) }),
    Panel({ label: "right" }),
  ] as const;
}

describe("@sytui/ui split pane", () => {
  it("renders bounded panes with a semantic, keyboard and pointer divider", () => {
    const split = SplitPane({
      id: "workspace",
      label: "workspace panes",
      panes: paneChildren(),
      columns: 80,
      split: 60,
      minPaneSize: 8,
      gap: 1,
    });
    const primary = childAt(split, 0);
    const divider = childAt(split, 1);
    const secondary = childAt(split, 2);

    expect(split.props).toMatchObject({
      label: "workspace panes",
      semantics: {
        role: "region",
        name: "workspace panes",
        value: "46:31",
        relationships: ["workspace:primary", "workspace:secondary"],
      },
      style: { layout: { direction: "row", gap: 1 } },
    });
    expect(primary.props).toMatchObject({
      id: "workspace:primary",
      semantics: { role: "region", name: "primary pane" },
      style: { layout: { width: { kind: "cells", value: 46 } } },
    });
    expect(secondary.props).toMatchObject({
      id: "workspace:secondary",
      semantics: { role: "region", name: "secondary pane" },
      style: { layout: { width: { kind: "cells", value: 31 } } },
    });
    expect(divider.props).toMatchObject({
      id: "workspace:divider",
      semantics: {
        role: "separator",
        name: "resize divider",
        value: "resizable",
        state: { disabled: false },
      },
      style: { layout: { width: { kind: "cells", value: 1 } } },
      bindings: [
        { commandId: "split-pane.resize-decrease", keyboardRoutes: [{ keys: ["ArrowLeft"] }] },
        { commandId: "split-pane.resize-increase", keyboardRoutes: [{ keys: ["ArrowRight"] }] },
        { commandId: "split-pane.resize-reset", keyboardRoutes: [{ keys: ["Home"] }] },
        {
          commandId: "split-pane.resize",
          pointerRoutes: [{ gesture: "drag", button: "primary" }],
        },
        { commandId: "split-pane.focus-previous" },
        { commandId: "split-pane.focus-next" },
      ],
    });
    expect(propArrayItem(divider, "bindings", 0)).toMatchObject({
      title: "decrease resize divider by 1",
    });
  });

  it("accepts JSX children and stacks safely in compact mode", () => {
    const split = SplitPane({
      label: "details",
      children: paneChildren(),
      columns: 20,
      compactBreakpoint: 40,
    });
    const divider = childAt(split, 1);

    expect(split.props).toMatchObject({
      semantics: {
        value: "stacked",
        description: "panes stacked for compact terminal width",
      },
      style: { layout: { direction: "column" } },
    });
    expect(childAt(split, 0).props).toMatchObject({
      style: { layout: { width: { kind: "fraction", weight: 1 } } },
    });
    expect(divider.props).toMatchObject({
      semantics: { value: "stacked", state: { disabled: true } },
      style: { interaction: { focusable: false, disabled: true } },
    });
    expect(propArrayItem(divider, "bindings", 0)).toMatchObject({
      commandId: "split-pane.resize-decrease",
      disabled: true,
    });
    expect(propArrayItem(divider, "bindings", 3)).toMatchObject({
      commandId: "split-pane.resize",
      disabled: true,
    });
  });

  it("disables every divider route without removing caller-provided bindings", () => {
    const split = SplitPane({
      panes: paneChildren(),
      disabled: true,
      bindings: [{ commandId: "workspace.refresh" }],
      dividerBindings: [{ commandId: "workspace.resize" }],
    });
    const divider = childAt(split, 1);

    expect(split.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [{ commandId: "workspace.refresh", disabled: true }],
    });
    expect(divider.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [{ commandId: "workspace.resize", disabled: true }],
    });
  });

  it("uses vertical arrow routes and clamps unsafe cell dimensions", () => {
    const split = SplitPane({
      panes: paneChildren(),
      orientation: "vertical",
      rows: Number.MAX_SAFE_INTEGER,
      splitRatio: 0.25,
      minPaneSize: -10,
      gap: Number.MAX_SAFE_INTEGER,
    });
    const divider = childAt(split, 1);
    const primary = childAt(split, 0);

    expect(primary.props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 1 } } },
    });
    expect(divider.props).toMatchObject({
      style: { layout: { height: { kind: "cells", value: 1 } } },
    });
    expect(propArrayItem(divider, "bindings", 0)).toMatchObject({
      commandId: "split-pane.resize-decrease",
      keyboardRoutes: [{ keys: ["ArrowUp"] }],
    });
    expect(propArrayItem(divider, "bindings", 1)).toMatchObject({
      commandId: "split-pane.resize-increase",
      keyboardRoutes: [{ keys: ["ArrowDown"] }],
    });
  });

  it.each(VIEWPORTS)("renders a bounded frame at %i columns", (columns) => {
    const rendered = requireRender(
      renderElement(SplitPane({ panes: paneChildren(), columns }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 12 },
      }),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 12);
  });
});
