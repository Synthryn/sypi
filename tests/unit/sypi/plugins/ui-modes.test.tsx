import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../features/testing.tsx";
import { moduleFeature } from "../client-extensions/testing.ts";
import { pluginViewsFeature } from "../../../../apps/sypi/src/features/plugin-views/index.tsx";
import { pageActionId } from "../../../../apps/sypi/src/client-extensions/pages.ts";
import {
  componentRecord,
  delivery,
  fakeViews,
  holdBack,
  layoutRecord,
} from "../../../../apps/sypi/src/features/plugin-views/testing.ts";

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

const panel = () => {
  const fake = fakeViews();
  fake.set({
    deliveries: [
      delivery({
        packageId: "files",
        root: {
          kind: "group",
          nodeId: "root",
          label: "Files",
          children: [{ kind: "text", nodeId: "t", text: "PANEL BODY" }],
        },
      }),
    ],
  });
  return { fake, release: holdBack(fake) };
};

describe("host-drawn plugin UI", () => {
  it("draws a portable panel in both interfaces", async () => {
    for (const mode of ["full", "minimal"] as const) {
      const { fake, release } = panel();
      const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["plugin.views"], {
        settings: { ui: { mode } },
        columns: 100,
      });
      unmounts.push(() => m.view.unmount());
      release(m);
      await m.settle();
      expect(m.view.frame(), mode).toContain("PANEL BODY");
    }
  });

  it("docks a panel in the sidebar in Full and in the dock above the composer in Minimal", async () => {
    for (const mode of ["full", "minimal"] as const) {
      const { fake, release } = panel();
      const m = await mountFeature(
        pluginViewsFeature({ views: fake.views }),
        ["sidebar.left", "session.dock"],
        { settings: { ui: { mode }, pluginViews: { dockedPanels: "files" } }, columns: 100 },
      );
      unmounts.push(() => m.view.unmount());
      release(m);
      await m.settle();
      expect(m.view.frame(), mode).toContain("PANEL BODY");
      expect(m.slots.resolve("sidebar.left")).toHaveLength(mode === "full" ? 1 : 0);
      expect(m.slots.resolve("session.dock")).toHaveLength(mode === "full" ? 0 : 1);
    }
  });
});

describe("a package's own layout", () => {
  it("is drawn in Full and not in Minimal, where there are no sidebars", async () => {
    const fake = fakeViews();
    fake.set({
      records: [
        layoutRecord("alpha", "panel", ["body"]),
        componentRecord("alpha", "body", "ALPHA"),
      ],
    });
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["sidebar.left"], {
      columns: 100,
    });
    unmounts.push(() => m.view.unmount());
    await m.settle();
    expect(m.view.frame()).toContain("ALPHA");
    expect(m.slots.resolve("sidebar.left", "full")).toHaveLength(1);
    expect(m.slots.resolve("sidebar.left", "minimal")).toHaveLength(0);
  });
});

describe("a Full-only client package", () => {
  const surfaces = {
    version: 1,
    module: "hello",
    pages: [{ id: "hello", title: "Hello", slash: ["hello"] }],
    terminals: [],
  } as const;
  const OPEN = pageActionId("fixture", "hello");

  it("opens its page in Full", async () => {
    let loaded = false;
    const feature = moduleFeature(
      {
        activate: ({ pages }) => pages.register("hello", { render: () => <span>HELLO PAGE</span> }),
      },
      { surfaces, modes: ["full"], onLoad: () => (loaded = true) },
    );
    const m = await mountFeature(feature, ["transcript"], {
      settings: { ui: { mode: "full" } },
      before: ({ slots }) => slots.declare("transcript", () => <span>TRANSCRIPT</span>),
    });
    unmounts.push(() => m.view.unmount());
    expect(await m.actions.run(OPEN)).toMatchObject({ ok: true });
    await m.settle();
    expect(loaded).toBe(true);
    expect(m.view.frame()).toContain("HELLO PAGE");
  });

  it("keeps its entry in Minimal, says it is unavailable, loads nothing, and returns live", async () => {
    let loaded = false;
    const feature = moduleFeature(
      {
        activate: ({ pages }) => pages.register("hello", { render: () => <span>HELLO PAGE</span> }),
      },
      { surfaces, modes: ["full"], onLoad: () => (loaded = true) },
    );
    const m = await mountFeature(feature, ["transcript"], {
      settings: { ui: { mode: "minimal" } },
      before: ({ slots }) => slots.declare("transcript", () => <span>TRANSCRIPT</span>),
    });
    unmounts.push(() => m.view.unmount());
    expect(m.actions.get(OPEN)).toMatchObject({ title: "Hello", slash: ["hello"] });
    expect(await m.actions.run(OPEN)).toEqual({
      ok: false,
      reason: "Hello is unavailable in the Minimal interface",
    });
    await m.settle();
    expect(loaded).toBe(false);
    expect(m.view.frame()).not.toContain("HELLO PAGE");

    feature.setEnabled(false);
    expect(m.actions.get(OPEN)).toBeUndefined();
    feature.setEnabled(true);
    expect(m.actions.get(OPEN)).toBeDefined();
  });
});
