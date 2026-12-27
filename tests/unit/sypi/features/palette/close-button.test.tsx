import { describe, expect, it } from "vitest";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { mountFeature } from "../testing.tsx";

describe("palette close button", () => {
  it.each([
    [40, 20],
    [100, 30],
  ])("is inside a %ix%i screen and closes the palette on a press", async (columns, rows) => {
    const m = await mountFeature(paletteFeature, ["palette"], { columns, rows });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const close = m.view.getByRole("button", { name: "Close" });
    expect(close.row).toBeGreaterThanOrEqual(0);
    expect(close.row).toBeLessThan(rows);
    expect(close.column).toBeGreaterThanOrEqual(0);
    expect(close.column).toBeLessThan(columns);
    await m.view.user.press(close);
    await m.settle();
    expect(m.view.queryByRole("button", { name: "Close" })).toBeNull();
    await m.view.unmount();
  });
});
