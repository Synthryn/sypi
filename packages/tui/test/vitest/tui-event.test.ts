/**
 * The input pipeline: one table, two decoders. The parity assertions are the
 * point — a capability reachable by one device only is a defect the table
 * itself reports, not something review has to notice.
 */
import { describe, expect, it } from "vitest";
import {
  ABORT_BINDING,
  type Binding,
  BindingTable,
  COMMIT_BINDING,
  CURSOR_BINDING,
  DISMISS_BINDING,
  KEY_DOWN,
  KEY_ENTER,
  KEY_ESC,
  KEY_PAGE_DOWN,
  KEY_UP,
  PARITY_EXEMPT,
  parityGaps,
  PIN_BINDING,
  type PointerHit,
  STANDARD_BINDINGS,
} from "../../../coding-agent/src/core/tui/list-surface-event.ts";
import { type SgrMouseEvent } from "../../../coding-agent/src/core/tui/list-surface-event.ts";
import { parseMouse } from "../../../coding-agent/src/core/tui/list-surface-mount.ts";

function mouse(data: string): SgrMouseEvent {
  const event = parseMouse(data);
  if (event === undefined) throw new Error(`not a mouse report: ${JSON.stringify(data)}`);
  return event;
}

const onItem = (index: number): PointerHit => ({ index, zone: "item" });
const onChrome = (index: number): PointerHit => ({ index, zone: "chrome" });
const outside: PointerHit = { index: undefined, zone: "outside" };

describe("parity", () => {
  it("leaves no capability reachable by one device only", () => {
    expect(parityGaps(STANDARD_BINDINGS)).toEqual([]);
    expect(parityGaps([...STANDARD_BINDINGS, PIN_BINDING, ABORT_BINDING])).toEqual([]);
  });

  it("reports a keyboard-only binding as a gap", () => {
    const keyboardOnly: Binding = {
      kind: "activate",
      capability: "commit",
      keys: [[KEY_ENTER, 0]],
      keyHint: "enter",
      pointers: [],
      pointerHint: "",
      action: "open",
    };
    expect(parityGaps([CURSOR_BINDING, keyboardOnly])).toEqual(["commit"]);
  });

  it("reports a pointer-only binding as a gap too", () => {
    const pointerOnly: Binding = {
      kind: "activate",
      capability: "commit",
      keys: [],
      keyHint: "",
      pointers: ["click"],
      pointerHint: "click",
      action: "open",
    };
    expect(parityGaps([pointerOnly])).toEqual(["commit"]);
  });

  it("exempts text entry with a stated reason, and only that", () => {
    expect([...PARITY_EXEMPT.keys()]).toEqual(["type"]);
    expect(PARITY_EXEMPT.get("type")).toMatch(/no pointer text entry/u);
  });

  it("page shares the cursor capability, so it owes no pointer form of its own", () => {
    const cursorRows = STANDARD_BINDINGS.filter((b) => b.capability === "cursor");
    expect(cursorRows.length).toBeGreaterThan(1);
    expect(parityGaps(cursorRows)).toEqual([]);
  });
});

describe("keyboard decoding", () => {
  const table = new BindingTable();

  it("decodes the cursor keys with their signed step", () => {
    expect(table.key(KEY_UP)).toEqual({
      kind: "move",
      source: "key",
      delta: -1,
      index: undefined,
      data: "",
    });
    expect(table.key(KEY_DOWN).delta).toBe(1);
  });

  it("decodes commit, dismiss and page", () => {
    expect(table.key(KEY_ENTER).kind).toBe("activate");
    expect(table.key(KEY_ESC).kind).toBe("cancel");
    expect(table.key("q").kind).toBe("cancel");
    expect(table.key(KEY_PAGE_DOWN)).toMatchObject({ kind: "page", delta: 1 });
  });

  it("passes unclaimed bytes through as text rather than dropping them", () => {
    expect(table.key("h")).toEqual({
      kind: "text",
      source: "key",
      delta: 0,
      index: undefined,
      data: "h",
    });
  });

  it("gives the first binding that claims a stroke the win", () => {
    const shadow: Binding = { ...COMMIT_BINDING, keys: [[KEY_ESC, 0]] };
    expect(new BindingTable([shadow, DISMISS_BINDING]).key(KEY_ESC).kind).toBe("activate");
  });
});

describe("pointer decoding", () => {
  const table = new BindingTable();

  it("decodes a wheel notch to the same move intent the arrows produce", () => {
    const wheelDown = table.pointer(mouse("\x1b[<65;1;3M"), onItem(4));
    expect(wheelDown).toMatchObject({ kind: "move", source: "pointer", delta: 1 });
    expect(wheelDown?.kind).toBe(table.key(KEY_DOWN).kind);
    expect(table.pointer(mouse("\x1b[<64;1;3M"), onItem(4))?.delta).toBe(-1);
  });

  it("decodes hover to an absolute point on the item under the pointer", () => {
    expect(table.pointer(mouse("\x1b[<35;1;3M"), onItem(7))).toEqual({
      kind: "point",
      source: "pointer",
      delta: 0,
      index: 7,
      data: "",
    });
  });

  it("decodes a click to the same activate intent enter produces", () => {
    const click = table.pointer(mouse("\x1b[<0;1;3M"), onItem(2));
    expect(click).toMatchObject({ kind: "activate", source: "pointer", index: 2 });
    expect(click?.kind).toBe(table.key(KEY_ENTER).kind);
  });

  it("decodes a click outside the surface to dismiss", () => {
    expect(table.pointer(mouse("\x1b[<0;1;3M"), outside)).toMatchObject({ kind: "cancel" });
  });

  it("ignores a wheel notch outside the surface", () => {
    expect(table.pointer(mouse("\x1b[<65;1;3M"), outside)).toBeUndefined();
  });

  it("ignores a release report — the press already acted", () => {
    expect(table.pointer(mouse("\x1b[<0;1;3m"), onItem(1))).toBeUndefined();
  });

  it("ignores hover over no item", () => {
    expect(
      table.pointer(mouse("\x1b[<35;1;3M"), { index: undefined, zone: "item" }),
    ).toBeUndefined();
  });

  it("routes a chrome click to the pin binding when the surface registers one", () => {
    const pinning = new BindingTable([...STANDARD_BINDINGS, PIN_BINDING]);
    expect(pinning.pointer(mouse("\x1b[<0;1;3M"), onChrome(3))).toMatchObject({
      kind: "pin",
      index: 3,
    });
  });

  it("falls through when a surface registers no chrome binding", () => {
    expect(table.pointer(mouse("\x1b[<0;1;3M"), onChrome(3))).toBeUndefined();
  });

  it("reports its own gaps", () => {
    expect(new BindingTable().gaps()).toEqual([]);
  });
});
