import { showFocus } from "../../../../helpers/sytui-version.ts";
import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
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

const panel = (above: number): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Try",
  children: [
    { kind: "button", nodeId: "first", label: "First" },
    ...Array.from({ length: above }, (_, i): PublicClientNode => ({
      kind: "text",
      nodeId: `l${i}`,
      text: `row ${i}`,
    })),
    { kind: "input", nodeId: "arg", label: "Label field", value: "", maxBytes: 100 },
    ...Array.from({ length: 30 }, (_, i): PublicClientNode => ({
      kind: "text",
      nodeId: `b${i}`,
      text: `below ${i}`,
    })),
  ],
});

const rowOf = (frame: string, word: string): number =>
  frame.split("\n").findIndex((line) => line.includes(word));

describe("the panel's scroll while the view above the focused field changes height", () => {
  it("keeps the field on the screen row it was on", async () => {
    const fake = fakeViews();
    fake.set({ deliveries: [delivery({ packageId: "api", root: panel(40) })] });
    const release = holdBack(fake);
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
      columns: 45,
      rows: 60,
      settings: { pluginViews: { focusSharePhone: 10 } },
    });
    release(m);
    unmount = () => m.view.unmount();
    await m.settle();
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}");
    await m.settle();

    const before = rowOf(m.view.frame(), "Label field");
    expect(before).toBeGreaterThan(-1);
    fake.set({ deliveries: [delivery({ packageId: "api", revision: "r2", root: panel(32) })] });
    await m.settle();
    expect(rowOf(m.view.frame(), "Label field")).toBe(before);
  });
});
