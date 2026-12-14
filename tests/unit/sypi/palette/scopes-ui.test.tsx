import { afterEach, describe, expect, it } from "vitest";
import { PALETTE_OPEN, paletteFeature } from "../../../../apps/sypi/src/features/palette/index.tsx";
import { toggleScopeQuery } from "../../../../apps/sypi/src/features/palette/sheet.tsx";
import { mountFeature } from "../features/testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

function cardBounds(frame: string): { readonly top: number; readonly bottom: number } {
  const lines = frame.split("\n");
  return {
    top: lines.findIndex((line) => line.includes("▄")),
    bottom: lines.findLastIndex((line) => line.includes("▀")),
  };
}

describe("Command Palette @scope filter chips (R3-016 & R5a)", () => {
  it("toggles and switches scope prefixes while keeping search terms", () => {
    const words = ["@commands", "@sessions", "@settings", "@profiles", "@messages"];
    expect(toggleScopeQuery("", "@sessions", words)).toBe("@sessions ");
    expect(toggleScopeQuery("@sessions ", "@sessions", words)).toBe("");
    expect(toggleScopeQuery("@sessions parser", "@sessions", words)).toBe("parser");
    expect(toggleScopeQuery("@sessions parser", "@commands", words)).toBe("@commands parser");
    expect(toggleScopeQuery("theme", "@settings", words)).toBe("@settings theme");
  });

  it("renders clickable @scope buttons that filter the list and toggle back off", async () => {
    const m = await mountFeature(paletteFeature, ["palette"], { columns: 120, rows: 30 });
    unmount = () => m.view.unmount();
    m.actions.register({ id: "demo.action", title: "Alpha command", run: () => undefined });
    m.emit({ type: "session.opened", sessionId: "s1", seq: 1, title: "Beta session" });

    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("Alpha command");
    expect(m.view.frame()).toContain("Beta session");

    const sessionsChip = m.view.getByRole("button", { name: "@sessions", selected: false });
    await m.view.user.press(sessionsChip);
    await m.settle();
    expect(m.view.frame()).toContain("Beta session");
    expect(m.view.frame()).not.toContain("Alpha command");
    expect(m.view.getByRole("button", { name: "@sessions", selected: true })).toBeTruthy();

    // Clicking the active scope chip again clears the scope filter.
    await m.view.user.press(m.view.getByRole("button", { name: "@sessions", selected: true }));
    await m.settle();
    expect(m.view.frame()).toContain("Alpha command");
    expect(m.view.getByRole("button", { name: "@sessions", selected: false })).toBeTruthy();
  });

  it("wraps all five @scope buttons cleanly at 45x60 and 50x30 with zero right-edge clipping", async () => {
    for (const size of [
      { columns: 45, rows: 60 },
      { columns: 50, rows: 30 },
    ]) {
      const m = await mountFeature(paletteFeature, ["palette"], size);
      unmount = () => m.view.unmount();
      await m.actions.run(PALETTE_OPEN);
      await m.settle();
      const frame = m.view.frame();
      for (const word of ["@commands", "@sessions", "@settings", "@profiles", "@messages"]) {
        expect(frame, `${word} at ${size.columns}x${size.rows}`).toContain(word);
        expect(m.view.getByRole("button", { name: word })).toBeTruthy();
      }
      for (const line of frame.split("\n")) {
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
