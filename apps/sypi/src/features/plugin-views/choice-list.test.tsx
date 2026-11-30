import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "./index.tsx";
import { delivery, fakeViews, holdBack } from "./testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const root = {
  kind: "group" as const,
  nodeId: "root",
  label: "Docs",
  children: [
    {
      kind: "choice" as const,
      nodeId: "status",
      label: "Draft status",
      selectedId: "b",
      options: ["a", "b", "c", "d"].map((id) => ({ id, label: `Option ${id}` })),
    },
  ],
};

/** Rows between the first two options of a list of four, at `columns` wide. */
const rowsBetween = async (columns: number): Promise<number> => {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ packageId: "docs", root })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns,
    rows: 60,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  const a = m.view.getByRole("button", { name: "Option a" });
  const b = m.view.getByRole("button", { name: "Option b" });
  return (b.row ?? 0) - (a.row ?? 0);
};

describe("a choice of more than three options", () => {
  it("has phone-sized rows on a narrow window and one row each on a wide one", async () => {
    expect(await rowsBetween(45)).toBeGreaterThanOrEqual(3);
    await unmount?.();
    expect(await rowsBetween(150)).toBe(1);
  });
});
