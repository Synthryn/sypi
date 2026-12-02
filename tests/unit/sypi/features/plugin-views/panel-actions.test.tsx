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

const button = (nodeId: string, label: string): PublicClientNode => ({
  kind: "button",
  nodeId,
  label,
});
const text = (nodeId: string, body: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: body,
});
const panel = (...children: PublicClientNode[]): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Jobs",
  children,
});
const named = (name: RegExp) => ({ name });

async function mount(
  root: PublicClientNode,
  options: {
    columns?: number;
    rows?: number;
    settings?: Record<string, Record<string, unknown>>;
  } = {},
) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ packageId: "jobs", root })] });
  const focused: string[] = [];
  const release = holdBack(fake);
  const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
    columns: options.columns ?? 90,
    rows: options.rows ?? 40,
    ...(options.settings === undefined ? {} : { settings: options.settings }),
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
  const publish = async (next: PublicClientNode): Promise<void> => {
    fake.set({
      deliveries: [
        delivery({ packageId: "jobs", revision: `r${fake.actions.length}`, root: next }),
      ],
    });
    await m.settle();
  };
  return { m, fake, focused, publish };
}

const sent = (fake: { actions: { nodeId: string }[] }): string[] =>
  fake.actions.map((action) => action.nodeId);

describe("the keyboard after a press in a panel", () => {
  const view = panel(button("run", "Run"), button("other", "Other"));

  it("stays on the pressed button when the republished view still has it", async () => {
    const { m, fake, focused, publish } = await mount(view);
    await m.view.user.press(m.view.getByRole("button", named(/^Run$/u)));
    await publish(view);
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(sent(fake)).toEqual(["run", "run"]);
    expect(focused).toEqual([]);
  });

  it("moves to the nearest button when the pressed one is gone", async () => {
    const { m, fake, publish } = await mount(
      panel(button("a", "Alpha"), button("b", "Beta"), button("c", "Gamma")),
    );
    await m.view.user.press(m.view.getByRole("button", named(/^Beta$/u)));
    await publish(panel(button("a", "Alpha"), button("c", "Gamma")));
    await m.view.user.keyboard("{Enter}");
    await m.settle();
    expect(sent(fake)).toEqual(["b", "c"]);
  });

  it("goes back to the composer when the view has no button left", async () => {
    const { m, focused, publish } = await mount(view);
    await m.view.user.press(m.view.getByRole("button", named(/^Run$/u)));
    await publish(panel(text("t", "all done")));
    expect(focused).toEqual(["composer"]);
  });
});

describe("a destructive button", () => {
  const view = panel(button("rm", "Delete"), button("run", "Run"));

  it("sends on the second tap, after it asks", async () => {
    const { m, fake } = await mount(view);
    await m.view.user.press(m.view.getByRole("button", named(/^Delete$/u)));
    await m.settle();
    expect(sent(fake)).toEqual([]);
    expect(m.view.frame()).toContain("Sure?");
    await m.view.user.press(m.view.getByRole("button", named(/^Sure\?$/u)));
    await m.settle();
    expect(sent(fake)).toEqual(["rm"]);
  });

  it("says so in words when its button is only an icon", async () => {
    const { m } = await mount(
      panel({ kind: "button", nodeId: "rm", label: "Delete", icon: "trash" }),
      { settings: { ui: { labels: "none" } } },
    );
    expect(m.view.frame()).not.toContain("Delete");
    await m.view.user.press(m.view.getByRole("button", named(/^Delete$/u)));
    await m.settle();
    expect(m.view.frame()).toContain("Sure?");
  });

  it("is disarmed when the keyboard leaves it", async () => {
    const { m, fake } = await mount(view);
    await m.view.user.press(m.view.getByRole("button", named(/^Delete$/u)));
    await m.view.user.press(m.view.getByRole("button", named(/^Run$/u)));
    await m.settle();
    expect(m.view.frame()).not.toContain("Sure?");
    expect(sent(fake)).toEqual(["run"]);
  });

  it("sends on one tap when the confirmation is switched off", async () => {
    const { m, fake } = await mount(view, {
      settings: { pluginViews: { confirmDestructive: false } },
    });
    await m.view.user.press(m.view.getByRole("button", named(/^Delete$/u)));
    await m.settle();
    expect(sent(fake)).toEqual(["rm"]);
  });

  it("does not ask for a harmless button", async () => {
    const { m, fake } = await mount(view);
    await m.view.user.press(m.view.getByRole("button", named(/^Run$/u)));
    await m.settle();
    expect(sent(fake)).toEqual(["run"]);
  });
});

describe("the panel's height", () => {
  const lines = Array.from({ length: 50 }, (_, i) => text(`l${i}`, `row ${i}`));

  it("caps a phone's panel and scrolls inside it", async () => {
    const { m } = await mount(panel(...lines), { columns: 45, rows: 60 });
    const frame = m.view.frame();
    expect(frame).toContain("row 3");
    expect(frame).not.toContain("row 20");
  });

  it("the phone cap is a setting", async () => {
    const { m } = await mount(panel(...lines), {
      columns: 45,
      rows: 60,
      settings: { pluginViews: { maxSharePhone: 100 } },
    });
    expect(m.view.frame()).toContain("row 20");
  });

  it("folds when its name is tapped, not only its chevron", async () => {
    const { m } = await mount(panel(text("t", "the body"), button("run", "Run")), {
      columns: 45,
      rows: 60,
    });
    await m.view.user.press(m.view.getByText(/jobs/iu));
    await m.settle();
    expect(m.view.frame()).not.toContain("the body");
    await m.view.user.press(m.view.getByText(/jobs/iu));
    await m.settle();
    expect(m.view.frame()).toContain("the body");
  });

  it("folds to its header and opens again", async () => {
    const { m } = await mount(panel(text("t", "the body"), button("run", "Run")));
    expect(m.view.frame()).toContain("the body");
    await m.view.user.press(m.view.getByRole("button", named(/^Collapse$/u)));
    await m.settle();
    expect(m.view.frame()).not.toContain("the body");
    await m.view.user.press(m.view.getByRole("button", named(/^Expand$/u)));
    await m.settle();
    expect(m.view.frame()).toContain("the body");
  });
});

const together = (frame: string): boolean =>
  frame.split("\n").some((row) => row.includes("nightly-backup-job") && row.includes("every day"));

describe("a table", () => {
  const table = panel(
    text("a", "nightly-backup-job  every day at nine  last run succeeded"),
    text("b", "weekly-report-job  every monday  last run failed"),
  );
  it("is stacked into cards on a phone from the first frame", async () => {
    const { m } = await mount(table, { columns: 45, rows: 40 });
    expect(m.view.frame()).toContain("nightly-backup-job");
    expect(together(m.view.frame())).toBe(false);
  });

  it("keeps its columns on a wide window", async () => {
    const { m } = await mount(table, { columns: 150, rows: 40 });
    expect(together(m.view.frame())).toBe(true);
  });
});
