import { afterEach, expect, it } from "vitest";
import { rig, scopeOf } from "./harness.ts";

const boxes: ReturnType<typeof rig>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));
const make = (...args: Parameters<typeof rig>) => {
  const box = rig(...args);
  boxes.push(box);
  return box;
};
const published = (box: ReturnType<typeof rig>) =>
  box.effects
    .filter((effect) => effect.kind === "presentation.publish")
    .map((effect) => (effect["delivery"] as { view: { root: unknown } }).view.root);

it("shows today's tokens against the daily limit, warning from 80% and failing at the limit", async () => {
  const box = make({ dailyTokenLimit: 1000 });
  const show = () => box.quota.show("occ", scopeOf(), box.config());
  box.usage({ input: 300, output: 100 });
  await show();
  expect(published(box).at(-1)).toMatchObject({ kind: "text", text: "quota 40% (400/1.0k)" });
  box.usage({ input: 400, output: 0 });
  await show();
  expect(published(box).at(-1)).toMatchObject({
    kind: "badges",
    items: [{ label: "quota 80% (800/1.0k)", tone: "warning" }],
  });
  box.usage({ input: 300, output: 0 });
  await show();
  expect(published(box).at(-1)).toMatchObject({
    kind: "badges",
    items: [{ tone: "danger" }],
  });
});

it("publishes only a change, and hides the segment when no limit is set", async () => {
  const box = make({ dailyTokenLimit: 1000 });
  box.usage({ input: 100, output: 0 });
  await box.quota.show("occ", scopeOf(), box.config());
  await box.quota.show("occ", scopeOf(), box.config());
  expect(published(box)).toHaveLength(1);
  box.setConfig({ dailyTokenLimit: 0 });
  await box.quota.show("occ", scopeOf(), box.config());
  expect(published(box).at(-1)).toMatchObject({ kind: "text", text: "" });
  const none = make();
  none.usage({ input: 100, output: 0 });
  await none.quota.show("occ", scopeOf(), none.config());
  expect(published(none)).toHaveLength(0);
});
