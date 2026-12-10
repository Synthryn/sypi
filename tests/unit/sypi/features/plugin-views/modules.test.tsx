import { setPluginNames } from "../../../../../apps/sypi/src/features/tool-cards/plugin-names.ts";
import { afterEach, describe, expect, it } from "vitest";
import { regionsFor } from "../../../../../apps/sypi/src/shell/regions.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  componentRecord,
  fakeViews,
  layoutRecord,
  type FakeViews,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const first = [
  layoutRecord("alpha", "panel", ["body"]),
  componentRecord("alpha", "body", "ALPHA BODY"),
];
const second = [
  layoutRecord("beta", "panel", ["body"], "right"),
  componentRecord("beta", "body", "BETA BODY"),
];

async function mount(fake: FakeViews, settings: Record<string, Record<string, unknown>> = {}) {
  const m = await mountFeature(
    pluginViewsFeature({ views: fake.views }),
    ["sidebar.left", "sidebar.right"],
    { settings, columns: 100 },
  );
  unmount = () => m.view.unmount();
  await m.settle();
  return m;
}
type Mounted = Awaited<ReturnType<typeof mount>>;
const press = async (m: Mounted, name: RegExp) => {
  await m.view.user.press(m.view.getByRole("button", { name }));
  await m.settle();
};

describe("plugin sidebar modules", () => {
  it("draws each layout where its package put it, inside the host's frame", async () => {
    const fake = fakeViews();
    fake.set({ records: [...first, ...second] });
    const m = await mount(fake);
    const frame = m.view.frame();
    expect(frame).toContain("Alpha");
    expect(frame).toContain("ALPHA BODY");
    expect(frame).toContain("BETA BODY");
    expect(m.slots.resolve("sidebar.left")).toHaveLength(1);
    expect(m.slots.resolve("sidebar.right")).toHaveLength(1);
  });

  it("names a module by its package's display name, with no generic label", async () => {
    setPluginNames([{ id: "alpha", displayName: "Alpha Tools", tools: [] }]);
    const fake = fakeViews();
    fake.set({ records: [...first, ...second] });
    const m = await mount(fake);
    const frame = m.view.frame();
    setPluginNames([]);
    expect(frame).toContain("Alpha Tools");
    expect(frame).not.toContain("Plugin content");
  });

  it("each module folds on its own and keeps its fold across disable, enable and a narrow terminal", async () => {
    const fake = fakeViews();
    fake.set({ records: [...first, ...second] });
    const m = await mount(fake);
    // Focus starts on the first control, which is alpha's fold.
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    let frame = m.view.frame();
    expect(frame).not.toContain("ALPHA BODY");
    expect(frame).toContain("BETA BODY");

    // Turned off, the module is gone; turned on again it comes back folded, as it was left.
    fake.set({ records: second });
    await m.settle();
    expect(m.view.frame()).not.toContain("Alpha");
    expect(m.slots.resolve("sidebar.left")).toHaveLength(0);
    expect(m.view.frame()).toContain("BETA BODY");
    fake.set({ records: [...first, ...second] });
    await m.settle();
    frame = m.view.frame();
    expect(frame).toContain("Alpha");
    expect(frame).not.toContain("ALPHA BODY");
    expect(frame).toContain("BETA BODY");

    // A terminal too narrow for sidebars hides them without forgetting anything.
    const narrow = regionsFor(configWith({}).layout, 40, 40);
    expect([narrow.left, narrow.right]).toEqual([false, false]);
    await press(m, /^Expand$/u);
    // Both modules are open again: no fold is left to expand and both bodies show.
    expect(m.view.queryByRole("button", { name: /^Expand$/u })).toBeNull();
    frame = m.view.frame();
    expect(frame).toContain("ALPHA BODY");
    expect(frame).toContain("BETA BODY");
  });

  it("draws a layout placed at the top as a home dashboard card, in no sidebar", async () => {
    const fake = fakeViews();
    fake.set({
      records: [
        layoutRecord("gamma", "panel", ["body"], "top"),
        componentRecord("gamma", "body", "GAMMA BODY"),
      ],
    });
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), [
      "sidebar.left",
      "sidebar.right",
      "home.card.plugins",
    ]);
    unmount = () => m.view.unmount();
    await m.settle();
    expect(m.slots.resolve("home.card.plugins")).toHaveLength(1);
    expect(m.slots.resolve("sidebar.left")).toHaveLength(0);
    expect(m.slots.resolve("sidebar.right")).toHaveLength(0);
    expect(m.view.frame()).toContain("GAMMA BODY");
  });

  it("the setting moves, hides and unfolds modules", async () => {
    const fake = fakeViews();
    fake.set({ records: [...first, ...second] });
    const m = await mount(fake);
    const choices = [
      { key: "fixture/alpha/panel", side: "right", position: 0, expanded: false },
      { key: "fixture/beta/panel", visible: false, side: "right", position: 1 },
    ];
    m.config.set(configWith({ pluginViews: { sidebar: JSON.stringify(choices) } }));
    await m.settle();
    expect(m.slots.resolve("sidebar.left")).toHaveLength(0);
    expect(m.slots.resolve("sidebar.right")).toHaveLength(1);
    expect(m.view.frame()).toContain("Alpha");
    expect(m.view.frame()).not.toContain("Beta");
    expect(m.view.frame()).not.toContain("ALPHA BODY");

    m.config.set(configWith({ pluginViews: { defaultExpanded: false } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("BETA BODY");
    expect(m.view.frame().match(/\u203a/gu)).toHaveLength(2);
  });

  it("a layout whose components are not all registered is not drawn", async () => {
    const fake = fakeViews();
    fake.set({
      records: [
        layoutRecord("alpha", "panel", ["body", "missing"]),
        componentRecord("alpha", "body", "ALPHA BODY"),
      ],
    });
    const m = await mount(fake);
    expect(m.view.frame()).not.toContain("Alpha");
    expect(m.slots.resolve("sidebar.left")).toHaveLength(0);
  });
});
