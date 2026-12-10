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

describe("a panel header on a phone-width screen", () => {
  it("wraps a long title at its words instead of cutting it off", async () => {
    const fake = fakeViews();
    fake.set({
      deliveries: [
        delivery({
          packageId: "skills",
          root: {
            kind: "group",
            nodeId: "root",
            label: "Weekly dependency update report for every workspace package",
            children: [{ kind: "text", nodeId: "t", text: "body" }],
          },
        }),
      ],
    });
    const release = holdBack(fake);
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
      columns: 40,
    });
    release(m);
    unmount = () => m.view.unmount();
    await m.settle();
    // The fold and close buttons share the first row with the title's first words.
    const words = m.view
      .frame()
      .replace(/[⌄✕│╭╮╰╯─▐▌]/gu, " ")
      .replace(/\s+/gu, " ");
    expect(words).toContain("Weekly dependency update report for every workspace package");
  });
});
