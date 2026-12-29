import { expect, it } from "vitest";
import { Card, DockCard, FramedCard } from "../../../../apps/sypi/src/ui/index.ts";
import { List } from "../../../../apps/sypi/src/ui/list-item.tsx";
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

it.each([
  [60, 20],
  [120, 36],
])("closes the one frame round every framed part at %ix%i on cells", async (columns, rows) => {
  const t = await mountKit(
    <div data-route="cell" className="flex flex-col">
      <Card bordered compact>
        card-body
      </Card>
      <Card compact outline="border-warning">
        warning-body
      </Card>
      <FramedCard>framed-body</FramedCard>
      <List box>list-body</List>
      <DockCard maxRows={8}>dock-body</DockCard>
    </div>,
    {},
    { columns, rows },
  );
  try {
    const lines = t.view.frame().split("\n");
    for (const body of ["card", "warning", "framed", "list", "dock"]) {
      const at = lines.findIndex((line) => line.includes(`${body}-body`));
      expect(lines[at - 1]?.trim(), body).toMatch(/^[╭┌]─+[╮┐]$/u);
      expect(lines[at]?.trim(), body).toMatch(/^│.*│$/u);
      expect(lines[at + 1]?.trim(), body).toMatch(/^[╰└]─+[╯┘]$/u);
    }
  } finally {
    await t.view.unmount();
  }
});
