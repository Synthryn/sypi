import { afterEach, describe, expect, it } from "vitest";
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

describe("the palette's footer rule", () => {
  it.each([
    [100, "full"],
    [50, "full"],
    [100, "minimal"],
  ])("ends at the card's edges at %i columns in %s mode", async (columns, mode) => {
    const m = await mountFeature(paletteFeature, ["palette"], {
      columns,
      rows: 30,
      settings: { ui: { mode } },
    });
    unmount = () => m.view.unmount();
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const lines = m.view.frame().split("\n");
    const top = lines.find((line) => line.includes("╭")) ?? "";
    const rule = lines.find((line) => /─{20}/u.test(line) && !/[╭╰]/u.test(line)) ?? "";
    expect(rule.search(/─/u)).toBe(top.indexOf("╭"));
    expect(rule.lastIndexOf("─")).toBe(top.lastIndexOf("╮"));
  });
});
