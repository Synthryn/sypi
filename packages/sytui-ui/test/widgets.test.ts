import { describe, expect, it } from "vitest";

import { Editor, List, Table, Tabs, Stack, Text } from "../src/index.ts";
import { renderElement } from "@sytui/jsx";
import { childAt, requireRender } from "./helpers.ts";

describe("@sytui/ui data widgets", () => {
  it("composes typed tabs with focus, hit, and narrow-safe tracks", () => {
    const tabs = Tabs({
      id: "workspace-tabs",
      activeId: "logs",
      items: [
        { id: "overview", label: "Overview", panel: Text({ text: "Summary" }) },
        { id: "logs", label: "Logs", panel: Text({ text: "Recent output" }) },
        { id: "disabled", label: "Disabled", disabled: true },
      ],
    });
    const tabList = childAt(tabs, 0);
    const panel = childAt(tabs, 1);
    const activeTab = childAt(tabList, 1);

    expect(tabs.props).toMatchObject({ semantics: { role: "region" } });
    expect(tabList.props).toMatchObject({
      semantics: { role: "tablist", value: "Logs" },
      style: { layout: { direction: "row", overflow: "scroll" } },
    });
    expect(activeTab.props).toMatchObject({
      semantics: { role: "tab", state: { selected: true, disabled: false } },
      style: {
        layout: { width: { kind: "fraction", weight: 1 }, overflow: "clip" },
        interaction: { focusable: true, disabled: false },
      },
      bindings: [
        {
          commandId: "tabs.select",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });
    expect(panel.props).toMatchObject({ semantics: { role: "tabpanel", name: "Logs" } });
  });

  it("makes list items and table rows selectable action surfaces", () => {
    const list = List({
      label: "files",
      selectedId: "b",
      items: [
        { id: "a", label: "README", description: "project notes" },
        { id: "b", label: "PLAN", disabled: false },
      ],
    });
    const selectedItem = childAt(list, 1);

    const table = Table({
      label: "jobs",
      columns: [
        { id: "name", label: "Name" },
        { id: "state", label: "State" },
      ],
      selectedId: "job-2",
      rows: [
        { id: "job-1", cells: ["build", "queued"] },
        { id: "job-2", cells: ["test", "running"] },
      ],
    });
    const header = childAt(table, 0);
    const selectedRow = childAt(table, 2);

    expect(selectedItem.props).toMatchObject({
      semantics: { role: "listitem", state: { selected: true, disabled: false } },
      style: { layout: { overflow: "clip" }, interaction: { focusable: true } },
      bindings: [{ commandId: "list.select", pointerRoutes: [{ gesture: "activate" }] }],
    });
    expect(table.props).toMatchObject({ semantics: { role: "grid" } });
    expect(header.children[0]?.props).toMatchObject({
      style: { layout: { width: { kind: "fraction", weight: 1 }, overflow: "clip" } },
    });
    expect(selectedRow.props).toMatchObject({
      semantics: { role: "listitem", state: { selected: true } },
      style: { layout: { direction: "row", overflow: "clip" }, interaction: { focusable: true } },
      bindings: [{ commandId: "table.select" }],
    });
  });

  it("renders table and editor surfaces at a narrow viewport without overflow failure", () => {
    const rendered = requireRender(
      renderElement(
        Stack({
          children: [
            Table({
              columns: [
                { id: "name", label: "Name" },
                { id: "state", label: "State" },
              ],
              rows: [{ id: "job", cells: ["long-name", "running"] }],
            }),
            Editor({ value: "draft", height: 3 }),
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    expect(rendered.cellFrame).toMatchObject({ columns: 20, rows: 8 });
    expect(rendered.cellFrame.cells).toHaveLength(160);
  });
});
