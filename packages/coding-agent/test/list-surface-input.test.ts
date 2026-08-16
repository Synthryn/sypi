import { describe, expect, it } from "vitest";
import {
  BindingTable,
  KEY_DOWN,
  STANDARD_BINDINGS,
  type Binding,
  type SgrMouseEvent,
} from "../src/core/tui/list-surface-event.ts";
import { FocusCursor, FocusStack } from "../src/core/tui/list-surface-focus.ts";
import { parseMouse, mountSurface } from "../src/core/tui/list-surface-mount.ts";
import { ListSurface } from "../src/core/tui/list-surface.ts";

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
      { ...HOVER, motion: false, release: true, leftClick: false },
      { index: 0, zone: "item" },
      { index: 0, zone: "item" },
    );
    if (click === undefined) throw new Error("click must decode");
    expect(stack.route(click)).toMatchObject({ to: "layer", layer: { id: "board" } });
  });

  it("decodes terminal coordinates and reserves shift-click for text selection", () => {
    expect(parseMouse("\x1b[<4;7;9M")).toMatchObject({
      column: 6,
      row: 8,
      leftClick: false,
    });
    expect(parseMouse("\x1b[<66;7;9M")).toMatchObject({
      column: 6,
      row: 8,
      wheel: null,
      leftClick: false,
    });
  });

  it("commits a captured click only when release returns to its item", () => {
    const activated: number[] = [];
    const target = new ListSurface({
      id: "picker",
      pointer: "full",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      density: "dense",
      showLegend: false,
      onActivate: (index) => activated.push(index),
    });
    target.setItems([{ header: "first" }, { header: "second" }]);
    const mount = mountSurface(target);
    mount.component.render(40);

    expect(mount.handle("\x1b[<0;1;2M")).toBe(true);
    expect(activated).toEqual([]);
    expect(mount.handle("\x1b[<0;1;2m")).toBe(true);
    expect(activated).toEqual([1]);

    expect(mount.handle("\x1b[<0;1;2M")).toBe(true);
    expect(mount.handle("\x1b[<0;1;1m")).toBe(true);
    expect(activated).toEqual([1]);
    mount.dispose();
  });

  it("does not reflow an expanded list between a captured press and release", () => {
    const activated: number[] = [];
    const target = new ListSurface({
      id: "picker",
      pointer: "full",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      density: "dense",
      showLegend: false,
      onActivate: (index) => activated.push(index),
    });
    target.setItems([
      { header: "first", detail: () => ["detail a", "detail b", "detail c"] },
      { header: "second" },
    ]);
    const mount = mountSurface(target);
    mount.component.render(40);

    expect(mount.handle("\x1b[<0;1;5M")).toBe(true);
    expect(mount.handle("\x1b[<0;1;5m")).toBe(true);
    expect(activated).toEqual([1]);
    mount.dispose();
  });

  it("handles press and release reports delivered in one terminal chunk", () => {
    const activated: number[] = [];
    const target = new ListSurface({
      id: "picker",
      pointer: "full",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      density: "dense",
      showLegend: false,
      onActivate: (index) => activated.push(index),
    });
    target.setItems([{ header: "first" }]);
    const mount = mountSurface(target);
    mount.component.render(40);

    expect(mount.handle("\x1b[<0;1;1M\x1b[<0;1;1m")).toBe(true);
    expect(activated).toEqual([0]);
    mount.dispose();
  });

  it("refreshes rendered hit geometry before routing a click", () => {
    const activated: number[] = [];
    const target = new ListSurface({
      id: "picker",
      pointer: "full",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      density: "dense",
      showLegend: false,
      onActivate: (index) => activated.push(index),
    });
    target.setItems([{ header: "first", summary: ["old"] }, { header: "second" }]);
    const mount = mountSurface(target);
    mount.component.render(40);
    target.setItems([{ header: "first", summary: ["a", "b", "c"] }, { header: "second" }]);

    expect(mount.handle("\x1b[<0;1;5M")).toBe(true);
    expect(mount.handle("\x1b[<0;1;5m")).toBe(true);
    expect(activated).toEqual([1]);
    mount.dispose();
  });

  it("routes wheel reports through click-only surfaces", () => {
    const target = new ListSurface({
      id: "picker",
      pointer: "click",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      density: "dense",
      showLegend: false,
    });
    target.setItems([{ header: "first" }, { header: "second" }]);
    const mount = mountSurface(target);
    mount.component.render(40);

    expect(mount.handle("\x1b[<65;1;1M")).toBe(true);
    expect(target.cursor.index).toBe(1);
    mount.dispose();
  });

  it("keeps a framed modal's chrome owned without making it dismissible", () => {
    let cancelled = 0;
    const target = new ListSurface({
      id: "modal",
      pointer: "full",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      density: "dense",
      showLegend: false,
      onCancel: () => {
        cancelled += 1;
      },
    });
    target.setItems([{ header: "one" }]);
    const mount = mountSurface(target, {
      rowOffset: 2,
      pointerBounds: { row: 0, column: 0, width: 20, height: 6 },
    });
    target.render(20);

    expect(mount.handle("\x1b[<0;1;1M")).toBe(true);
    expect(mount.handle("\x1b[<0;1;1m")).toBe(true);
    expect(cancelled).toBe(0);
    expect(mount.handle("\x1b[<65;1;8M")).toBe(true);

    expect(mount.handle("\x1b[<0;1;8M")).toBe(true);
    expect(mount.handle("\x1b[<0;1;8m")).toBe(true);
    expect(cancelled).toBe(1);
    mount.dispose();
  });

  it("does not let a stale overlay mount consume another owner's pointer", () => {
    let owner = false;
    const activated: number[] = [];
    const target = new ListSurface({
      id: "overlay",
      pointer: "full",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      density: "dense",
      showLegend: false,
      onActivate: (index) => activated.push(index),
    });
    target.setItems([{ header: "one" }]);
    const mount = mountSurface(target, { isPointerOwner: () => owner });
    target.render(20);

    expect(mount.handle("\x1b[<0;1;1M")).toBe(false);
    owner = true;
    expect(mount.handle("\x1b[<0;1;1M")).toBe(true);
    expect(mount.handle("\x1b[<0;1;1m")).toBe(true);
    expect(activated).toEqual([0]);
    mount.dispose();
  });

  it("shares terminal tracking leases across nested surfaces", () => {
    const writes: string[] = [];
    const terminal = { write: (data: string): void => void writes.push(data) };
    const full = new ListSurface({
      id: "full",
      pointer: "full",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      showLegend: false,
    });
    const click = new ListSurface({
      id: "click",
      pointer: "click",
      fg: (role, text) => `<${role}>${text}</${role}>`,
      emptyState: "empty",
      showLegend: false,
    });
    const fullMount = mountSurface(full, { terminal });
    const clickMount = mountSurface(click, { terminal });
    expect(writes).toHaveLength(1);

    fullMount.dispose();
    expect(writes).toHaveLength(3);
    clickMount.dispose();
    expect(writes).toHaveLength(4);
  });
});
