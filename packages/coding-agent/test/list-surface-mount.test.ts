import { describe, expect, it } from "vitest";
import { KEY_DOWN } from "../src/core/tui/list-surface-event.ts";
import {
  LIST_SURFACE_MOUSE_ON_CLICK,
  LIST_SURFACE_MOUSE_OFF,
  LIST_SURFACE_MOUSE_ON,
  mountSurface,
} from "../src/core/tui/list-surface-mount.ts";
import { ListSurface } from "../src/core/tui/list-surface.ts";

const fg = (role: string, text: string): string => `<${role}>${text}</${role}>`;

function surface(): ListSurface {
  const result = new ListSurface({
    id: "picker",
    pointer: "full",
    fg,
    emptyState: "empty",
    density: "dense",
    showLegend: false,
  });
  result.setItems([
    { header: { foreground: "accent", content: ["first"] } },
    { header: "second" },
  ]);
  return result;
}

describe("package list-surface mount", () => {
  it("routes keyboard and mouse through one surface while preserving themed rendering", () => {
    const target = surface();
    const mount = mountSurface(target);
    expect(mount.component.render(40).join("\n")).toContain("<accent>");
    expect(mount.handle(KEY_DOWN)).toBe(true);
    expect(target.cursor.index).toBe(1);
    expect(mount.handle("\x1b[<32;1;1M")).toBe(true);
    expect(target.cursor.index).toBe(0);
  });

  it("tracks and consumes only mouse reports while mounted", () => {
    const target = surface();
    const writes: string[] = [];
    let input: ((data: string) => { readonly consume?: boolean } | undefined) | undefined;
    const mount = mountSurface(target, {
      terminal: { write: (data: string): void => void writes.push(data) },
      onTerminalInput: (handler) => {
        input = handler;
        return (): void => {
          input = undefined;
        };
      },
    });
    target.render(40);

    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON]);
    expect(input?.("\x1b[<0;1;2M")).toEqual({ consume: true });
    expect(target.cursor.index).toBe(1);
    expect(input?.(KEY_DOWN)).toBeUndefined();
    mount.dispose();
    expect(input).toBeUndefined();
    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON, LIST_SURFACE_MOUSE_OFF]);
  });

  it("keeps motion off for a click-only surface", () => {
    const writes: string[] = [];
    const clickOnly = new ListSurface({
      id: "touch-picker",
      pointer: "click",
      fg,
      emptyState: "empty",
      showLegend: false,
    });
    clickOnly.setItems([{ header: "one" }, { header: "two" }]);
    const mount = mountSurface(clickOnly, {
      terminal: { write: (data: string): void => void writes.push(data) },
    });
    clickOnly.render(40);

    expect(writes).toEqual([LIST_SURFACE_MOUSE_ON_CLICK]);
    expect(writes.join("")).not.toContain("1003h");
    expect(mount.handle("\x1b[<32;1;4M")).toBe(false);
    expect(mount.handle("\x1b[<0;1;4M")).toBe(true);
    expect(clickOnly.cursor.index).toBe(1);
  });
});
