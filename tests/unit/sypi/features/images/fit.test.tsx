import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { samplePng } from "../../../../../apps/sypi/src/testing/fixture/png.ts";
import { mountFeature } from "../testing.tsx";
import { ImageView } from "../../../../../apps/sypi/src/features/images/view.tsx";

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

/** A 4:1 picture whose box could be 128 cells wide, in a window `columns` wide: the row of its caption. */
async function captionRow(columns: number): Promise<number> {
  const m = await mountFeature({ id: "probe", install: () => () => undefined }, ["probe"], {
    columns,
    rows: 40,
    graphics: true,
    before: ({ slots }) =>
      slots.declare("probe", () => <ImageView image={picture} columns={128} rows={40} />),
  });
  unmount = () => m.view.unmount();
  // No render is forced after the first: the picture has to find its room by itself.
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(25);
    const at = m.view
      .frame()
      .split("\n")
      .findIndex((line) => line.includes("wide.png"));
    if (at >= 0 && attempt >= 10) return at;
  }
  throw new Error("the picture never appeared");
}

describe("a picture wider than what holds it", () => {
  it("shrinks to the room keeping its proportions: a narrower window draws it shorter", async () => {
    const roomy = await captionRow(100);
    const narrow = await captionRow(40);
    expect(narrow).toBeLessThan(roomy);
    // 40 columns of a 4:1 picture are about 5 rows; the unshrunk 128-column box would be 16.
    expect(narrow).toBeLessThan(10);
  });
});
