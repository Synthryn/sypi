import { describe, expect, it } from "vitest";

import {
  Box,
  Button,
  Column,
  Dialog,
  Editor,
  Input,
  List,
  Navbar,
  Panel,
  Popover,
  Row,
  Sidebar,
  Stack,
  Text,
  Table,
  Tabs,
  type UIElement,
} from "../src/index.ts";

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${index}`);
  return child;
}

describe("@sytui/ui browser-familiar primitives", () => {
  it("exports composable shell primitives with semantic roles", () => {
    const shell = Stack({
      children: [
        Navbar({ children: Text({ text: "SyTUI" }) }),
        Sidebar({ children: Text({ text: "Files" }) }),
        Panel({ label: "content", children: Text({ text: "Ready" }) }),
      ],
    });

    expect(shell.kind).toBe("view");
    expect(shell.children).toHaveLength(3);
    expect(shell.children[0]?.props).toMatchObject({ semantics: { role: "application" } });
    expect(shell.children[1]?.props).toMatchObject({ semantics: { role: "list" } });
    expect(shell.children[2]?.props).toMatchObject({ semantics: { role: "region" } });
  });

  it("gives keyboard and pointer routes equal first-class status", () => {
    const button = Button({ label: "Save", commandId: "document.save" });
    const input = Input({ label: "Name", placeholder: "type a name" });

    expect(button).toMatchObject({
      props: {
        semantics: { role: "button", name: "Save", state: { disabled: false } },
        style: { interaction: { focusable: true, disabled: false } },
        bindings: [
          {
            commandId: "document.save",
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      },
    });
    expect(input).toMatchObject({
      props: {
        semantics: { role: "textbox", name: "Name" },
        style: { interaction: { focusable: true } },
        bindings: [
          {
            commandId: "input.focus",
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      },
    });
  });

  it("allows application bindings and styles to replace defaults", () => {
    const button = Button({
      label: "Open",
      style: { paint: { foreground: "yellow" } },
      bindings: [
        {
          commandId: "file.open",
          keyboardRoutes: [{ keys: ["o"] }],
          pointerRoutes: [{ gesture: "context", button: "secondary" }],
        },
      ],
    });

    expect(button).toMatchObject({
      props: {
        style: { paint: { foreground: "yellow" }, interaction: { focusable: true } },
        bindings: [
          {
            commandId: "file.open",
            keyboardRoutes: [{ keys: ["o"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
  });

  it("provides neutral box and fixed-direction composition helpers", () => {
    const child = Text({ text: "content" });
    const box = Box({
      label: "content surface",
      children: child,
      style: { layout: { padding: 2 }, paint: { background: "blue" } },
    });
    const column = Column({ children: box, gap: 1 });
    const row = Row({ children: [Text({ text: "left" }), Text({ text: "right" })] });

    expect(box).toMatchObject({
      kind: "view",
      props: {
        label: "content surface",
        style: { layout: { padding: 2 }, paint: { background: "blue" } },
      },
      children: [child],
    });
    expect(column.props).toMatchObject({ style: { layout: { direction: "column", gap: 1 } } });
    expect(row.props).toMatchObject({ style: { layout: { direction: "row" } } });
  });

  it("creates a modal dialog with opt-in dismissal and preserved semantics", () => {
    const dialog = Dialog({
      label: "Confirm delete",
      description: "Confirm the destructive operation",
      dismissible: true,
      children: Text({ text: "Delete this file?" }),
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        semantics: {
          role: "dialog",
          name: "Confirm delete",
          description: "Confirm the destructive operation",
        },
        style: { layout: { direction: "column" }, interaction: { focusable: true } },
        bindings: [
          {
            commandId: "dialog.close",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
  });

  it("lets an application own dialog bindings and layer", () => {
    const dialog = Dialog({
      layer: "popover",
      bindings: [],
      children: Text({ text: "Popover content" }),
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: { layer: "popover", bindings: [], semantics: { role: "dialog" } },
    });
  });

  it("keeps style gap overrides and uses portable muted emphasis", () => {
    const stack = Stack({ style: { layout: { gap: 3 } }, children: Text({ text: "content" }) });
    const muted = Text({ text: "secondary", tone: "muted" });

    expect(stack.props).toMatchObject({ style: { layout: { direction: "column", gap: 3 } } });
    expect(muted.props).toMatchObject({ style: { paint: { emphasis: ["dim"] } } });
    expect(JSON.stringify(muted.props)).not.toContain("bright-black");
  });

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

  it("gives popovers and editors explicit lifecycle and editing routes", () => {
    const popover = Popover({
      open: true,
      label: "commands",
      description: "available commands",
      anchorId: "command-button",
      dismissible: true,
      children: Text({ text: "Run" }),
    });
    const closed = Popover({ open: false, children: Text({ text: "hidden" }) });
    const editor = Editor({ label: "message", value: "draft", height: 4 });

    expect(popover).toMatchObject({
      kind: "overlay",
      props: {
        layer: "popover",
        semantics: {
          role: "dialog",
          description: "available commands",
          relationships: ["command-button"],
        },
        style: {
          layout: { direction: "column", overflow: "clip" },
          interaction: { focusable: true },
        },
        bindings: [{ commandId: "popover.close", keyboardRoutes: [{ keys: ["Escape"] }] }],
      },
    });
    expect(closed).toMatchObject({ kind: "view", children: [], props: {} });
    expect(editor).toMatchObject({
      kind: "input",
      props: {
        multiline: true,
        semantics: { role: "textbox", name: "message", value: "draft" },
        style: {
          layout: { direction: "column", height: { kind: "cells", value: 4 } },
          interaction: { focusable: true, disabled: false },
        },
        bindings: [
          { commandId: "editor.focus" },
          { commandId: "editor.save", keyboardRoutes: [{ keys: ["Control+S"] }] },
          { commandId: "editor.cancel", keyboardRoutes: [{ keys: ["Escape"] }] },
        ],
      },
    });
  });
});
