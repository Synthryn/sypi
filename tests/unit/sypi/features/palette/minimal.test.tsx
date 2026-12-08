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

async function opened(mode: "full" | "minimal") {
  const m = await mountFeature(paletteFeature, ["palette"], {
    settings: { ui: { mode } },
    columns: 140,
    rows: 30,
  });
  unmount = () => m.view.unmount();
  await m.actions.run(PALETTE_OPEN);
  await m.settle();
  return m;
}

describe("command palette in the minimal interface", () => {
  it("fills the width and height with a bordered panel", async () => {
    const m = await opened("minimal");
    const rows = m.view.frame().split("\n");
    const title = rows.find((line) => line.includes("Command palette")) ?? "";
    expect(title.lastIndexOf("\u2715")).toBeGreaterThan(130);
    const left = rows.filter((line) => /^[│┃]/u.test(line)).length;
    expect(left).toBeGreaterThan(20);
  });

  it("Full keeps the centred card", async () => {
    const m = await opened("full");
    const title =
      m.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Command palette")) ?? "";
    expect(title.lastIndexOf("\u2715")).toBeLessThan(120);
  });
});
