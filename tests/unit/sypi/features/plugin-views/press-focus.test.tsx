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
import { eventually } from "../../../../helpers/eventually.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const input = (nodeId: string, label: string): PublicClientNode => ({
  kind: "input",
  nodeId,
  label,
  value: "",
  maxBytes: 100,
});

/** A panel whose every answer is a new delivery, as the runtime makes it: a filter, a form field and a button. */
async function mount() {
  const fake = fakeViews();
  let revision = 1;
  const held: (() => void)[] = [];
  const view = (): PublicClientNode => ({
    kind: "group",
    nodeId: "root",
    label: "Try",
    children: [
      input("filter", "Filter"),
      {
        kind: "group",
        nodeId: "tryit",
        label: "Try it",
        children: [input("arg", "Label"), { kind: "button", nodeId: "send", label: "Send it" }],
      },
    ],
  });
  const publish = (): void => {
    revision += 1;
    fake.set({
      deliveries: [
        delivery({
          deliveryId: `d${revision}`,
          root: view(),
          kind: "form",
          revision: String(revision),
        }),
      ],
    });
  };
  fake.set({ deliveries: [delivery({ root: view(), kind: "form" })] });
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns: 45,
    rows: 60,
  });
  release(m);
  unmount = () => m.view.unmount();
  const send = fake.views.action.bind(fake.views);
  (fake.views as { action: typeof send }).action = async (request) => {
    const sent = await send(request);
    held.push(publish);
    return sent;
  };
  await m.settle();
  /** The package's answer to the oldest send still waiting for one. */
  const answer = async (): Promise<void> => {
    await eventually(() => expect(held).not.toEqual([]));
    held.shift()?.();
    await m.settle();
  };
  return { m, fake, answer };
}

describe("the keyboard after a press that also sent a typed field", () => {
  it("stays on the pressed button, not the panel's first field", async () => {
    const { m, fake, answer } = await mount();
    await showFocus(m.view.user);
    await m.view.user.keyboard("{Tab}{Tab}");
    await m.view.user.keyboard("urgent");
    await m.view.user.press(m.view.getByRole("button", { name: /^Send it$/u }));
    // The field and the button are both answered with a new view.
    await answer();
    await answer();
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(fake.actions.map((a) => a.nodeId)).toEqual(["arg", "send", "send"]);
  });
});
