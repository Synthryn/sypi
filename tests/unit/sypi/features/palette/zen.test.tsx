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

async function opened(mode: "full" | "zen") {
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

describe("command palette in the zen interface", () => {
  it("fills the width and height as a titled screen with a hint line", async () => {
    const m = await opened("zen");
    const rows = m.view.frame().split("\n");
    const title = rows.find((line) => line.includes("Command palette")) ?? "";
    expect(title.trimEnd().endsWith("esc close")).toBe(true);
    expect(title.trimEnd().length).toBeGreaterThan(130);
    expect(
      rows.some((line) => line.includes("type to filter · ↑↓ select · ⏎ run · esc close")),
    ).toBe(true);
  });

  it("Full keeps the centred card", async () => {
    const m = await opened("full");
    const title =
      m.view
        .frame()
        .split("\n")
        .find((line) => line.includes("Command palette")) ?? "";
    expect(title.lastIndexOf("\u258c")).toBeLessThan(120);
  });
});
