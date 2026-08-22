import { describe, expect, it } from "vitest";

import {
  Editor,
  List,
  Navbar,
  Panel,
  ScrollArea,
  Sidebar,
  Table,
  Tabs,
  TabsController,
  Stack,
  Text,
  UI_THEME_GLYPHS,
} from "../src/index.ts";
import { DEFAULT_THEME, renderScene, type StyleTheme } from "@sytui/core";
import { renderElement } from "@sytui/jsx";
import { childAt, projectUi, requireRender } from "./helpers.ts";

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
        layout: {
          direction: "row",
          width: { kind: "fraction", weight: 1 },
          overflow: "clip",
        },
        interaction: { focusable: true, disabled: false },
      },
      bindings: [
        {
          commandId: "tabs.select",
          keyboardRoutes: [
            { keys: ["Enter"] },
            { keys: [" "] },
            { keys: ["ArrowLeft"] },
            { keys: ["ArrowRight"] },
          ],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });
    expect(panel.props).toMatchObject({ semantics: { role: "tabpanel", name: "Logs" } });
  });

  it("uses compact tab text without changing semantic labels", () => {
    const tabs = Tabs({
      activeId: "overview",
      items: [
        {
          id: "overview",
          label: "Overview",
          displayLabel: "Ovw",
          panel: Text({ text: "Summary" }),
        },
      ],
    });
    const tab = childAt(childAt(tabs, 0), 0);
    const tabText = childAt(tab, 1);

    expect(tab.props).toMatchObject({
      label: "Overview",
      semantics: { role: "tab", name: "Overview" },
    });
    expect(tabText.props).toMatchObject({
      text: "Ovw",
    });

    const renderAt = (columns: number): string => {
      const rendered = requireRender(
        renderElement(tabs, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      return rendered.cellFrame.spans.map((span) => span.text).join("");
    };
    expect(renderAt(80)).toContain("Ovw");
    expect(renderAt(20)).toContain("Ovw");
    const narrow = requireRender(
      renderElement(tabs, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    expect(narrow.cellFrame.columns).toBe(20);
    expect(narrow.scene.nodes.some((node) => node.semantics?.role === "tablist")).toBe(true);
  });

  it("reconciles an invalid or disabled active tab to the first enabled tab", () => {
    const controller = new TabsController({
      items: [
        { id: "disabled", label: "Disabled" },
        { id: "enabled", label: "Enabled" },
      ],
    });
    const controllerTabs = Tabs({
      controller,
      activeId: "missing",
      items: [
        { id: "disabled", label: "Disabled", disabled: true, panel: Text({ text: "bad" }) },
        { id: "enabled", label: "Enabled", panel: Text({ text: "good" }) },
      ],
    });
    const tabList = childAt(controllerTabs, 0);
    const enabledTab = childAt(tabList, 1);

    expect(childAt(tabList, 0).props).toMatchObject({
      semantics: { state: { selected: false, disabled: true } },
    });
    expect(enabledTab.props).toMatchObject({
      semantics: { state: { selected: true, disabled: false } },
    });
    expect(childAt(controllerTabs, 1).props).toMatchObject({
      semantics: { role: "tabpanel", name: "Enabled", value: "Enabled" },
    });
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
      style: {
        layout: { direction: "column", overflow: "clip" },
        interaction: { focusable: true },
      },
    });
    expect(selectedItem.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "list.select",
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
    expect(table.props).toMatchObject({ semantics: { role: "grid" } });
    expect(header.children[0]?.props).toMatchObject({
      style: { layout: { width: { kind: "fraction", weight: 1 }, overflow: "clip" } },
    });
    expect(selectedRow.props).toMatchObject({
      semantics: { role: "listitem", state: { selected: true } },
      style: { layout: { direction: "row", overflow: "clip" }, interaction: { focusable: true } },
    });
    expect(selectedRow.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "table.select" })]),
    );
  });

  it("carries semantic glyph names instead of terminal characters", () => {
    const tabs = Tabs({
      activeId: "active",
      items: [
        { id: "inactive", label: "Inactive" },
        { id: "active", label: "Active" },
      ],
    });
    const list = List({
      selectedId: "selected",
      items: [
        { id: "unselected", label: "Unselected" },
        { id: "selected", label: "Selected" },
      ],
    });
    const table = Table({
      selectedId: "selected-row",
      columns: [{ id: "name", label: "Name" }],
      rows: [
        { id: "unselected-row", cells: ["first"] },
        { id: "selected-row", cells: ["second"] },
      ],
    });
    const surfaces = [
      Navbar({ children: Text({ text: "navigation" }) }),
      Sidebar({ children: Text({ text: "sidebar" }) }),
      Panel({ children: Text({ text: "panel" }) }),
      ScrollArea({ children: Text({ text: "content" }) }),
      tabs,
      list,
      table,
    ];
    const borderRun = Text({ text: UI_THEME_GLYPHS.border.unicode, glyph: "border" });

    expect(borderRun.props).toMatchObject({
      text: UI_THEME_GLYPHS.border.unicode,
      glyph: "border",
    });
    expect(childAt(childAt(tabs, 0), 1).children[0]?.props.glyph).toBe("selection");
    expect(childAt(list, 1).children[0]?.children[0]?.props.glyph).toBe("selection");
    expect(childAt(table, 2).children[0]?.children[0]?.props.glyph).toBe("selection");
    expect(childAt(childAt(tabs, 0), 0).children[0]?.props).not.toHaveProperty("glyph");
    expect(childAt(list, 0).children[0]?.props).not.toHaveProperty("glyph");
    expect(childAt(table, 1).children[0]?.props).not.toHaveProperty("glyph");

    const serialized = JSON.stringify([...surfaces, borderRun]);
    expect(serialized).toContain('"glyph":"border"');
    expect(serialized).toContain('"glyph":"selection"');
  });

  it("renders selected markers while preserving labels in both terminal profiles", () => {
    const list = List({
      selectedId: "selected",
      items: [
        { id: "unselected", label: "Unselected" },
        { id: "selected", label: "Selected" },
      ],
    });
    const table = Table({
      selectedId: "selected-row",
      columns: [{ id: "name", label: "Name" }],
      rows: [
        { id: "unselected-row", cells: ["first"] },
        { id: "selected-row", cells: ["second"] },
      ],
    });
    const tabs = Tabs({
      activeId: "selected-tab",
      items: [
        { id: "unselected-tab", label: "Unselected" },
        { id: "selected-tab", label: "Selected" },
      ],
    });

    const unicode = renderWidgets([tabs, list, table], false);
    const ascii = renderWidgets([tabs, list, table], true);

    expect(unicode).toContain("▸");
    expect(ascii).toContain(">");
    expect(ascii).not.toContain("▸");
    expect(unicode).toContain("Unselected");
    expect(ascii).toContain("Unselected");
    expect(unicode).toContain("second");
    expect(ascii).toContain("second");
  });

  it("resolves selected markers from a custom theme in both terminal profiles", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        selection: { ascii: "=", unicode: "◆" },
      },
      id: "custom-ui-selection-theme",
    };
    const list = List({
      selectedId: "selected",
      items: [
        { id: "unselected", label: "Unselected" },
        { id: "selected", label: "Selected" },
      ],
    });
    const table = Table({
      selectedId: "selected-row",
      columns: [{ id: "name", label: "Name" }],
      rows: [
        { id: "unselected-row", cells: ["first"] },
        { id: "selected-row", cells: ["second"] },
      ],
    });
    const tabs = Tabs({
      activeId: "selected-tab",
      items: [
        { id: "unselected-tab", label: "Unselected" },
        { id: "selected-tab", label: "Selected" },
      ],
    });

    const widgets = [tabs, list, table];
    const unicode = renderWidgets(widgets, false, theme);
    const ascii = renderWidgets(widgets, true, theme);

    expect(unicode).toContain("◆");
    expect(unicode).not.toContain("▸");
    expect(ascii).toContain("=");
    expect(ascii).not.toContain("▸");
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

function renderWidgets(
  widgets: readonly ReturnType<typeof List>[],
  ascii: boolean,
  theme?: StyleTheme,
): string {
  const scene = projectUi(Stack({ children: widgets }));
  const rendered = renderScene(scene, {
    styleEnvironment: { ascii, noColor: true },
    ...(theme === undefined ? {} : { theme }),
    viewport: { columns: 80, rows: 24 },
  });
  if (!rendered.ok) throw new Error(rendered.error.code);
  return rendered.value.frame.spans.map((span) => span.text).join("");
}
