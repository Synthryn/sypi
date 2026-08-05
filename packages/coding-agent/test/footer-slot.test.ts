import { describe, expect, it } from "vitest";
import { FooterSlot, type FooterSlotHost } from "../src/core/tui/footer-slot.ts";

interface Footer {
  readonly name: string;
  disposed: boolean;
  dispose(): void;
}

function footer(name: string): Footer {
  return {
    name,
    disposed: false,
    dispose() {
      this.disposed = true;
    },
  };
}

function host(): FooterSlotHost<Footer> & { mounted: Footer[]; renders: number } {
  const mounted: Footer[] = [];
  return {
    mounted,
    renders: 0,
    addChild(component) {
      mounted.push(component);
    },
    removeChild(component) {
      const at = mounted.indexOf(component);
      if (at >= 0) mounted.splice(at, 1);
    },
    requestRender() {
      this.renders += 1;
    },
  };
}

describe("footer slot", () => {
  it("restores the statusline when an extension clears its footer", () => {
    const ui = host();
    const slot = new FooterSlot<Footer>(ui);
    const statusline = footer("statusline");
    const custom = footer("custom");

    // The core statusline claims the row first every session.
    slot.set(() => statusline);
    slot.set(() => custom);
    expect(slot.current).toBe(custom);
    expect(ui.mounted).toEqual([custom]);
    expect(statusline.disposed).toBe(true);

    slot.set(undefined);
    expect(slot.current).toBe(statusline);
    expect(ui.mounted).toEqual([statusline]);
    expect(custom.disposed).toBe(true);
  });

  it("keeps the fallback across repeated clears", () => {
    const ui = host();
    const slot = new FooterSlot<Footer>(ui);
    const statusline = footer("statusline");

    slot.set(() => statusline);
    slot.set(() => footer("custom"));
    slot.set(undefined);
    slot.set(() => footer("other"));
    slot.set(undefined);

    expect(slot.current).toBe(statusline);
    expect(ui.mounted).toEqual([statusline]);
  });

  it("empties the row when nothing has claimed it yet", () => {
    const ui = host();
    const slot = new FooterSlot<Footer>(ui);

    slot.set(undefined);
    expect(slot.current).toBeUndefined();
    expect(slot.hasFallback).toBe(false);
    expect(ui.mounted).toEqual([]);
  });

  it("forgets the fallback on reset so the next session's statusline wins", () => {
    const ui = host();
    const slot = new FooterSlot<Footer>(ui);
    const stale = footer("statusline-old");

    slot.set(() => stale);
    slot.reset();
    expect(slot.current).toBeUndefined();
    expect(slot.hasFallback).toBe(false);
    expect(stale.disposed).toBe(true);
    expect(ui.mounted).toEqual([]);

    const fresh = footer("statusline-new");
    slot.set(() => fresh);
    slot.set(() => footer("custom"));
    slot.set(undefined);
    expect(slot.current).toBe(fresh);
  });

  it("repaints on every change", () => {
    const ui = host();
    const slot = new FooterSlot<Footer>(ui);

    slot.set(() => footer("statusline"));
    slot.set(undefined);
    slot.reset();
    expect(ui.renders).toBe(3);
  });
});
