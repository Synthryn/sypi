/**
 * Mouse input: the product decoder (parseMouse) and the mount bridge
 * (mountSurface), which owns terminal tracking writes and the consume
 * decision. The root-only MouseRegion router (routeMouse) is dead — the
 * product routes through BindingTable.pointer + FocusStack (tui-event /
 * tui-focus) — and the root `selectListHitTest` helper has no twin either:
 * the product ListSurface.hitTest reads the renderer's row map (shell-surface).
 * Both are pruned here with those homes named.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import {
  LIST_SURFACE_MOUSE_OFF,
  LIST_SURFACE_MOUSE_OFF_CLICK,
  LIST_SURFACE_MOUSE_ON,
  LIST_SURFACE_MOUSE_ON_CLICK,
  type ListSurfaceInputRegistrar,
  type ListSurfaceMount,
  mountSurface,
  parseMouse,
  type TerminalInputDecision,
} from "../../../coding-agent/src/core/tui/list-surface-mount.ts";
import { ListSurface, type SurfaceItem } from "../../../coding-agent/src/core/tui/list-surface.ts";

const fg: Fg = (_role, text) => text;

function surface(pointer: "none" | "click" | "full"): ListSurface {
  return new ListSurface({
    id: "board",
    pointer,
    fg,
    density: "dense",
    emptyState: "board: nothing here yet - q/esc close",
  });
}

/** A surface with two dense entries, rendered so its row map is hit-testable. */
function populated(pointer: "none" | "click" | "full" = "full"): ListSurface {
  const s = surface(pointer);
  s.setItems([{ header: "one" }, { header: "two" }] satisfies readonly SurfaceItem[]);
  s.render(60);
  return s;
}

describe("parseMouse", () => {
  it("returns undefined for non-mouse data", () => {
    expect(parseMouse("\x1b[A")).toBeUndefined(); // up arrow
    expect(parseMouse("hello")).toBeUndefined();
    expect(parseMouse("\r")).toBeUndefined();
  });

  it("returns undefined for a malformed report", () => {
    expect(parseMouse("\x1b[<0;5M")).toBeUndefined(); // missing row
    expect(parseMouse("\x1b[<0;5;3X")).toBeUndefined(); // bad suffix
    expect(parseMouse("\x1b[<a;5;3M")).toBeUndefined(); // non-numeric button
  });

  it("rejects non-positive or unsafe wire coordinates", () => {
    expect(parseMouse("\x1b[<0;0;1M")).toBeUndefined();
    expect(parseMouse("\x1b[<0;1;0M")).toBeUndefined();
    expect(parseMouse("\x1b[<0;9007199254740993;1M")).toBeUndefined();
  });

  it("decodes a left-button press with a 0-based row", () => {
    const event = parseMouse("\x1b[<0;5;3M");
    expect(event).toMatchObject({
      row: 2,
      release: false,
      wheel: null,
      motion: false,
      leftClick: true,
    });
  });

  it("decodes a release report (m suffix) as not a left-click", () => {
    const event = parseMouse("\x1b[<0;5;3m");
    expect(event?.release).toBe(true);
    expect(event?.leftClick).toBe(false);
  });

  it("decodes wheel up (64) and wheel down (65)", () => {
    expect(parseMouse("\x1b[<64;1;1M")?.wheel).toBe(-1);
    expect(parseMouse("\x1b[<65;1;1M")?.wheel).toBe(1);
    expect(parseMouse("\x1b[<64;1;1M")?.leftClick).toBe(false);
  });

  it("decodes a motion report (bit 32) as motion, not click", () => {
    const event = parseMouse("\x1b[<35;2;2M");
    expect(event?.motion).toBe(true);
    expect(event?.leftClick).toBe(false);
    expect(event?.wheel).toBeNull();
  });
});

/** A terminal spy recording every escape sequence written to it. */
function terminalSpy(): { terminal: { write(data: string): void }; writes: string[] } {
  const writes: string[] = [];
  return { terminal: { write: (data) => writes.push(data) }, writes };
}

/** A registrar whose unsubscribe throws (dispose-safety test). */
const throwingUnsubscribe: ListSurfaceInputRegistrar = () => () => {
  throw new Error("unsubscribe failed");
};

describe("mountSurface tracking lifecycle", () => {
  it("defaults to click-only tracking-on at mount and tracking-off at dispose", () => {
    const { terminal, writes } = terminalSpy();
    const mount = mountSurface(populated("click"), { terminal });
    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON_CLICK]);
    // 1003h any-motion is dropped so a touch terminal keeps native scroll + copy.
    expect(LIST_SURFACE_MOUSE_ON_CLICK).toContain("1000h");
    expect(LIST_SURFACE_MOUSE_ON_CLICK).toContain("1006h");
    expect(LIST_SURFACE_MOUSE_ON_CLICK).not.toContain("1003h");
    mount.dispose();
    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON_CLICK, LIST_SURFACE_MOUSE_OFF_CLICK]);
  });

  it("arms full reporting for a full-pointer surface, which is what enables hover", () => {
    const { terminal, writes } = terminalSpy();
    const mount = mountSurface(populated("full"), { terminal });
    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON]);
    expect(LIST_SURFACE_MOUSE_ON).toContain("1003h");
    mount.dispose();
    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON, LIST_SURFACE_MOUSE_OFF]);
  });

  it("keeps a `none` layer off the mouse path entirely", () => {
    const { terminal, writes } = terminalSpy();
    const mount = mountSurface(populated("none"), { terminal });
    expect(writes).toEqual([]);
    mount.dispose();
    expect(writes).toEqual([]);
  });
});

describe("mountSurface input bridge", () => {
  it("registers an onTerminalInput handler that consumes mouse and passes keys", () => {
    const { terminal } = terminalSpy();
    let registered: ((data: string) => TerminalInputDecision | undefined) | undefined;
    const onTerminalInput: ListSurfaceInputRegistrar = (handler) => {
      registered = handler;
      return () => {
        registered = undefined;
      };
    };
    const mount = mountSurface(populated(), { terminal, onTerminalInput });
    expect(registered).toBeDefined();
    // click on entry "two" (screen row 1) → consumed by the surface
    expect(registered?.("\x1b[<0;1;2M")).toEqual({ consume: true });
    expect(registered?.("\x1b[A")).toBeUndefined(); // arrow key → passed through
    mount.dispose();
    expect(registered).toBeUndefined();
  });

  it("handle() consumes mouse reports and key intents, passing text through", () => {
    const { terminal } = terminalSpy();
    const mount = mountSurface(populated(), { terminal });
    expect(mount.handle("\x1b[<0;1;2M")).toBe(true); // click on an entry
    expect(mount.handle("\x1b[B")).toBe(true); // key intents apply through the same bridge
    expect(mount.handle("h")).toBe(false); // text passes through
    mount.dispose();
  });

  it("is idempotent: a double dispose unsubscribes and disables once", () => {
    const { terminal, writes } = terminalSpy();
    let unsubscribes = 0;
    const onTerminalInput: ListSurfaceInputRegistrar = () => () => {
      unsubscribes += 1;
    };
    const mount = mountSurface(populated("click"), { terminal, onTerminalInput });
    mount.dispose();
    mount.dispose();
    expect(unsubscribes).toBe(1);
    expect(writes.filter((w) => w === LIST_SURFACE_MOUSE_OFF_CLICK)).toHaveLength(1);
  });

  it("rolls tracking back off when subscription throws during mount", () => {
    const { terminal, writes } = terminalSpy();
    const boom = new Error("subscribe failed");
    const onTerminalInput: ListSurfaceInputRegistrar = () => {
      throw boom;
    };
    expect(() => mountSurface(populated("click"), { terminal, onTerminalInput })).toThrow(boom);
    // ON was written, then rolled back to OFF — never left on.
    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON_CLICK, LIST_SURFACE_MOUSE_OFF_CLICK]);
  });

  it("still disables tracking when the unsubscribe throws at dispose", () => {
    const { terminal, writes } = terminalSpy();
    const mount = mountSurface(populated("click"), {
      terminal,
      onTerminalInput: throwingUnsubscribe,
    });
    expect(() => mount.dispose()).toThrow("unsubscribe failed");
    expect(writes).toContain(LIST_SURFACE_MOUSE_OFF_CLICK);
  });

  it("feature-detects a missing terminal and missing onTerminalInput", () => {
    // No terminal, no onTerminalInput: mount must not throw and handle still routes.
    const mount: ListSurfaceMount = mountSurface(populated());
    expect(mount.handle("\x1b[<0;1;2M")).toBe(true);
    expect(() => mount.dispose()).not.toThrow();
  });
});
