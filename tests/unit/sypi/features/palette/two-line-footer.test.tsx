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

it.each([false, true])(
  "keeps a row between two-line results and the footer rule (graphics %s)",
  async (graphics) => {
    const m = await mountFeature(paletteFeature, ["palette"], {
      columns: 100,
      rows: 40,
      graphics,
    });
    unmount = () => m.view.unmount();
    for (let index = 0; index < 30; index += 1)
      m.actions.provide({
        id: `x.${index}`,
        title: `Entry ${index}`,
        subtitle: `Path of entry ${index}`,
        run: () => {},
      });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const lines = m.view.frame().split("\n");
    const rule = lines.findIndex((line) => /─{20}/u.test(line) && !/[╭╰]/u.test(line));
    expect(lines.join("\n")).toContain("Path of entry 0");
    expect(lines[rule - 1]?.replaceAll(/[│\s]/gu, "")).toBe("");
    // The budget still fits: the footer keeps its words inside the card.
    expect(lines[rule + 1]).toContain("@commands");
  },
);
