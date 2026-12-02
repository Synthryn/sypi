import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { createStore } from "../../../../../apps/sypi/src/state/create-store.ts";
import { bindPage } from "../../../../../apps/sypi/src/features/page.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  startConversation,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const panel = (body: string): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Advice",
  children: [{ kind: "text", nodeId: "t", text: body }],
});

async function mount(published: "before" | "after") {
  const fake = fakeViews();
  const shown = [delivery({ packageId: "advisor", root: panel("PANEL BODY") })];
  if (published === "before") fake.set({ deliveries: shown });
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns: 90,
  });
  unmount = () => m.view.unmount();
  if (published === "after") fake.set({ deliveries: shown });
  return m;
}

describe("panels of an earlier run", () => {
  it("are one collapsed line until the person opens them", async () => {
    const m = await mount("before");
    startConversation(m);
    await m.settle();
    expect(m.view.frame()).toContain("advisor: panel from an earlier session (show)");
    expect(m.view.frame()).not.toContain("PANEL BODY");
    await m.view.user.press(m.view.getByRole("button", { name: /earlier session/u }));
    await m.settle();
    expect(m.view.frame()).toContain("PANEL BODY");
    expect(m.view.frame()).toContain("(hide)");
  });

  it("a panel published during this run is live from the start", async () => {
    const m = await mount("after");
    startConversation(m);
    await m.settle();
    expect(m.view.frame()).toContain("PANEL BODY");
    expect(m.view.frame()).not.toContain("earlier session");
  });
});

describe("where panels do not draw", () => {
  it("a live panel draws on the home screen and stays through the first message", async () => {
    const m = await mount("after");
    await m.settle();
    expect(m.view.frame()).toContain("PANEL BODY");
    startConversation(m);
    await m.settle();
    expect(m.view.frame()).toContain("PANEL BODY");
  });

  it("a panel of an earlier run stays off the home screen until the conversation starts", async () => {
    const m = await mount("before");
    await m.settle();
    expect(m.view.frame()).not.toContain("earlier session");
    startConversation(m);
    await m.settle();
    expect(m.view.frame()).toContain("earlier session");
  });

  it("stay away while a full-screen page is open", async () => {
    const m = await mount("after");
    startConversation(m);
    await m.settle();
    expect(m.view.frame()).toContain("PANEL BODY");
    const open = createStore({ open: true });
    const stop = bindPage(
      m.slots,
      "test-page",
      open,
      () => <span>PAGE</span>,
      () => open.set({ open: false }),
    );
    await m.settle();
    expect(m.view.frame()).not.toContain("PANEL BODY");
    open.set({ open: false });
    await m.settle();
    expect(m.view.frame()).toContain("PANEL BODY");
    stop();
  });
});
