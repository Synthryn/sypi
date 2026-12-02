import { describe, expect, it } from "vitest";
import { freshRoot, mountTour } from "./harness.tsx";
import { regionRect, regionRef } from "../../../../../apps/sypi/src/features/tour/regions.ts";

type Tour = Awaited<ReturnType<typeof mountTour>>;

const CORNERS = /[╭┌╔┏]/u;
const FAR_CORNERS = /[╯┘╝┛]/u;

/** A tour with one step, over a composer region drawn by this test, so its real placement is measured. */
async function composerTour(extra: Record<string, unknown> = {}): Promise<Tour> {
  const t = await mountTour(freshRoot(), { slots: ["composer", "palette"], columns: 80, rows: 24 });
  t.slots.declare("composer", () => (
    <div
      ref={regionRef("composer")}
      className="flex flex-col w-1/2"
      style={{ height: "4rem", marginTop: "1rem", marginLeft: "5ch" }}
    >
      COMPOSER
    </div>
  ));
  await t.settle();
  await t.set("tour.steps", "composer");
  for (const [id, value] of Object.entries(extra)) await t.set(id, value);
  await t.actions.run("tour.run");
  await t.settle();
  return t;
}

const charAt = (frame: string, row: number, column: number): string =>
  frame.split("\n")[row]?.[column] ?? "";

describe("the tour outline", () => {
  it("is drawn on the cells the region really occupies", async () => {
    const t = await composerTour();
    const rect = regionRect("composer");
    expect(rect).not.toBeNull();
    expect(rect?.width).toBe(40);
    expect(rect?.height).toBe(4);
    const { column = 0, row = 0, width = 0, height = 0 } = rect ?? {};
    expect(charAt(t.frame(), row, column)).toMatch(CORNERS);
    expect(charAt(t.frame(), row + height - 1, column + width - 1)).toMatch(FAR_CORNERS);
  });

  it("follows the region when the window is resized", async () => {
    const t = await composerTour();
    await t.view.user.resize(60, 20);
    await t.settle();
    const after = regionRect("composer");
    expect(after).not.toBeNull();
    expect(charAt(t.frame(), after?.row ?? 0, after?.column ?? 0)).toMatch(CORNERS);
    expect(after?.width).toBe(30);
  });

  it("is left out when the setting is off", async () => {
    const t = await composerTour({ "tour.highlight": false });
    const rect = regionRect("composer");
    expect(charAt(t.frame(), rect?.row ?? 0, rect?.column ?? 0)).not.toMatch(CORNERS);
  });
});
