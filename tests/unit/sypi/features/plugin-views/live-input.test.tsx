import { afterEach, describe, expect, it, vi } from "vitest";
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
  vi.useRealTimers();
  await unmount?.();
  unmount = undefined;
});

/** A panel with a live search field; the package answers each send with a new view, as the runtime makes it. */
async function mount(answerMs = 20) {
  const fake = fakeViews();
  let revision = 1;
  let query = "";
  const view = (): PublicClientNode => ({
    kind: "group",
    nodeId: "root",
    label: "Search",
    children: [
      { kind: "input", nodeId: "q", label: "Query", value: query, maxBytes: 100, live: true },
      { kind: "button", nodeId: "go", label: "Go" },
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
    columns: 60,
    rows: 40,
  });
  release(m);
  unmount = () => m.view.unmount();
  const send = fake.views.action.bind(fake.views);
  (fake.views as { action: typeof send }).action = async (request) => {
    const sent = await send(request);
    if (request.value.kind === "input") {
      query = request.value.text;
      setTimeout(publish, answerMs);
    }
    return sent;
  };
  await m.settle();
  await m.view.user.press(m.view.getByRole("textbox"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return { m, fake };
}

describe("a package's live text field", () => {
  it("sends once after typing pauses, not on every key and not waiting for Enter", async () => {
    const { m, fake } = await mount();
    await m.view.user.keyboard("rea");
    await m.settle();
    expect(fake.actions).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    await m.settle();
    expect(fake.actions.map(({ nodeId, value }) => [nodeId, value])).toEqual([
      ["q", { kind: "input", text: "rea" }],
    ]);
  });

  it("keeps typing into the same field while an answer is on its way", async () => {
    const { m, fake } = await mount(120);
    await m.view.user.keyboard("rea");
    await vi.advanceTimersByTimeAsync(300);
    await m.view.user.keyboard("ct");
    await vi.advanceTimersByTimeAsync(900);
    await m.settle();
    expect(fake.actions.map(({ value }) => value)).toEqual([
      { kind: "input", text: "rea" },
      { kind: "input", text: "react" },
    ]);
    expect(m.view.frame()).toContain("react");
  });

  it("Enter sends at once", async () => {
    const { m, fake } = await mount();
    await m.view.user.keyboard("ab{Enter}");
    await vi.advanceTimersByTimeAsync(0);
    await m.settle();
    expect(fake.actions.map(({ value }) => value)).toEqual([{ kind: "input", text: "ab" }]);
  });
});
