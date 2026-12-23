import { afterEach, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import {
  delivery,
  fakeViews,
  holdBack,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { eventually } from "../../../../helpers/eventually.ts";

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

async function open(rows: number, root: PublicClientNode) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ packageId: "api", root })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns: 120,
    rows,
  });
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  await m.view.user.press(m.view.getByRole("button", { name: /Send it/u }));
  await m.settle();
  const publish = (next: PublicClientNode) =>
    fake.set({ deliveries: [delivery({ packageId: "api", revision: "r2", root: next })] });
  return { m, publish };
}

it("shows a card a package adds above the part of the panel on screen when the person pressed in it", async () => {
  const { m, publish } = await open(44, form(false));
  expect(m.view.frame()).not.toContain("STAGED-CARD");
  publish(form(true));
  // The card is revealed in the frame after the one that draws it.
  await eventually(async () => {
    await m.settle();
    expect(m.view.frame()).toContain("STAGED-CARD");
  });
});

it("leaves the panel where it is when nothing new appeared", async () => {
  const { m, publish } = await open(44, form(false));
  const before = m.view.frame();
  publish(form(false));
  await m.settle();
  await m.settle();
  expect(m.view.frame()).toBe(before);
});

it("shows a whole card that began in view but ran past the panel's bottom edge", async () => {
  const page = (added: boolean): PublicClientNode =>
    group(
      "root",
      "Try it",
      send,
      ...lines("intro", 5),
      ...(added ? [group("card", "New card", ...lines("card", 9), text("last", "CARD-LAST"))] : []),
    );
  const { m, publish } = await open(30, page(false));
  publish(page(true));
  await eventually(async () => {
    await m.settle();
    expect(m.view.frame()).toContain("CARD-LAST");
  });
});
