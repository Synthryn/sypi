import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "./index.tsx";
import { delivery, fakeViews, holdBack } from "./testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const panel = (text: string): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Skills",
  children: [
    { kind: "text", nodeId: "t", text },
    { kind: "button", nodeId: "go", label: "Go" },
  ],
});

async function mount(deliveries: readonly ViewDelivery[]) {
  const fake = fakeViews();
  fake.set({ deliveries });
  const focused: string[] = [];
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns: 90,
    before: ({ actions }) => {
      actions.register({
        id: "composer.focus",
        title: "Focus the composer",
        run: () => void focused.push("composer"),
      });
    },
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return { m, fake, focused };
}

describe("repeated panels of one package view", () => {
  it("shows only the newest, with the older ones counted in one line", async () => {
    const { m } = await mount([
      delivery({ deliveryId: "d1", packageId: "skills", revision: "1", root: panel("first list") }),
      delivery({
        deliveryId: "d2",
        packageId: "skills",
        revision: "2",
        root: panel("second list"),
      }),
      delivery({ deliveryId: "d3", packageId: "skills", revision: "3", root: panel("third list") }),
      delivery({ deliveryId: "e1", packageId: "advisor", root: panel("advice") }),
    ]);
    const frame = m.view.frame();
    expect(frame).toContain("third list");
    expect(frame).toContain("advice");
    expect(frame).not.toContain("first list");
    expect(frame).not.toContain("second list");
    expect(frame).toContain("2 earlier from skills");
    m.config.set(configWith({ pluginViews: { earlierLabel: "{package}: {n} before" } }));
    await m.settle();
    expect(m.view.frame()).toContain("skills: 2 before");
  });
});

describe("after a panel's button is pressed", () => {
  it("the keyboard goes back to the composer", async () => {
    const { m, fake, focused } = await mount([
      delivery({ packageId: "skills", root: panel("list") }),
    ]);
    await m.view.user.press(m.view.getByRole("button", { name: /^Go$/u }));
    await m.settle();
    expect(fake.actions.map((sent) => sent.nodeId)).toEqual(["go"]);
    expect(focused).toEqual(["composer"]);
  });
});
