/**
 * Mouse input: the decoder (parseMouse) and the mount bridge (mountSurface),
 * which owns terminal tracking writes and the consume decision.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import type { CancelGesture } from "../../src/cancel-resolver.ts";
import type { PointerIntent, RenderContext } from "../../src/pointer-regions.ts";
import {
  type Component,
  POINTER_TRACKING_CLICK,
  POINTER_TRACKING_FULL,
  TUI,
} from "../../src/tui.ts";
import { RecordingTerminal } from "../recording-terminal.ts";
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

  it("keeps horizontal trackpad gestures out of vertical navigation", () => {
    for (const button of [66, 67]) {
      expect(parseMouse(`\x1b[<${button};1;1M`)).toMatchObject({
        wheel: null,
        motion: false,
        leftClick: false,
      });
    }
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
    // ON was written, then rolled back to OFF. It was never left on.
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

class HoverSurface implements Component {
  readonly intents: PointerIntent[] = [];
  readonly pointerPolicy = "full" as const;

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "hover-surface",
      column: 0,
      row: 0,
      width,
      height: 1,
      handlePointer: (intent) => this.intents.push(intent),
    });
    return ["hover surface"];
  }

  invalidate(): void {}
}

class MovingDragSurface implements Component {
  readonly intents: PointerIntent[] = [];
  readonly pointerPolicy = "full" as const;
  private row = 0;

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "moving-drag-surface",
      column: 0,
      row: this.row,
      width,
      height: 1,
      supportsDrag: true,
      handlePointer: (intent) => {
        this.intents.push(intent);
        if (intent.kind === "activate") this.row = 1;
      },
    });
    return ["drag surface", "drag surface"];
  }

  invalidate(): void {}
}

class RenamedDragSurface implements Component {
  readonly intents: PointerIntent[] = [];
  readonly pointerPolicy = "full" as const;
  private revision = 0;

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: `renamed-drag-${this.revision}`,
      captureKey: "renamed-drag",
      column: 0,
      row: 0,
      width,
      height: 1,
      supportsDrag: true,
      handlePointer: (intent) => {
        this.intents.push(intent);
        if (intent.kind === "activate") this.revision += 1;
      },
    });
    return ["renamed drag"];
  }

  invalidate(): void {}
}

class VanishingDragSurface implements Component {
  readonly intents: PointerIntent[] = [];
  readonly pointerPolicy = "click-only" as const;
  private visible = true;

  render(width: number, context?: RenderContext): string[] {
    if (this.visible) {
      context?.publish({
        id: "vanishing-drag-surface",
        column: 0,
        row: 0,
        width,
        height: 1,
        supportsDrag: true,
        handlePointer: (intent) => {
          this.intents.push(intent);
          if (intent.kind === "activate") this.visible = false;
        },
      });
    }
    return ["drag surface"];
  }

  invalidate(): void {}
}

class ScrollHoverSurface implements Component {
  readonly intents: Array<{ kind: PointerIntent["kind"]; item: number | undefined }> = [];
  readonly pointerPolicy = "full" as const;
  private item = 0;

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "scroll-hover-surface",
      column: 0,
      row: 0,
      width,
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "scroll") this.item += 1;
        this.intents.push({ kind: intent.kind, item: this.item });
      },
    });
    return [`item ${this.item}`];
  }

  invalidate(): void {}
}

class KeyboardOnlyOverlay implements Component {
  readonly pointerPolicy = "none" as const;

  render(): string[] {
    return ["lower overlay"];
  }

  invalidate(): void {}
}

class CancelableOverlay implements Component {
  readonly pointerPolicy = "click-only" as const;
  dismissed = 0;
  readonly cancelClaim = {
    rung: "focused-layer" as const,
    isActive: (): boolean => true,
    settle: (_gesture: CancelGesture): void => {
      this.dismissed += 1;
    },
  };

  render(width: number, context?: RenderContext): string[] {
    context?.publish({
      id: "overlay-action",
      column: 0,
      row: 0,
      width: Math.min(4, width),
      height: 1,
      handlePointer: (): void => {},
    });
    return ["open", "overlay background"];
  }

  invalidate(): void {}
}

describe("TUI pointer routing", () => {
  it("rebinds an active drag to the republished region after layout moves", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const dragSurface = new MovingDragSurface();
    tui.addChild(dragSurface);
    tui.setFocus(dragSurface);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<0;1;1M");
    await tui.waitForRenderForTest();
    terminal.sendInput("\x1b[<32;1;2M");

    expect(dragSurface.intents).toEqual([
      { kind: "activate", column: 0, row: 0 },
      { kind: "drag", phase: "move", column: 0, row: 0 },
    ]);
    tui.stop();
  });

  it("suspends a drag across resize and rebinds it to the resized frame", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const dragSurface = new MovingDragSurface();
    tui.addChild(dragSurface);
    tui.setFocus(dragSurface);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<0;1;1M");
    terminal.resize(30, 10);
    terminal.sendInput("\x1b[<32;1;2M");
    await tui.waitForRenderForTest();
    terminal.sendInput("\x1b[<32;1;2M");
    terminal.sendInput("\x1b[<0;1;2m");

    expect(dragSurface.intents).toEqual([
      { kind: "activate", column: 0, row: 0 },
      { kind: "drag", phase: "move", column: 0, row: 0 },
      { kind: "drag", phase: "end", column: 0, row: 0 },
    ]);
    tui.stop();
  });

  it("drops a drag capture when its region vanishes on the next frame", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const dragSurface = new VanishingDragSurface();
    tui.addChild(dragSurface);
    tui.setFocus(dragSurface);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<0;1;1M");
    await tui.waitForRenderForTest();
    terminal.sendInput("\x1b[<32;1;1M");
    terminal.sendInput("\x1b[<0;1;1m");

    expect(dragSurface.intents).toEqual([{ kind: "activate", column: 0, row: 0 }]);
    expect(terminal.writes[terminal.writes.length - 1]).toBe(POINTER_TRACKING_CLICK);
    tui.stop();
  });

  it("refreshes hover after scrolling replaces the item under a stationary cell", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const scrollSurface = new ScrollHoverSurface();
    tui.addChild(scrollSurface);
    tui.setFocus(scrollSurface);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<32;1;1M");
    terminal.sendInput("\x1b[<64;1;1M");
    await tui.waitForRenderForTest();
    terminal.sendInput("\x1b[<32;1;1M");

    expect(scrollSurface.intents).toEqual([
      { kind: "hover", item: 0 },
      { kind: "scroll", item: 1 },
      { kind: "hover", item: 1 },
    ]);
    tui.stop();
  });

  it("delivers hover when the pointer moves within one wide region", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const hoverSurface = new HoverSurface();
    tui.addChild(hoverSurface);
    tui.setFocus(hoverSurface);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<32;1;1M");
    terminal.sendInput("\x1b[<32;3;1M");
    terminal.sendInput("\x1b[<32;3;1M");

    expect(hoverSurface.intents).toEqual([
      { kind: "hover", column: 0, row: 0 },
      { kind: "hover", column: 2, row: 0 },
    ]);
    tui.stop();
  });

  it("rebinds a drag with its stable capture key when its diagnostic id changes", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const renamedSurface = new RenamedDragSurface();
    tui.addChild(renamedSurface);
    tui.setFocus(renamedSurface);
    tui.start();
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<0;1;1M");
    await tui.waitForRenderForTest();
    terminal.sendInput("\x1b[<32;2;1M");
    terminal.sendInput("\x1b[<0;2;1m");

    expect(renamedSurface.intents).toEqual([
      { kind: "activate", column: 0, row: 0 },
      { kind: "drag", phase: "move", column: 1, row: 0 },
      { kind: "drag", phase: "end", column: 1, row: 0 },
    ]);
    tui.stop();
  });

  it("uses the focused overlay cancel claim for clicks outside its actions", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const lower = new KeyboardOnlyOverlay();
    const overlay = new CancelableOverlay();
    tui.addChild(lower);
    tui.setFocus(lower);
    tui.start();
    tui.showOverlay(lower, { row: 0, col: 0, width: 20 });
    const handle = tui.showOverlay(overlay, { row: 0, col: 0, width: 20 });
    await tui.waitForRenderForTest();

    terminal.sendInput("\x1b[<0;10;2M");
    expect(overlay.dismissed).toBe(0);
    terminal.sendInput("\x1b[<0;10;3M");

    expect(overlay.dismissed).toBe(1);
    expect(handle.isFocused()).toBe(true);
    handle.hide();
    tui.stop();
  });

  it("keeps the visual-front overlay pointer policy when focus is lower", async () => {
    const terminal = new RecordingTerminal(20, 8);
    const tui = new TUI(terminal);
    const lower = new KeyboardOnlyOverlay();
    const upper = new HoverSurface();
    tui.start();
    const lowerHandle = tui.showOverlay(lower, { row: 0, col: 0, width: 20 });
    tui.showOverlay(upper, { row: 0, col: 0, width: 20 });
    tui.setFocus(lower);
    await tui.waitForRenderForTest();

    expect(terminal.writes).toContain(POINTER_TRACKING_FULL);

    terminal.sendInput("\x1b[<32;1;1M");

    expect(upper.intents).toEqual([{ kind: "hover", column: 0, row: 0 }]);
    lowerHandle.hide();
    tui.stop();
  });
});
