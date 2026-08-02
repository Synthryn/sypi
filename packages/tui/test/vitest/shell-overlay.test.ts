/**
 * The layer host. What the terminal is asked to report follows from the owning
 * layer's pointer policy, so keeping mouse off the inline transcript is a
 * property of the stack rather than a rule every surface has to remember.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import type { PointerPolicy } from "../../../coding-agent/src/core/tui/list-surface-focus.ts";
import { MOUSE_TRACKING_OFF, MOUSE_TRACKING_ON } from "../../../../core/tui/mouse.ts";
import { inertSurface, mountSurface, surfaceComponent } from "../../../../core/tui/shell/mount.ts";
import { ShellHost } from "../../../../core/tui/shell/overlay.ts";
import { ListSurface } from "../../../../core/tui/shell/surface.ts";

const fg: Fg = (_role, text) => text;

function surface(id: string, pointer: PointerPolicy): ListSurface {
  const s = new ListSurface({
    id,
    pointer,
    fg,
    density: "dense",
    emptyState: `${id}: nothing here yet - q/esc close`,
  });
  s.setItems([{ header: "one" }, { header: "two" }]);
  return s;
}

function recorder(): { writes: string[]; terminal: { write: (data: string) => void } } {
  const writes: string[] = [];
  return { writes, terminal: { write: (data: string): void => void writes.push(data) } };
}

describe("core/tui/shell host tracking", () => {
  it("asks the terminal for nothing while only the transcript is mounted", () => {
    const { writes, terminal } = recorder();
    const host = new ShellHost({ base: surface("transcript", "none"), terminal });
    expect(host.trackingMode).toBe("off");
    expect(writes).toEqual([]);
  });

  it("arms full reporting for a full-height overlay and disarms it on unmount", () => {
    const { writes, terminal } = recorder();
    const host = new ShellHost({ base: surface("transcript", "none"), terminal });
    const unmount = host.mount(surface("overlay", "full"));
    expect(host.trackingMode).toBe("full");
    expect(writes).toEqual([MOUSE_TRACKING_ON]);
    unmount();
    expect(host.trackingMode).toBe("off");
    expect(writes).toEqual([MOUSE_TRACKING_ON, MOUSE_TRACKING_OFF]);
  });

  it("arms click-only reporting for a centered board, never any-motion", () => {
    const { writes, terminal } = recorder();
    const host = new ShellHost({ base: surface("transcript", "none"), terminal });
    host.mount(surface("board", "click"));
    expect(host.trackingMode).toBe("click");
    // Any-motion swallows a touch terminal's own gestures, so it is not asked for.
    expect(writes.join("")).not.toContain("1003h");
  });

  it("follows the owner as layers stack and unwind", () => {
    const host = new ShellHost({ base: surface("transcript", "none") });
    const closeBoard = host.mount(surface("board", "click"));
    const closeOverlay = host.mount(surface("overlay", "full"));
    expect(host.trackingMode).toBe("full");
    closeOverlay();
    expect(host.trackingMode).toBe("click");
    closeBoard();
    expect(host.trackingMode).toBe("off");
  });

  it("takes the layers a closing surface opened down with it", () => {
    const host = new ShellHost({ base: surface("transcript", "none") });
    const closeBoard = host.mount(surface("board", "click"));
    host.mount(surface("overlay", "full"));
    expect(host.depth).toBe(3);
    closeBoard();
    expect(host.depth).toBe(1);
    expect(host.trackingMode).toBe("off");
  });

  it("unmounts idempotently, so a double dispose is harmless", () => {
    const { writes, terminal } = recorder();
    const host = new ShellHost({ base: surface("transcript", "none"), terminal });
    const unmount = host.mount(surface("overlay", "full"));
    unmount();
    unmount();
    expect(writes).toEqual([MOUSE_TRACKING_ON, MOUSE_TRACKING_OFF]);
  });

  it("turns tracking off on dispose even with surfaces still mounted", () => {
    const { writes, terminal } = recorder();
    const host = new ShellHost({ base: surface("transcript", "none"), terminal });
    host.mount(surface("overlay", "full"));
    host.dispose();
    host.dispose();
    expect(writes.at(-1)).toBe(MOUSE_TRACKING_OFF);
  });

  it("works without a terminal to write to rather than throwing", () => {
    const host = new ShellHost({ base: surface("transcript", "none") });
    expect(() => host.mount(surface("overlay", "full"))()).not.toThrow();
  });
});

describe("core/tui/shell mount", () => {
  it("claims mouse reports off the raw stream and leaves keys alone", () => {
    const { writes, terminal } = recorder();
    let handler: ((data: string) => { consume?: boolean } | undefined) | undefined;
    const mount = mountSurface(surface("overlay", "full"), {
      terminal,
      onTerminalInput: (fn) => {
        handler = fn;
        return (): void => {
          handler = undefined;
        };
      },
    });
    expect(writes).toEqual([MOUSE_TRACKING_ON]);
    expect(handler?.("\x1b[<0;1;1M")).toEqual({ consume: true });
    expect(handler?.("\x1b[<0;1M")).toBeUndefined();
    expect(handler?.("j")).toBeUndefined();
    mount.dispose();
    expect(handler).toBeUndefined();
    expect(writes.at(-1)).toBe(MOUSE_TRACKING_OFF);
  });

  it("rolls tracking back when subscribing throws, never leaving it armed", () => {
    const { writes, terminal } = recorder();
    expect(() =>
      mountSurface(surface("overlay", "full"), {
        terminal,
        onTerminalInput: () => {
          throw new Error("host refused the subscription");
        },
      }),
    ).toThrow("host refused the subscription");
    expect(writes).toEqual([MOUSE_TRACKING_ON, MOUSE_TRACKING_OFF]);
  });

  it("stops routing once disposed", () => {
    const s = surface("overlay", "full");
    const mount = mountSurface(s);
    expect(mount.handle("\x1b[<0;1;1M")).toBe(true);
    mount.dispose();
    expect(mount.handle("\x1b[<0;1;1M")).toBe(false);
  });

  it("keeps a stand-in transcript off the mouse path when nothing is mounted", () => {
    const inert = inertSurface("transcript", "none");
    expect(inert.layer.pointer).toBe("none");
    expect(inert.render(40)).toEqual([]);
  });
});

describe("core/tui/shell surface component", () => {
  it("rebuilds when the surface's state changes, and reuses the cache when it does not", () => {
    const s = surface("board", "full");
    const component = surfaceComponent(s);
    const first = component.render(40);
    expect(component.render(40)).toBe(first);
    s.cursor.move(1, "key");
    expect(component.render(40)).not.toBe(first);
  });

  it("declares the surface behind it so a mount can find it", () => {
    const s = surface("board", "full");
    expect(surfaceComponent(s).surface).toBe(s);
  });
});
