import { expect, it } from "vitest";
import { FramedCard } from "../../../../apps/sypi/src/ui/index.ts";
import { mountKit } from "./testing.tsx";

it("frames two stacked cards with one row of border above and below each on cells", async () => {
  const t = await mountKit(
    <div data-route="cell" className="flex flex-col">
      <FramedCard>first</FramedCard>
      <FramedCard>second</FramedCard>
    </div>,
    {},
    { columns: 20, rows: 8 },
  );
  try {
    const rows = t.view.frame().split("\n").slice(0, 6);
    expect(rows.map((row) => row.trim().replace(/^[╭╰].*[╮╯]$/u, "edge"))).toEqual([
      "edge",
      expect.stringMatching(/^│first\s*│$/u),
      "edge",
      "edge",
      expect.stringMatching(/^│second\s*│$/u),
      "edge",
    ]);
  } finally {
    await t.view.unmount();
  }
});
