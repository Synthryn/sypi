import { describe, expect, it } from "vitest";

import {
  Box,
  Button,
  Column,
  createActionBinding,
  createActionRegistry,
  dispatchControllerAction,
  Dialog,
  DialogController,
  Drawer,
  Editor,
  Input,
  List,
  ListController,
  Navbar,
  Panel,
  Popover,
  Row,
  ResponsiveShell,
  Sidebar,
  ScrollArea,
  Stack,
  Text,
  Table,
  Tabs,
  TabsController,
  TextInputController,
  VirtualizationController,
  selectionIndexForAction,
  responsiveMode,
  type UIElement,
} from "../src/index.ts";
import { projectElement, renderElement, type UIActionContext } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${index}`);
  return child;
}

function projectUi(element: UIElement): SceneSnapshot {
  const result = projectElement(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireRender<Value>(result: { readonly ok: boolean; readonly value?: Value }): Value {
  if (!result.ok || result.value === undefined) throw new Error("render failed");
  return result.value;
}

function nodeForCommand(scene: SceneSnapshot, commandId: string): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) =>
    candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing action node ${commandId}`);
  return node;
}

function nodeForRole(
  scene: SceneSnapshot,
  role: "button" | "menu",
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === role);
  if (node === undefined) throw new Error(`missing semantic node ${role}`);
  return node;
}

function scrollDelta(context: UIActionContext): number {
  if (context.inputRoute === "pointer") return 3;
  return context.key === "ArrowDown" ? 1 : -1;
}

async function dispatchPair(
  registry: ReturnType<typeof createActionRegistry>,
  scene: SceneSnapshot,
  commandId: string,
  key: string,
  gesture: "activate" | "context",
  button: "primary" | "secondary",
): Promise<void> {
  const node = nodeForCommand(scene, commandId);
  await expect(registry.dispatch(scene, node.id, { kind: "keyboard", key })).resolves.toMatchObject(
    {
      ok: true,
      value: { commandId, inputRoute: "keyboard" },
    },
  );
  await expect(
    registry.dispatch(scene, node.id, { kind: "pointer", gesture, button }),
  ).resolves.toMatchObject({
    ok: true,
    value: { commandId, inputRoute: "pointer" },
  });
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

  it("applies one narrow policy to stack and drawer shell layouts", async () => {
    expect(responsiveMode(20)).toBe("narrow");
    expect(responsiveMode(39)).toBe("narrow");
    expect(responsiveMode(40)).toBe("wide");
    expect(responsiveMode(80)).toBe("wide");
    expect(responsiveMode(Number.NaN)).toBe("narrow");

    const sidebar = List({
      id: "navigation-list",
      label: "navigation",
      items: [{ id: "home", label: "home", commandId: "navigation.home" }],
    });
    const stacked = ResponsiveShell({
      id: "stacked-shell",
      columns: 20,
      narrowMode: "stack",
      sidebar,
      children: Text({ text: "main content" }),
    });
    expect(stacked.props).toMatchObject({
      style: { layout: { direction: "column" } },
      semantics: { role: "application", name: "application" },
    });
    expect(childAt(stacked, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 20 } } },
    });

    const open = ResponsiveShell({
      id: "drawer-shell",
      columns: 20,
      sidebar,
      drawerOpen: true,
      children: Text({ text: "main content" }),
    });
    const toggle = childAt(open, 0);
    const drawer = childAt(open, 2);
    expect(
      Drawer({ open: true, label: "quick menu", children: Text({ text: "menu" }) }),
    ).toMatchObject({ kind: "overlay", props: { semantics: { role: "menu" } } });
    expect(
      Drawer({
        open: true,
        dismissible: false,
        label: "persistent menu",
        children: Text({ text: "menu" }),
      }).props,
    ).not.toHaveProperty("bindings");
    expect(toggle.props).toMatchObject({
      semantics: { role: "button", name: "open sidebar" },
      bindings: [
        {
          commandId: "shell.drawer.toggle",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });
    expect(drawer).toMatchObject({
      kind: "overlay",
      props: {
        semantics: { role: "menu", name: "sidebar" },
        bindings: [
          {
            commandId: "shell.drawer.close",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });

    const scene = projectUi(open);
    const registry = createActionRegistry();
    const calls: string[] = [];
    for (const commandId of ["shell.drawer.toggle", "shell.drawer.close"]) {
      expect(
        registry.register(commandId, () => {
          calls.push(commandId);
        }),
      ).toMatchObject({ ok: true });
    }
    await dispatchPair(registry, scene, "shell.drawer.toggle", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "shell.drawer.close", "Escape", "context", "secondary");
    expect(calls).toEqual([
      "shell.drawer.toggle",
      "shell.drawer.toggle",
      "shell.drawer.close",
      "shell.drawer.close",
    ]);

    const rendered = requireRender(
      renderElement(open, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    const toggleNode = nodeForRole(rendered.scene, "button");
    const menuNode = nodeForRole(rendered.scene, "menu");
    expect(rendered.interaction.focusOrder).toContain(BigInt(toggleNode.id));
    expect(rendered.interaction.focusOrder).toContain(BigInt(menuNode.id));
    expect(
      rendered.interaction.hitRegions.some((region) => region.targetId === BigInt(toggleNode.id)),
    ).toBe(true);
    expect(
      rendered.interaction.hitRegions.some((region) => region.targetId === BigInt(menuNode.id)),
    ).toBe(true);
  });

  it("keeps the wide shell as a fixed sidebar and flexible content row", () => {
    const shell = ResponsiveShell({
      id: "wide-shell",
      columns: 80,
      sidebarWidth: 18,
      sidebar: Text({ text: "navigation" }),
      children: Text({ text: "content" }),
    });

    expect(shell.props).toMatchObject({ style: { layout: { direction: "row" } } });
    expect(childAt(shell, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 18 } } },
    });
    expect(childAt(shell, 1).props).toMatchObject({
      style: { layout: { width: { kind: "fraction", weight: 1 } } },
    });
    expect(shell.children).toHaveLength(2);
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
            keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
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

  it("creates an immutable paired binding for third-party primitives", () => {
    const binding = createActionBinding({
      commandId: "document.open",
      title: "open document",
      keyboardRoutes: [{ keys: ["Control+O"] }],
      pointerRoutes: [{ gesture: "context", button: "secondary" }],
    });

    expect(binding).toEqual({
      commandId: "document.open",
      title: "open document",
      disabled: false,
      keyboardRoutes: [{ keys: ["Control+O"] }],
      pointerRoutes: [{ gesture: "context", button: "secondary" }],
    });
    expect(Object.isFrozen(binding)).toBe(true);
    expect(Object.isFrozen(binding.keyboardRoutes)).toBe(true);
    expect(Object.isFrozen(binding.keyboardRoutes?.[0]?.keys)).toBe(true);
    expect(Object.isFrozen(binding.pointerRoutes)).toBe(true);
  });

  it("lets the runtime consume every browser-familiar primitive binding", async () => {
    const scene = projectUi(
      Stack({
        children: [
          Button({ id: "save-button", label: "Save", commandId: "demo.button" }),
          Input({ id: "name-input", label: "Name" }),
          Tabs({
            id: "tabs",
            items: [{ id: "logs-tab", label: "Logs", commandId: "demo.tabs" }],
            children: Text({ text: "No panel" }),
          }),
          List({
            id: "files-list",
            items: [{ id: "readme-item", label: "README", commandId: "demo.list" }],
          }),
          Table({
            id: "jobs-table",
            columns: [{ id: "name", label: "Name" }],
            rows: [{ id: "job-row", cells: ["build"], commandId: "demo.table" }],
          }),
          Dialog({
            id: "confirm-dialog",
            label: "Confirm",
            dismissible: true,
            children: Text({ text: "Continue?" }),
          }),
        ],
      }),
    );
    const calls: string[] = [];
    const registry = createActionRegistry();
    for (const commandId of [
      "demo.button",
      "input.focus",
      "demo.tabs",
      "demo.list",
      "demo.table",
      "dialog.close",
    ]) {
      expect(
        registry.register(commandId, () => {
          calls.push(commandId);
        }),
      ).toMatchObject({ ok: true });
    }

    await dispatchPair(registry, scene, "demo.button", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "input.focus", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "demo.tabs", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "demo.list", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "demo.table", "Enter", "activate", "primary");
    await dispatchPair(registry, scene, "dialog.close", "Escape", "context", "secondary");

    expect(calls).toEqual([
      "demo.button",
      "demo.button",
      "input.focus",
      "input.focus",
      "demo.tabs",
      "demo.tabs",
      "demo.list",
      "demo.list",
      "demo.table",
      "demo.table",
      "dialog.close",
      "dialog.close",
    ]);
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

  it("makes closed overlays inert and zero-sized despite custom styles", () => {
    const style = {
      layout: { width: { kind: "cells" as const, value: 12 }, padding: 4, gap: 3 },
      interaction: { disabled: false, focusable: true, pointerEvents: "auto" as const },
      paint: { background: "red" },
    };
    const dialog = Dialog({
      id: "closed-dialog",
      open: false,
      style,
      semantics: { role: "dialog", name: "should be hidden" },
      bindings: [{ commandId: "dialog.close", keyboardRoutes: [{ keys: ["Escape"] }] }],
      children: Text({ text: "hidden dialog" }),
    });
    const popover = Popover({
      id: "closed-popover",
      open: false,
      style,
      semantics: { role: "dialog", name: "should be hidden" },
      bindings: [{ commandId: "popover.close", keyboardRoutes: [{ keys: ["Escape"] }] }],
      children: Text({ text: "hidden popover" }),
    });

    for (const closed of [dialog, popover]) {
      expect(closed).toMatchObject({
        kind: "view",
        children: [],
        props: {
          style: {
            layout: {
              width: { kind: "cells", value: 0 },
              height: { kind: "cells", value: 0 },
              gap: 0,
              padding: 0,
            },
            interaction: { disabled: true, focusable: false, pointerEvents: "none" },
          },
        },
      });
      expect(closed.props).not.toHaveProperty("semantics");
      expect(closed.props).not.toHaveProperty("bindings");
    }

    const rendered = requireRender(
      renderElement(
        Stack({ children: [Text({ text: "before" }), dialog, popover, Text({ text: "after" })] }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 4 },
        },
      ),
    );
    const hiddenNodes = rendered.scene.nodes.filter(
      (node) => node.style.interaction.pointerEvents === "none",
    );
    expect(hiddenNodes).toHaveLength(2);
    for (const node of hiddenNodes) {
      const placement = rendered.result.layout.placements.find(
        (candidate) => candidate.id === node.id,
      );
      expect(placement).toMatchObject({
        rect: { width: 0, height: 0 },
        clippedRect: null,
        visible: false,
      });
    }
  });

  it("drives selection and input views from headless controller snapshots", () => {
    const tabsController = new TabsController({
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs" },
      ],
    });
    const tabsBefore = Tabs({
      controller: tabsController,
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs" },
      ],
    });
    expect(childAt(childAt(tabsBefore, 0), 0).props).toMatchObject({
      semantics: { state: { selected: true } },
    });

    const actionContext: UIActionContext = {
      nodeId: "tab-logs",
      actionId: "logs",
      commandId: "tabs.select",
      inputRoute: "pointer",
      gesture: "activate",
      button: "primary",
    };
    const selectedIndex = selectionIndexForAction(tabsController.snapshot, actionContext.actionId);
    expect(selectedIndex).toBe(1);
    expect(
      dispatchControllerAction(tabsController, actionContext, { index: selectedIndex }),
    ).toMatchObject({
      ok: true,
      value: { commandId: "selection.select", snapshot: { activeIndex: 1 } },
    });

    const tabsAfter = Tabs({
      controller: tabsController,
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs" },
      ],
    });
    expect(childAt(childAt(tabsAfter, 0), 1).props).toMatchObject({
      semantics: { state: { selected: true } },
    });

    const inputController = new TextInputController({ value: "from controller" });
    expect(Input({ controller: inputController, label: "Name" }).props).toMatchObject({
      value: "from controller",
      semantics: { role: "textbox", name: "Name", value: "from controller" },
    });
    expect(Editor({ controller: inputController, label: "Message" }).props).toMatchObject({
      value: "from controller",
      multiline: true,
      semantics: { role: "textbox", name: "Message", value: "from controller" },
    });
  });

  it("fails closed for mismatched or empty state without selecting disabled items", () => {
    const allDisabled = Tabs({
      items: [
        { id: "one", label: "One", disabled: true, panel: Text({ text: "one" }) },
        { id: "two", label: "Two", disabled: true, panel: Text({ text: "two" }) },
      ],
    });
    const disabledTab = childAt(childAt(allDisabled, 0), 0);
    expect(disabledTab.props).toMatchObject({
      semantics: { state: { selected: false, disabled: true } },
    });
    expect(childAt(allDisabled, 1).props).toMatchObject({ semantics: { value: "no tabs" } });

    const list = List({ items: [], emptyLabel: "nothing here" });
    const table = Table({ columns: [], rows: [], emptyLabel: "no records" });
    expect(list.children[0]?.props).toMatchObject({ text: "nothing here" });
    expect(table.children[1]?.props).toMatchObject({ text: "no records" });
    expect(Dialog({ open: false, children: Text({ text: "hidden" }) })).toMatchObject({
      kind: "view",
      children: [],
    });
    expect(Popover({ open: false, children: Text({ text: "hidden" }) })).toMatchObject({
      kind: "view",
      children: [],
    });

    const controller = new DialogController();
    expect(Dialog({ controller, children: Text({ text: "closed" }) })).toMatchObject({
      kind: "view",
      children: [],
    });
    expect(Popover({ controller, children: Text({ text: "closed" }) })).toMatchObject({
      kind: "view",
      children: [],
    });
    expect(controller.open("button")).toMatchObject({ ok: true });
    expect(Dialog({ controller, children: Text({ text: "open" }) })).toMatchObject({
      kind: "overlay",
      props: { layer: "modal" },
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

  it("binds list item actions to controller state without manual index plumbing", async () => {
    const controller = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const scene = projectUi(
      List({
        id: "files",
        controller,
        items: [
          { id: "readme", label: "README", commandId: "files.readme" },
          { id: "plan", label: "PLAN", commandId: "files.open" },
        ],
      }),
    );
    const registry = createActionRegistry();
    expect(
      registry.register("files.open", (context) => {
        const result = dispatchControllerAction(controller, context, { index: 1 });
        expect(result).toMatchObject({ ok: true, value: { snapshot: { activeIndex: 1 } } });
      }),
    ).toMatchObject({ ok: true });

    const node = nodeForCommand(scene, "files.open");
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });
    expect(controller.snapshot.activeIndex).toBe(1);
  });

  it("binds scroll area keyboard and wheel routes to virtualization state", async () => {
    const controller = new VirtualizationController({ itemCount: 100, viewportSize: 5 });
    const scroll = ScrollArea({
      id: "results-scroll",
      label: "results",
      controller,
      children: Text({ text: "results" }),
    });
    expect(scroll).toMatchObject({
      kind: "scroll-area",
      props: {
        offsetRow: 0,
        semantics: { role: "region", name: "results", value: "row 0" },
        style: {
          layout: { direction: "column", overflow: "scroll" },
          interaction: { focusable: true, pointerEvents: "auto" },
        },
        bindings: [
          {
            commandId: "virtualization.scroll",
            keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
            pointerRoutes: [{ gesture: "scroll", button: null }],
          },
        ],
      },
    });

    const scene = projectUi(scroll);
    const registry = createActionRegistry();
    expect(
      registry.register("virtualization.scroll", (context) => {
        expect(
          dispatchControllerAction(controller, context, { delta: scrollDelta(context) }),
        ).toMatchObject({ ok: true });
      }),
    ).toMatchObject({ ok: true });
    const node = nodeForCommand(scene, "virtualization.scroll");
    await expect(
      registry.dispatch(scene, node.id, { kind: "keyboard", key: "ArrowDown" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, { kind: "pointer", gesture: "scroll", button: null }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.offset).toBe(4);
  });
});
