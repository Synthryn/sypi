import { afterEach, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

it("gives a short window's rows to the results, not to the title and field", async () => {
  const m = await mountFeature(paletteFeature, ["palette"], { columns: 60, rows: 14 });
  unmount = () => m.view.unmount();
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    m.actions.provide({ id: `x.${n}`, title: `Command ${n}`, run: () => {} });
  }
  await m.actions.run(PALETTE_OPEN);
  await m.settle();
  expect(m.view.frame()).toContain("Command 3");
});
