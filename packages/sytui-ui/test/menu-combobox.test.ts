import {
  ComboboxController,
  ContextMenuController,
  MenuController,
  type ControllerItem,
} from "@sytui/controllers";
import { describe, expect, it } from "vitest";

import { Combobox } from "../src/combobox.ts";
import { ContextMenu } from "../src/context-menu.ts";
import { Menu } from "../src/menu.ts";
import { childAt, projectUi, requireRender } from "./helpers.ts";
import { renderElement } from "@sytui/jsx";

const items = [
  { id: "open", label: "Open" },
  { id: "rename", label: "Rename", description: "change the name" },
  { id: "disabled", label: "Disabled", disabled: true },
] as const;

function controllerItems(): readonly ControllerItem[] {
  return items.map((item): ControllerItem => {
    if (item.id === "disabled") return { id: item.id, label: item.label, disabled: true };
    return { id: item.id, label: item.label };
  });
}

describe("navigation catalogue", () => {
  it("renders menu items as semantic menuitems with roving keyboard and pointer routes", () => {
    const controller = new MenuController({
      items: controllerItems(),
      selectedIndex: 1,
    });
    const menu = Menu({ id: "actions", label: "Actions", items, controller });
    const active = childAt(menu, 1);

    expect(menu.props).toMatchObject({
      semantics: { role: "menu", name: "Actions", value: "Rename" },
    });
    expect(active.props).toMatchObject({
      semantics: { role: "menuitem", name: "Rename", state: { selected: true } },
      style: { interaction: { focusable: true, disabled: false } },
      bindings: [
        { commandId: "menu.select", actionId: "rename" },
        {
          commandId: "selection.previous",
          keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["k"] }],
        },
        { commandId: "selection.next", keyboardRoutes: [{ keys: ["ArrowDown"] }, { keys: ["j"] }] },
        { commandId: "selection.first" },
        { commandId: "selection.last" },
        { commandId: "selection.scroll" },
        { commandId: "menu.close", keyboardRoutes: [{ keys: ["Escape"] }] },
      ],
    });
    expect(childAt(menu, 2).props).toMatchObject({
      semantics: { role: "menuitem", state: { disabled: true, selected: false } },
      bindings: [{ commandId: "menu.select", disabled: true }],
    });
    const scene = projectUi(menu);
    expect(scene.nodes.some((node) => node.semantics?.role === "menuitem")).toBe(true);
  });

  it("renders a filtered combobox and keeps the open menu anchored to its input", () => {
    const controller = new ComboboxController({
      items: controllerItems(),
      query: "re",
      open: true,
      selectedIndex: 1,
    });
    const combobox = Combobox({ id: "command", label: "Command", items, controller });
    const input = childAt(combobox, 0);
    const popover = childAt(combobox, 1);
    const panel = childAt(popover, 0);
    const menu = childAt(panel, 0);

    expect(input).toMatchObject({
      kind: "input",
      props: {
        value: "re",
        semantics: { role: "textbox", name: "Command", state: { expanded: true } },
      },
    });
    expect(input.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "combobox.close" })]),
    );
    expect(popover).toMatchObject({
      kind: "overlay",
      props: {
        semantics: { role: "menu", relationships: ["command:input"] },
      },
    });
    expect(menu.props).toMatchObject({ semantics: { role: "menu", value: "Rename" } });
    expect(menu.children).toHaveLength(1);
    expect(childAt(menu, 0).props).toMatchObject({ semantics: { name: "Rename" } });
  });

  it("projects a context trigger and secondary-click close surface safely", () => {
    const controller = new ContextMenuController({
      items: controllerItems(),
      open: true,
    });
    const contextMenu = ContextMenu({
      id: "file",
      label: "File actions",
      children: "README.md",
      items,
      controller,
    });
    const trigger = childAt(contextMenu, 0);
    const popover = childAt(contextMenu, 1);
    const backdrop = childAt(popover, 1);

    expect(trigger.props).toMatchObject({
      semantics: { role: "button", name: "File actions", state: { expanded: true } },
      bindings: [
        {
          commandId: "context-menu.open",
          keyboardRoutes: [{ keys: ["ContextMenu"] }, { keys: ["Shift+F10"] }],
          pointerRoutes: [
            { gesture: "context", button: "secondary" },
            { gesture: "activate", button: "primary" },
          ],
        },
      ],
    });
    expect(backdrop.props).toMatchObject({
      style: { interaction: { focusable: false, pointerEvents: "auto", disabled: false } },
      bindings: [
        {
          commandId: "context-menu.close",
          pointerRoutes: [
            { gesture: "activate", button: "primary" },
            { gesture: "context", button: "secondary" },
          ],
        },
      ],
    });
    const rendered = requireRender(
      renderElement(contextMenu, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 40, rows: 8 },
      }),
    );
    expect(rendered.cellFrame.cells).toHaveLength(40 * 8);
  });
});
