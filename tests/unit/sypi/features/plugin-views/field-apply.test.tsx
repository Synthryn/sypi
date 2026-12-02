import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const root = {
  kind: "group" as const,
  nodeId: "root",
  label: "Draft",
  children: [
    { kind: "input" as const, nodeId: "title", label: "Title", value: "", maxBytes: 100 },
    {
      kind: "input" as const,
      nodeId: "body",
      label: "Content",
      value: "",
      maxBytes: 100,
      multiline: true as const,
      rows: 3,
    },
  ],
};

describe("the button of a text field", () => {
  it("keeps its word on a phone-sized window", async () => {
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ packageId: "docs", root })] });
    const release = holdBack(fake);
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
      columns: 45,
      rows: 60,
    });
    release(m);
    unmount = () => m.view.unmount();
    await m.settle();
    expect(m.view.frame().match(/Apply/g)).toHaveLength(2);
  });
});
