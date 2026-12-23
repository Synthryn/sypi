import { afterEach, describe, expect, it } from "vitest";
import { eventually } from "../../../../helpers/eventually.ts";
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
      .findIndex((line) => line.includes("wide.png"));
    // Unshrunk, the 128-column box would put the caption on row 16.
    if (at < 0 || at >= 10) throw new Error(`caption on row ${at} of ${columns} columns`);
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
