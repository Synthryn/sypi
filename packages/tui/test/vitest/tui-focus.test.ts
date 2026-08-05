/**
 * Focus ownership: always exactly one owner, pointer intents never reach a
 * layer that does not take them, and expansion follows focus regardless of
 * which device moved it.
 */
import { describe, expect, it } from "vitest";
import {
  BindingTable,
  type Intent,
  KEY_DOWN,
  type PointerHit,
} from "../../../coding-agent/src/core/tui/list-surface-event.ts";
import {
  FocusCursor,
  type FocusLayer,
  FocusStack,
  TRANSCRIPT_LAYER,
} from "../../../coding-agent/src/core/tui/list-surface-focus.ts";
import { type SgrMouseEvent } from "../../../coding-agent/src/core/tui/list-surface-event.ts";
import { parseMouse } from "../../../coding-agent/src/core/tui/list-surface-mount.ts";

const BOARD: FocusLayer = { id: "board", pointer: "full" };
const CENTERED: FocusLayer = { id: "centered", pointer: "click" };

function mouse(data: string): SgrMouseEvent {
  const event = parseMouse(data);
  if (event === undefined) throw new Error(`not a mouse report: ${JSON.stringify(data)}`);
  return event;
}

const onItem = (index: number): PointerHit => ({ index, zone: "item" });

function pointerIntent(data: string, hit: PointerHit): Intent {
  const intent = new BindingTable().pointer(mouse(data), hit);
  if (intent === undefined) throw new Error("expected the table to claim this event");
  return intent;
}

describe("FocusStack ownership", () => {
  it("always has an owner, starting at the transcript", () => {
    const stack = new FocusStack();
    expect(stack.owner).toEqual(TRANSCRIPT_LAYER);
    expect(stack.depth).toBe(1);
    expect(stack.owns("transcript")).toBe(true);
  });

  it("hands ownership to the top layer and back on pop", () => {
    const stack = new FocusStack();
    const pop = stack.push(BOARD);
    expect(stack.owner).toEqual(BOARD);
    pop();
    expect(stack.owner).toEqual(TRANSCRIPT_LAYER);
  });

  it("restores the prior owner when one layer descriptor is mounted twice", () => {
    const stack = new FocusStack();
    const popOuter = stack.push(BOARD);
    const popInner = stack.push(BOARD);

    popInner();
    expect(stack.depth).toBe(2);
    expect(stack.owner).toBe(BOARD);

    popOuter();
    expect(stack.owner).toEqual(TRANSCRIPT_LAYER);
  });

  it("pops the layers a closing surface opened above it", () => {
    const stack = new FocusStack();
    const popBoard = stack.push(BOARD);
    stack.push(CENTERED);
    expect(stack.ids()).toEqual(["transcript", "board", "centered"]);
    popBoard();
    expect(stack.ids()).toEqual(["transcript"]);
  });

  it("survives a double pop and never pops the base layer", () => {
    const stack = new FocusStack();
    const pop = stack.push(BOARD);
    pop();
    pop();
    expect(stack.ids()).toEqual(["transcript"]);
  });
});

describe("FocusStack routing", () => {
  it("drops every pointer intent addressed to the inline transcript", () => {
    const stack = new FocusStack();
    const route = stack.route(pointerIntent("\x1b[<0;1;3M", onItem(1)));
    expect(route.to).toBe("dropped");
    expect(route.reason).toMatch(/no pointer input/u);
  });

  it("still delivers keyboard intents to the transcript", () => {
    const stack = new FocusStack();
    expect(stack.route(new BindingTable().key(KEY_DOWN)).to).toBe("layer");
  });

  it("delivers wheel, hover and click to a full-pointer layer", () => {
    const stack = new FocusStack();
    stack.push(BOARD);
    for (const data of ["\x1b[<65;1;3M", "\x1b[<35;1;3M", "\x1b[<0;1;3M"]) {
      expect(stack.route(pointerIntent(data, onItem(1))).to).toBe("layer");
    }
  });

  it("drops wheel and hover on a click-only layer but keeps the click", () => {
    const stack = new FocusStack();
    stack.push(CENTERED);
    expect(stack.route(pointerIntent("\x1b[<65;1;3M", onItem(1))).to).toBe("dropped");
    expect(stack.route(pointerIntent("\x1b[<35;1;3M", onItem(1))).to).toBe("dropped");
    expect(stack.route(pointerIntent("\x1b[<0;1;3M", onItem(1))).to).toBe("layer");
  });

  it("routes abort globally from any focus state", () => {
    const abort: Intent = {
      kind: "abort",
      source: "key",
      delta: 0,
      index: undefined,
      data: "",
    };
    for (const stack of [new FocusStack(), new FocusStack()]) {
      expect(stack.route(abort).to).toBe("global");
    }
    const nested = new FocusStack();
    nested.push(BOARD);
    nested.push(CENTERED);
    expect(nested.route(abort).to).toBe("global");
    expect(nested.route({ ...abort, source: "pointer" }).to).toBe("global");
  });
});

/** A deterministic clock so `movedAt` never reads the wall clock. */
function clock(): () => number {
  let tick = 0;
  return () => (tick += 1);
}

describe("FocusCursor", () => {
  it("clamps at the ends by default and wraps when asked", () => {
    const clamped = new FocusCursor(3, { now: clock() });
    clamped.move(-1, "key");
    expect(clamped.index).toBe(0);
    clamped.move(99, "key");
    expect(clamped.index).toBe(2);

    const wrapped = new FocusCursor(3, { wrap: true, now: clock() });
    wrapped.move(-1, "key");
    expect(wrapped.index).toBe(2);
    wrapped.move(1, "key");
    expect(wrapped.index).toBe(0);
  });

  it("records which device last moved focus", () => {
    const cursor = new FocusCursor(3, { now: clock() });
    expect(cursor.source).toBeUndefined();
    cursor.move(1, "key");
    expect(cursor.source).toBe("key");
    cursor.point(2, "pointer");
    expect(cursor.source).toBe("pointer");
    expect(cursor.movedAt).toBeGreaterThan(0);
  });

  it("expands the focused item whichever device focused it", () => {
    const table = new BindingTable();
    const cursor = new FocusCursor(4, { now: clock() });
    expect(cursor.isExpanded(0)).toBe(true);

    cursor.apply(table.key(KEY_DOWN));
    expect(cursor.index).toBe(1);
    expect(cursor.isExpanded(1)).toBe(true);
    expect(cursor.isExpanded(0)).toBe(false);

    cursor.apply(pointerIntent("\x1b[<35;1;3M", onItem(3)));
    expect(cursor.index).toBe(3);
    expect(cursor.isExpanded(3)).toBe(true);
    expect(cursor.isExpanded(1)).toBe(false);
  });

  it("reaches the same item by arrow key and by wheel", () => {
    const table = new BindingTable();
    const byKey = new FocusCursor(5, { now: clock() });
    const byWheel = new FocusCursor(5, { now: clock() });
    byKey.apply(table.key(KEY_DOWN));
    byKey.apply(table.key(KEY_DOWN));
    byWheel.apply(pointerIntent("\x1b[<65;1;3M", onItem(0)));
    byWheel.apply(pointerIntent("\x1b[<65;1;3M", onItem(0)));
    expect(byWheel.index).toBe(byKey.index);
  });

  it("moves focus to the item a pointer commits on", () => {
    const cursor = new FocusCursor(5, { now: clock() });
    cursor.apply(pointerIntent("\x1b[<0;1;3M", onItem(4)));
    expect(cursor.index).toBe(4);
  });

  it("pages by the configured window through either device's intent", () => {
    const cursor = new FocusCursor(50, { page: 10, now: clock() });
    cursor.apply(new BindingTable().key("\x1b[6~"));
    expect(cursor.index).toBe(10);
    cursor.apply(new BindingTable().key("\x1b[5~"));
    expect(cursor.index).toBe(0);
  });

  it("keeps pinned items expanded past the cursor", () => {
    const cursor = new FocusCursor(4, { now: clock() });
    cursor.togglePin(2);
    cursor.move(1, "key");
    expect(cursor.pins()).toEqual([2]);
    expect(cursor.isExpanded(2)).toBe(true);
    cursor.togglePin(2);
    expect(cursor.isExpanded(2)).toBe(false);
  });

  it("ignores a pin outside the list", () => {
    const cursor = new FocusCursor(2, { now: clock() });
    cursor.togglePin(9);
    cursor.togglePin(-1);
    expect(cursor.pins()).toEqual([]);
  });

  it("clamps the cursor and drops stale pins when the list shrinks", () => {
    const cursor = new FocusCursor(10, { now: clock() });
    cursor.move(9, "key");
    cursor.togglePin(8);
    cursor.setCount(3);
    expect(cursor.index).toBe(2);
    expect(cursor.pins()).toEqual([]);
  });

  it("stays inert and non-throwing on an empty list", () => {
    const cursor = new FocusCursor(0, { now: clock() });
    expect(cursor.move(1, "key")).toBe(false);
    expect(cursor.point(3, "pointer")).toBe(false);
    expect(cursor.last("key")).toBe(false);
    expect(cursor.index).toBe(0);
    expect(cursor.isExpanded(0)).toBe(false);
  });

  it("reports whether focus actually changed", () => {
    const cursor = new FocusCursor(3, { now: clock() });
    expect(cursor.move(1, "key")).toBe(true);
    expect(cursor.point(1, "pointer")).toBe(false);
    expect(cursor.first("key")).toBe(true);
  });

  it("ignores a non-finite index rather than corrupting the cursor", () => {
    const cursor = new FocusCursor(3, { now: clock() });
    expect(cursor.point(Number.NaN, "pointer")).toBe(false);
    expect(cursor.index).toBe(0);
  });
});
