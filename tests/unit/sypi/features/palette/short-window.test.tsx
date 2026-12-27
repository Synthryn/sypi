import { describe, expect, it } from "vitest";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import { mountFeature } from "../testing.tsx";

describe("palette in a short window", () => {
  it("shows at least 8 commands at 80x24, each with its key and slash command", async () => {
    const m = await mountFeature(paletteFeature, ["palette"], { columns: 80, rows: 24 });
    for (let n = 1; n <= 12; n += 1) {
      m.actions.register({
        id: `test.command${String(n)}`,
        title: `Command ${String(n)}.`,
        keys: ["ctrl+f"],
        slash: [`c${String(n)}`],
        run: () => undefined,
      });
    }
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const rows = m.view.frame().match(/Command \d+\./gu) ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(m.view.frame()).toMatch(/Ctrl\+F\s+\/c1|\/c1\s+Ctrl\+F/u);
    await m.view.unmount();
  });
});
