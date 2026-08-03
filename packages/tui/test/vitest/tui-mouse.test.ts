import { describe, expect, it } from "vitest";
import {
  installBoardMouse,
  MOUSE_TRACKING_OFF,
  MOUSE_TRACKING_OFF_CLICK,
  MOUSE_TRACKING_ON,
  MOUSE_TRACKING_ON_CLICK,
  type MouseRegionTarget,
  parseSgrMouse,
  routeMouse,
  type SgrMouseEvent,
  type TerminalInputDecision,
} from "../../../../core/tui/mouse.ts";
import { selectListHitTest } from "../../../../core/tui/board.ts";

describe("parseSgrMouse", () => {
  it("returns null for non-mouse data", () => {
    expect(parseSgrMouse("\x1b[A")).toBeNull(); // up arrow
    expect(parseSgrMouse("hello")).toBeNull();
    expect(parseSgrMouse("\r")).toBeNull();
  });

  it("returns null for a malformed report", () => {
    expect(parseSgrMouse("\x1b[<0;5M")).toBeNull(); // missing row
    expect(parseSgrMouse("\x1b[<0;5;3X")).toBeNull(); // bad suffix
    expect(parseSgrMouse("\x1b[<a;5;3M")).toBeNull(); // non-numeric button
  });

  it("rejects non-positive or unsafe wire coordinates", () => {
    expect(parseSgrMouse("\x1b[<0;0;1M")).toBeNull();
    expect(parseSgrMouse("\x1b[<0;1;0M")).toBeNull();
    expect(parseSgrMouse("\x1b[<0;9007199254740993;1M")).toBeNull();
  });

  it("decodes a left-button press with 0-based coordinates", () => {
    const event = parseSgrMouse("\x1b[<0;5;3M");
    expect(event).toEqual<SgrMouseEvent>({
      button: 0,
      col: 4,
      row: 2,
      release: false,
      wheel: null,
      motion: false,
      leftClick: true,
    });
  });

  it("decodes a release report (m suffix) as not a left-click", () => {
    const event = parseSgrMouse("\x1b[<0;5;3m");
    expect(event?.release).toBe(true);
    expect(event?.leftClick).toBe(false);
  });

  it("decodes wheel up (64) and wheel down (65)", () => {
    expect(parseSgrMouse("\x1b[<64;1;1M")?.wheel).toBe(-1);
    expect(parseSgrMouse("\x1b[<65;1;1M")?.wheel).toBe(1);
    expect(parseSgrMouse("\x1b[<64;1;1M")?.leftClick).toBe(false);
  });

  it("decodes a motion report (bit 32) as motion, not click", () => {
    const event = parseSgrMouse("\x1b[<35;2;2M");
    expect(event?.motion).toBe(true);
    expect(event?.leftClick).toBe(false);
    expect(event?.wheel).toBeNull();
  });
});

/** A recording MouseRegionTarget: `hits` maps a row → index for hit-testing. */
function recordingTarget(hits: Map<number, number>): {
  target: MouseRegionTarget;
  log: string[];
} {
  const log: string[] = [];
  const target: MouseRegionTarget = {
    hitTest: (row) => hits.get(row),
    scrollBy: (delta) => log.push(`scroll:${delta}`),
    hover: (index) => log.push(`hover:${index}`),
    activate: (index) => log.push(`activate:${index}`),
  };
  return { target, log };
}

describe("routeMouse (MouseRegion router)", () => {
  it("routes a wheel notch to scrollBy and reports handled", () => {
    const { target, log } = recordingTarget(new Map());
    const wheel = parseSgrMouse("\x1b[<65;1;1M");
    expect(wheel).not.toBeNull();
    if (wheel === null) return;
    expect(routeMouse(target, wheel)).toBe(true);
    expect(log).toEqual(["scroll:1"]);
  });

  it("hit-tests motion to hover on the item under the pointer", () => {
    const { target, log } = recordingTarget(new Map([[2, 7]]));
    const motion = parseSgrMouse("\x1b[<35;1;3M"); // row 2 (0-based)
    if (motion === null) throw new Error("expected motion event");
    expect(routeMouse(target, motion)).toBe(true);
    expect(log).toEqual(["hover:7"]);
  });

  it("hit-tests a left-click to activate the item under the pointer", () => {
    const { target, log } = recordingTarget(new Map([[1, 4]]));
    const click = parseSgrMouse("\x1b[<0;1;2M"); // row 1 (0-based)
    if (click === null) throw new Error("expected click event");
    expect(routeMouse(target, click)).toBe(true);
    expect(log).toEqual(["activate:4"]);
  });

  it("does nothing when a click lands off the list", () => {
    const { target, log } = recordingTarget(new Map()); // hitTest → undefined
    const click = parseSgrMouse("\x1b[<0;1;9M");
    if (click === null) throw new Error("expected click event");
    expect(routeMouse(target, click)).toBe(false);
    expect(log).toEqual([]);
  });
});

/** A terminal spy recording every escape sequence written to it. */
function terminalSpy(): { terminal: { write(data: string): void }; writes: string[] } {
  const writes: string[] = [];
  return { terminal: { write: (data) => writes.push(data) }, writes };
}

const noopTarget: MouseRegionTarget = {
  hitTest: () => undefined,
  scrollBy: () => {},
  hover: () => {},
  activate: () => {},
};

/** An onTerminalInput registrar whose unsubscribe throws (dispose-safety test). */
const throwingUnsubscribeRegistrar = (): (() => void) => (): void => {
  throw new Error("unsubscribe failed");
};

describe("installBoardMouse lifecycle", () => {
  it("defaults to click-only tracking-on at install and tracking-off at dispose", () => {
    const { terminal, writes } = terminalSpy();
    const handle = installBoardMouse({ terminal, target: noopTarget });
    expect(writes).toEqual([MOUSE_TRACKING_ON_CLICK]);
    // 1003h any-motion is dropped so a touch terminal keeps native scroll + copy.
    expect(MOUSE_TRACKING_ON_CLICK).toContain("1000h");
    expect(MOUSE_TRACKING_ON_CLICK).toContain("1006h");
    expect(MOUSE_TRACKING_ON_CLICK).not.toContain("1003h");
    handle.dispose();
    expect(writes).toEqual([MOUSE_TRACKING_ON_CLICK, MOUSE_TRACKING_OFF_CLICK]);
  });

  it("opt-in clickOnly:false arms any-motion for surfaces that need hover", () => {
    const { terminal, writes } = terminalSpy();
    const handle = installBoardMouse({ terminal, target: noopTarget, clickOnly: false });
    expect(writes).toEqual([MOUSE_TRACKING_ON]);
    expect(MOUSE_TRACKING_ON).toContain("1003h");
    handle.dispose();
    expect(writes).toEqual([MOUSE_TRACKING_ON, MOUSE_TRACKING_OFF]);
  });

  it("registers an onTerminalInput handler that consumes mouse and passes keys", () => {
    const { terminal } = terminalSpy();
    let registered: ((data: string) => TerminalInputDecision | undefined) | undefined;
    const onTerminalInput = (
      handler: (data: string) => TerminalInputDecision | undefined,
    ): (() => void) => {
      registered = handler;
      return () => {};
    };
    installBoardMouse({ terminal, onTerminalInput, target: noopTarget });
    expect(registered).toBeDefined();
    expect(registered?.("\x1b[<65;1;1M")).toEqual({ consume: true }); // mouse → consumed
    expect(registered?.("\x1b[A")).toBeUndefined(); // arrow key → passed through
  });

  it("handle() reports mouse reports as consumed and keys as not", () => {
    const { terminal } = terminalSpy();
    const handle = installBoardMouse({ terminal, target: noopTarget });
    expect(handle.handle("\x1b[<0;1;1M")).toBe(true);
    expect(handle.handle("\x1b[B")).toBe(false);
    handle.dispose();
  });

  it("is idempotent: a double dispose unsubscribes and disables once", () => {
    const { terminal, writes } = terminalSpy();
    let unsubscribes = 0;
    const onTerminalInput = (): (() => void) => () => {
      unsubscribes += 1;
    };
    const handle = installBoardMouse({ terminal, onTerminalInput, target: noopTarget });
    handle.dispose();
    handle.dispose();
    expect(unsubscribes).toBe(1);
    expect(writes.filter((w) => w === MOUSE_TRACKING_OFF_CLICK)).toHaveLength(1);
  });

  it("rolls tracking back off when subscription throws during mount", () => {
    const { terminal, writes } = terminalSpy();
    const boom = new Error("subscribe failed");
    const onTerminalInput = (): (() => void) => {
      throw boom;
    };
    expect(() => installBoardMouse({ terminal, onTerminalInput, target: noopTarget })).toThrow(
      boom,
    );
    // ON was written, then rolled back to OFF — never left on.
    expect(writes).toEqual([MOUSE_TRACKING_ON_CLICK, MOUSE_TRACKING_OFF_CLICK]);
  });

  it("still disables tracking when the unsubscribe throws at dispose", () => {
    const { terminal, writes } = terminalSpy();
    const handle = installBoardMouse({
      terminal,
      onTerminalInput: throwingUnsubscribeRegistrar,
      target: noopTarget,
    });
    expect(() => handle.dispose()).toThrow("unsubscribe failed");
    expect(writes).toContain(MOUSE_TRACKING_OFF_CLICK);
  });

  it("feature-detects a missing terminal and missing onTerminalInput", () => {
    // No terminal, no onTerminalInput: install must not throw and handle still routes.
    const handle = installBoardMouse({ target: noopTarget });
    expect(handle.handle("\x1b[<0;1;1M")).toBe(true);
    expect(() => handle.dispose()).not.toThrow();
  });
});

describe("selectListHitTest", () => {
  it("maps a row to startIndex + row when the list fits", () => {
    expect(selectListHitTest(0, 0, 3, 12)).toBe(0);
    expect(selectListHitTest(2, 0, 3, 12)).toBe(2);
  });

  it("returns undefined for rows past the visible items", () => {
    expect(selectListHitTest(3, 0, 3, 12)).toBeUndefined();
    expect(selectListHitTest(-1, 0, 3, 12)).toBeUndefined();
    expect(selectListHitTest(0, 0, 0, 12)).toBeUndefined();
  });

  it("scrolls the window to keep the selection centered", () => {
    // 20 items, maxVisible 5, selectedIndex 10 → window centered: start = 10 - 2 = 8.
    expect(selectListHitTest(0, 10, 20, 5)).toBe(8);
    expect(selectListHitTest(2, 10, 20, 5)).toBe(10);
    expect(selectListHitTest(4, 10, 20, 5)).toBe(12);
    expect(selectListHitTest(5, 10, 20, 5)).toBeUndefined();
  });

  it("clamps the last page so it stays full", () => {
    // selectedIndex at the end → start clamped to count - maxVisible = 15.
    expect(selectListHitTest(0, 19, 20, 5)).toBe(15);
    expect(selectListHitTest(4, 19, 20, 5)).toBe(19);
  });
});
