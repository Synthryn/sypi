import { describe, expect, it } from "vitest";
import {
  BindingTable,
  KEY_DOWN,
  STANDARD_BINDINGS,
  type Binding,
  type SgrMouseEvent,
} from "../src/core/tui/list-surface-event.ts";
import { FocusCursor, FocusStack } from "../src/core/tui/list-surface-focus.ts";

const HOVER: SgrMouseEvent = {
  release: false,
  wheel: null,
  motion: true,
  leftClick: false,
};

describe("package list-surface input runtime", () => {
  it("keeps keyboard stepping and pointer hover on the same focused item", () => {
    const table = new BindingTable();
    const byKey = new FocusCursor(3);
    const byPointer = new FocusCursor(3);
    byKey.apply(table.key(KEY_DOWN));
    const hover = table.pointer(HOVER, { index: 1, zone: "item" });
    if (hover === undefined) throw new Error("hover must decode through the cursor binding");
    byPointer.apply(hover);
    expect(byPointer.index).toBe(byKey.index);
    expect(byPointer.isExpanded(1)).toBe(byKey.isExpanded(1));
  });

  it("keeps the standard table free of keyboard or pointer parity gaps", () => {
    expect(new BindingTable(STANDARD_BINDINGS).gaps()).toEqual([]);
  });

  it("indexes pointer forms once instead of rescanning bindings per event", () => {
    let pointerReads = 0;
    const binding: Binding = {
      kind: "move",
      capability: "cursor",
      keys: [],
      keyHint: "",
      get pointers() {
        pointerReads += 1;
        return ["hover"] as const;
      },
      pointerHint: "hover",
      action: "move",
    };
    const table = new BindingTable([binding]);
    const indexedReads = pointerReads;

    for (let index = 0; index < 50; index += 1) {
      expect(table.claims("hover")).toBe(true);
      expect(table.pointer(HOVER, { index, zone: "item" })?.index).toBe(index);
    }

    expect(pointerReads).toBe(indexedReads);
  });

  it("drops motion for a click-only layer without dropping pointer activation", () => {
    const stack = new FocusStack();
    stack.push({ id: "board", pointer: "click" });
    const table = new BindingTable();
    const hover = table.pointer(HOVER, { index: 0, zone: "item" });
    if (hover === undefined) throw new Error("hover must decode");
    expect(stack.route(hover)).toMatchObject({ to: "dropped" });
    const click = table.pointer(
      { ...HOVER, motion: false, leftClick: true },
      { index: 0, zone: "item" },
    );
    if (click === undefined) throw new Error("click must decode");
    expect(stack.route(click)).toMatchObject({ to: "layer", layer: { id: "board" } });
  });
});
