import { expect, it } from "vitest";
import { PaletteSheet } from "../../../../../apps/sypi/src/features/palette/sheet.tsx";
import { mountKit } from "../../ui/testing.tsx";

const items = (name: string, count: number) =>
  Array.from({ length: count }, (_, n) => ({
    id: `${name}.${n}`,
    label: `${name} ${String(n)}`,
  }));

const sheet = (
  <PaletteSheet
    title="Palette"
    placeholder="Type"
    emptyLabel="Nothing"
    width={70}
    sources={[
      { id: "a", title: "Commands", items: items("Command", 6) },
      { id: "b", title: "Settings", items: items("Setting", 6) },
    ]}
    onAction={() => undefined}
    onClose={() => undefined}
  />
);

it("says more waits below a group name that the list is cut under", async () => {
  // The list ends right under the second name at one of these heights.
  let cut = 0;
  for (let rows = 16; rows <= 30; rows += 1) {
    const t = await mountKit(sheet, { progress: { reduceMotion: true } }, { columns: 100, rows });
    try {
      await t.redraw(sheet);
      const frame = t.view.frame();
      if (!frame.includes("Settings") || frame.includes("Setting 0")) continue;
      cut += 1;
      expect(frame).toContain("Settings · More below");
    } finally {
      await t.view.unmount();
    }
  }
  expect(cut).toBeGreaterThan(0);
});
