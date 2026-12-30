import { afterEach, describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { mountFeature } from "../testing.tsx";
import { ImageView } from "../../../../../apps/sypi/src/features/images/view.tsx";
import type { Shrinker } from "../../../../../apps/sypi/src/features/images/media.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const wide = samplePng(1200, 300);
const picture = {
  name: "wide.png",
  mimeType: "image/png",
  data: wide.toString("base64"),
  bytes: wide.length,
  width: 1200,
  height: 300,
} as const;

/**
 * Mounts a 4:1 picture whose box could be 128 cells wide in a window `columns` wide, and returns the
 * row of its caption once shrunk. No render is forced: the picture has to find its room by itself.
 */
async function captionRow(columns: number): Promise<number> {
  const m = await mountFeature({ id: "probe", install: () => () => undefined }, ["probe"], {
    columns,
    rows: 40,
    graphics: true,
    before: ({ slots }) =>
      slots.declare("probe", () => <ImageView image={picture} columns={128} rows={40} />),
  });
  unmount = () => m.view.unmount();
  return eventually(() => {
    const at = m.view
      .frame()
      .split("\n")
      .findIndex((line) => line.includes("1200x300"));
    // Unshrunk, the 128-column box would put the caption on row 16.
    if (at < 0 || at >= 16) throw new Error(`caption on row ${at} of ${columns} columns`);
    return at;
  });
}

describe("a picture wider than what holds it", () => {
  it("shrinks to the room keeping its proportions: a narrower window draws it shorter", async () => {
    const roomy = await captionRow(100);
    await unmount?.();
    const narrow = await captionRow(40);
    expect(narrow).toBeLessThan(roomy);
  });
});

describe("a picture over the terminal's pixel limit", () => {
  const huge = { ...picture, name: "shot.png", width: 6000, height: 1500 };
  const mountHuge = async (shrink: Shrinker) => {
    const m = await mountFeature({ id: "probe", install: () => () => undefined }, ["probe"], {
      columns: 80,
      rows: 40,
      graphics: true,
      before: ({ slots }) =>
        slots.declare("probe", () => <ImageView image={huge} shrink={shrink} />),
    });
    unmount = () => m.view.unmount();
    return m.view;
  };

  it("is drawn from a shrunk copy", async () => {
    const sides: number[] = [];
    const view = await mountHuge(async (_bytes, side) => {
      sides.push(side);
      return samplePng(100, 25);
    });
    // The placeholder card names the file and has the open button; the drawn picture has no button.
    await eventually(() => {
      expect(view.frame()).toContain("shot.png");
      expect(view.frame()).not.toContain("open");
    });
    expect(sides).toEqual([2048]);
  });

  it("says why it is not drawn when no copy can be made", async () => {
    // Its own bytes: copies are remembered by content.
    huge.data = samplePng(2, 2).toString("base64");
    const view = await mountHuge(async () => undefined);
    await eventually(() => expect(view.frame()).toContain("not drawn"));
  });
});
