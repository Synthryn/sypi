import { afterEach, describe, expect, it } from "vitest";
import { PALETTE_OPEN, paletteFeature } from "../../../../apps/sypi/src/features/palette/index.tsx";
import { toggleScopeQuery } from "../../../../apps/sypi/src/features/palette/scopes.ts";
import { mountFeature } from "../features/testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

function cardBounds(frame: string): { readonly top: number; readonly bottom: number } {
  const lines = frame.split("\n");
  return {
    // The title opens the card and the scope hint closes it; the fill between has no drawn edge on cells.
    top: lines.findIndex((line) => line.includes("Command palette")),
    bottom: lines.findLastIndex((line) => line.includes("Narrow with")),
  };
}

describe("Command Palette @scope filter chips", () => {
  it("toggles and switches scope prefixes while keeping search terms", () => {
    const words = ["@commands", "@sessions", "@settings", "@profiles", "@messages"];
    expect(toggleScopeQuery("", "@sessions", words)).toBe("@sessions ");
    expect(toggleScopeQuery("@sessions ", "@sessions", words)).toBe("");
    expect(toggleScopeQuery("@sessions parser", "@sessions", words)).toBe("parser");
    expect(toggleScopeQuery("@sessions parser", "@commands", words)).toBe("@commands parser");
    expect(toggleScopeQuery("theme", "@settings", words)).toBe("@settings theme");
  });

  it("filters the list to one scope when the query starts with its @word", async () => {
    const m = await mountFeature(paletteFeature, ["palette"], { columns: 120, rows: 30 });
    unmount = () => m.view.unmount();
    m.actions.register({ id: "demo.action", title: "Alpha command", run: () => undefined });
    m.emit({ type: "session.opened", sessionId: "s1", seq: 1, title: "Beta session" });

    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Alpha command");
    expect(m.view.frame()).toContain("Beta session");

    await m.view.user.keyboard("@sessions ");
    await m.settle();
    expect(m.view.frame()).toContain("Beta session");
    expect(m.view.frame()).not.toContain("Alpha command");
  });

  it("keeps the @scope footer to one line that fits at 45x60, 50x30 and 120x40", async () => {
    for (const size of [
      { columns: 45, rows: 60 },
      { columns: 50, rows: 30 },
      { columns: 120, rows: 40 },
    ]) {
      const m = await mountFeature(paletteFeature, ["palette"], size);
      unmount = () => m.view.unmount();
      await m.actions.run(PALETTE_OPEN);
      await m.settle();
      const frame = m.view.frame();
      const footer = frame.split("\n").filter((line) => line.includes("Narrow with"));
      expect(footer, `one footer line at ${size.columns}x${size.rows}`).toHaveLength(1);
      const lines = frame.split("\n");
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(size.columns);
      }
      await m.view.unmount();
      unmount = undefined;
    }
  });

  it("keeps fixed desktop dialog height while filtering down to EmptyState", async () => {
    const m = await mountFeature(paletteFeature, ["palette"], { columns: 120, rows: 30 });
    unmount = () => m.view.unmount();
    for (let i = 0; i < 20; i += 1) {
      m.actions.register({
        id: `demo.cmd${i}`,
        title: `Sample command ${i}`,
        run: () => undefined,
      });
    }
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const initial = cardBounds(m.view.frame());
    expect(initial.top).toBeGreaterThan(0);

    await m.view.user.keyboard("zzzz-no-such-command");
    await m.settle();
    expect(m.view.frame()).toContain("No matches");
    expect(cardBounds(m.view.frame())).toEqual(initial);
  });
});
