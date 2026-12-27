import { afterEach, describe, expect, it } from "vitest";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { mountFeature } from "../testing.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

/** A palette with more commands than fit, so every row of the card is taken. */
async function openFull(columns: number, rows: number, touch: boolean) {
  const focused: true[] = [];
  const m = await mountFeature(paletteFeature, ["palette"], {
    columns,
    rows,
    settings: { ui: { touch } },
    before({ actions }) {
      actions.register({
        id: "composer.focus",
        title: "focus",
        palette: false,
        run: () => void focused.push(true),
      });
      for (let index = 0; index < 30; index++) {
        actions.register({ id: `filler.${index}`, title: `Filler ${index}`, run: () => undefined });
      }
    },
  });
  unmount = () => m.view.unmount();
  await m.actions.run(PALETTE_OPEN);
  await m.settle();
  return { ...m, focused };
}

describe("palette close button", () => {
  it.each([
    [40, 20, false],
    [100, 30, false],
    [100, 30, true],
  ])(
    "leaves the whole %ix%i card on screen (touch %s) and closes on a press",
    async (columns, rows, touch) => {
      const m = await openFull(columns, rows, touch);
      // The last hint row and the card's bottom edge under it.
      const lines = m.view.frame().split("\n");
      const bottom = lines.findIndex(
        (line) =>
          line.includes("╰") &&
          !line.includes("╰──╯") &&
          line.trimEnd().endsWith("╯") &&
          !line.includes("│"),
      );
      expect(bottom).toBeGreaterThan(0);
      expect(lines[bottom - 1]).toContain("@messages");
      const close = m.view.getByRole("button", { name: "Close" });
      expect(close.row).toBeGreaterThanOrEqual(0);
      expect(close.row).toBeLessThan(rows);
      expect(close.column).toBeGreaterThanOrEqual(0);
      expect(close.column).toBeLessThan(columns);
      const before = m.focused.length;
      await m.view.user.press(close);
      await m.settle();
      expect(m.view.queryByRole("button", { name: "Close" })).toBeNull();
      expect(m.focused.length).toBeGreaterThan(before);
    },
  );
});
