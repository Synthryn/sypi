import { expect, it } from "vitest";
import { freshRoot, mountTour } from "./harness.tsx";

it("typing in the tour draws nothing: its key catcher is not a text field", async () => {
  const t = await mountTour(freshRoot());
  await t.actions.run("tour.run");
  await t.settle();
  const before = t.frame();
  await t.keys("gxq");
  expect(t.frame()).toBe(before);
});
