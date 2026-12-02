import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../features/testing.tsx";
import { statusline } from "../../../../apps/sypi/src/features/statusline/index.tsx";
import { splitGraphics } from "../../../../apps/sypi/src/text/prose.tsx";

describe("splitGraphics", () => {
  it("sets glyph runs apart, with the spaces around them, from the words", () => {
    expect(splitGraphics("\u25bc Todos 0/3")).toEqual([
      { text: "\u25bc ", graphic: true },
      { text: "Todos 0/3", graphic: false },
    ]);
    expect(splitGraphics("\u2713 runtime \u00b7 Fixture")).toEqual([
      { text: "\u2713 ", graphic: true },
      { text: "runtime \u00b7 Fixture", graphic: false },
    ]);
  });

  it("leaves plain text as one run", () => {
    expect(splitGraphics("idle \u00b7 rex")).toEqual([{ text: "idle \u00b7 rex", graphic: false }]);
  });
});

let mounted: Awaited<ReturnType<typeof mountFeature>> | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

describe("status line glyphs", () => {
  it("keeps the space between a status mark and its words once the mark is its own span", async () => {
    mounted = await mountFeature(statusline, ["statusline"], {
      settings: { statusline: { left: "runtime", right: "theme" } },
      columns: 100,
    });
    expect(mounted.view.frame()).toMatch(/\u2713 runtime/u);
  });
});
