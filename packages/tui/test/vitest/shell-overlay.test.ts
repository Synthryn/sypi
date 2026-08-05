/**
 * The mount bridge and its surface component. The root ShellHost (layer
 * tracking mode per stacked overlay) is dead — the product answers "who owns
 * input" with FocusStack + ListSurface.layer (tui-focus / shell-surface) and
 * arms tracking per mounted surface (mountSurface) — so that host describe and
 * the root-only `inertSurface` stand-in are pruned here.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import type { PointerPolicy } from "../../../coding-agent/src/core/tui/list-surface-focus.ts";
import {
  LIST_SURFACE_MOUSE_OFF,
  LIST_SURFACE_MOUSE_ON,
  mountSurface,
  surfaceComponent,
} from "../../../coding-agent/src/core/tui/list-surface-mount.ts";
import { ListSurface } from "../../../coding-agent/src/core/tui/list-surface.ts";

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

describe("core/tui shell mount", () => {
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
    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON]);
    expect(handler?.("\x1b[<0;1;1M")).toEqual({ consume: true });
    expect(handler?.("\x1b[<0;1M")).toBeUndefined();
    expect(handler?.("j")).toBeUndefined();
    mount.dispose();
    expect(handler).toBeUndefined();
    expect(writes.at(-1)).toBe(LIST_SURFACE_MOUSE_OFF);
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
    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON, LIST_SURFACE_MOUSE_OFF]);
  });

  it("stops routing once disposed", () => {
    const s = surface("overlay", "full");
    const mount = mountSurface(s);
    expect(mount.handle("\x1b[<0;1;1M")).toBe(true);
    mount.dispose();
    expect(mount.handle("\x1b[<0;1;1M")).toBe(false);
  });
});

describe("core/tui shell surface component", () => {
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
