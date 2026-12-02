import { afterEach, expect, it, vi } from "vitest";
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

const text = (nodeId: string, body: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: body,
});
const group = (
  nodeId: string,
  label: string,
  ...children: PublicClientNode[]
): PublicClientNode => ({ kind: "group", nodeId, label, children });
const lines = (prefix: string, count: number): PublicClientNode[] =>
  Array.from({ length: count }, (_, i) => text(`${prefix}${i}`, `${prefix} ${i}`));
const send: PublicClientNode = { kind: "button", nodeId: "send", label: "Send it" };

// The form is long, the button that stages a request is at its end, and the card the package
// shows for the staged request sits above the form: out of sight of a panel scrolled to the button.
const form = (staged: boolean): PublicClientNode =>
  group(
    "root",
    "Try it",
    ...(staged ? [group("staged", "Approve this request", text("staged-t", "STAGED-CARD"))] : []),
    group("form", "Form", ...lines("field", 40), send),
  );

async function press(staged: boolean) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ packageId: "api", root: form(false) })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns: 120,
    rows: 44,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  // Scroll to the end, where Send is, by tabbing to it.
  const button = m.view.getByRole("button", { name: /Send it/u });
  await m.view.user.press(button);
  await m.settle();
  expect(m.view.frame()).not.toContain("STAGED-CARD");
  fake.set({
    deliveries: [delivery({ packageId: "api", revision: "r2", root: form(staged) })],
  });
  await m.settle();
  // The card is revealed in the frame after the one that draws it; give it that, whatever the load.
  await vi
    .waitFor(
      async () => {
        await m.settle();
        if (m.view.frame().includes("STAGED-CARD") !== staged) throw new Error("not yet");
      },
      { timeout: staged ? 2000 : 300 },
    )
    .catch(() => undefined);
  return m.view.frame();
}

it("shows a card a package adds above the part of the panel on screen when the person pressed in it", async () => {
  expect(await press(true)).toContain("STAGED-CARD");
});

it("leaves the panel where it is when nothing new appeared", async () => {
  expect(await press(false)).not.toContain("STAGED-CARD");
});

it("shows a whole card that began in view but ran past the panel's bottom edge", async () => {
  const page = (open: boolean): PublicClientNode =>
    group(
      "root",
      "Try it",
      send,
      ...lines("intro", 5),
      ...(open ? [group("card", "New card", ...lines("card", 9), text("last", "CARD-LAST"))] : []),
    );
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ packageId: "api", root: page(false) })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns: 120,
    rows: 30,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  await m.view.user.press(m.view.getByRole("button", { name: /Send it/u }));
  fake.set({ deliveries: [delivery({ packageId: "api", revision: "r2", root: page(true) })] });
  await vi.waitFor(async () => {
    await m.settle();
    expect(m.view.frame()).toContain("CARD-LAST");
  });
});
