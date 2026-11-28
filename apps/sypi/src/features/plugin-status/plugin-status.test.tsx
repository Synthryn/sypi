import { afterEach, describe, expect, it } from "vitest";
import type { Feature } from "../feature.ts";
import { pluginViewsFeature } from "../plugin-views/index.tsx";
import { delivery, fakeViews, startConversation, viewRecord } from "../plugin-views/testing.ts";
import { statusLines } from "../plugin-views/status.ts";
import { statusline } from "../statusline/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { pluginStatusFeature } from "./index.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

const line = (text: string, revision = "1") =>
  delivery({
    deliveryId: `status-${revision}`,
    packageId: "tracker",
    viewId: "linked",
    revision,
    root: { kind: "text", nodeId: "linked", text },
  });

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  const fake = fakeViews();
  fake.set({
    records: [
      viewRecord("tracker", "linked", "running-work"),
      viewRecord("tracker", "panel", "session-panel"),
    ],
  });
  const together: Feature = {
    id: "status-and-views",
    install: (context) => {
      const undo = [
        statusline,
        pluginViewsFeature({ views: fake.views }),
        pluginStatusFeature({ views: fake.views }),
      ].map((part) => part.install(context));
      return () => undo.forEach((step) => step());
    },
  };
  const m = await mountFeature(together, ["plugin.views", "statusline"], {
    columns: 100,
    settings: { statusline: { left: "", right: "" }, ...settings },
  });
  unmount = () => m.view.unmount();
  startConversation(m);
  await m.settle();
  return { m, fake };
}

describe("status line segments from packages", () => {
  it("draws the newest text a package published for a status view, and hides it when the text is empty", async () => {
    const { m, fake } = await mount();
    fake.set({ deliveries: [line("WEB-1 · In Progress")] });
    await m.settle();
    expect(m.view.frame()).toContain("WEB-1 · In Progress");
    fake.set({ deliveries: [line("WEB-1 · In Progress"), line("WEB-2 · Todo", "2")] });
    await m.settle();
    expect(m.view.frame()).toContain("WEB-2 · Todo");
    expect(m.view.frame()).not.toContain("WEB-1 · In Progress");
    fake.set({ deliveries: [line("WEB-2 · Todo", "2"), line("", "3")] });
    await m.settle();
    expect(m.view.frame()).not.toContain("WEB-2 · Todo");
  });

  it("is not also drawn as a panel, while a panel view still is", async () => {
    const { m, fake } = await mount();
    fake.set({
      deliveries: [
        line("WEB-1 · In Progress"),
        delivery({
          deliveryId: "p1",
          packageId: "tracker",
          viewId: "panel",
          root: {
            kind: "group",
            nodeId: "root",
            label: "Tracker",
            children: [{ kind: "text", nodeId: "t", text: "my panel" }],
          },
        }),
      ],
    });
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("my panel");
    // Once, in the status line: a panel would draw it a second time.
    expect(frame.split("WEB-1 · In Progress")).toHaveLength(2);
  });

  it("leaves a view that is not on the status surface alone, and follows the unlisted setting", async () => {
    const { m, fake } = await mount();
    fake.set({ deliveries: [line("WEB-1 · In Progress")] });
    await m.settle();
    m.config.set(configWith({ statusline: { left: "", right: "", unlisted: "hidden" } }));
    await m.settle();
    expect(m.view.frame()).not.toContain("WEB-1 · In Progress");
    m.config.set(
      configWith({ statusline: { left: "tracker.linked", right: "", unlisted: "hidden" } }),
    );
    await m.settle();
    expect(m.view.frame()).toContain("WEB-1 · In Progress");
  });

  it("takes the text and the most severe tone of a badges root, and draws it with tones on or off", async () => {
    const { m, fake } = await mount();
    const badges = delivery({
      deliveryId: "status-b",
      packageId: "tracker",
      viewId: "linked",
      root: {
        kind: "badges",
        nodeId: "linked",
        items: [
          { label: "Budget 80%", tone: "warning" },
          { label: "of $10", tone: "info" },
        ],
      },
    });
    fake.set({ deliveries: [badges] });
    await m.settle();
    expect(statusLines(fake.views)).toEqual([
      { id: "tracker.linked", text: "Budget 80% of $10", tone: "warning" },
    ]);
    expect(m.view.frame()).toContain("Budget 80% of $10");
    m.config.set(configWith({ statusline: { left: "", right: "", tones: false, chips: false } }));
    await m.settle();
    expect(m.view.frame()).toContain("Budget 80% of $10");
  });
});
