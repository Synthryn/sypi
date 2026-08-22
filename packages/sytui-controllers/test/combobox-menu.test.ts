import { describe, expect, it } from "vitest";

import { ComboboxController, ContextMenuController, type ControllerResult } from "../src/index.ts";

function value<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
  return result.value;
}

const items = [
  { id: "one", label: "One" },
  { id: "two", label: "Two" },
  { id: "disabled", label: "Disabled", disabled: true },
] as const;

describe("combobox and context-menu controllers", () => {
  it("keeps query, open state, and selection on one bounded dispatch path", () => {
    const controller = new ComboboxController({ items, open: false });

    expect(controller.snapshot).toMatchObject({ query: "", open: false, activeIndex: 0 });
    expect(value(controller.setQuery("one\nmatch"))).toMatchObject({
      query: "one match",
      open: false,
    });
    expect(value(controller.dispatch({ kind: "keyboard", key: "ArrowDown" }))).toMatchObject({
      commandId: "selection.next",
      snapshot: { open: true },
    });
    expect(
      value(controller.dispatch({ kind: "pointer", gesture: "activate", index: 1 })),
    ).toMatchObject({
      commandId: "selection.select",
      snapshot: { activeIndex: 1, selectedIndices: [1], open: false },
    });
    expect(value(controller.setOpen(true))).toMatchObject({ open: true });
    expect(value(controller.setQuery(""))).toMatchObject({ query: "" });
  });

  it("rejects disabled combobox items without closing the surface", () => {
    const controller = new ComboboxController({ items, open: true });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate", index: 2 })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.snapshot.open).toBe(true);
    expect(controller.snapshot.selectedIndices).toEqual([0]);
  });

  it("opens from a context gesture and closes through Escape", () => {
    const controller = new ContextMenuController({ items });
    expect(value(controller.dispatch({ kind: "pointer", gesture: "context" }))).toMatchObject({
      commandId: "context-menu.open",
      snapshot: { open: true },
    });
    expect(value(controller.dispatch({ kind: "keyboard", key: "Escape" }))).toMatchObject({
      commandId: "context-menu.close",
      snapshot: { open: false },
    });
    expect(value(controller.dispatch({ kind: "keyboard", key: "ContextMenu" }))).toMatchObject({
      commandId: "context-menu.open",
      snapshot: { open: true },
    });
    expect(
      value(controller.dispatch({ kind: "command", commandId: "context-menu.select", index: 1 })),
    ).toMatchObject({
      commandId: "context-menu.select",
      snapshot: { activeIndex: 1, open: false },
    });
  });
});
