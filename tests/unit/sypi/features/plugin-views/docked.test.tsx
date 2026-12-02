import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import { copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { mountFeature } from "../testing.tsx";
import { pluginViewsFeature } from "../../../../../apps/sypi/src/features/plugin-views/index.tsx";
import { nextCursor } from "../../../../../apps/sypi/src/features/plugin-views/tree-keys.ts";
import {
  componentRecord,
  delivery,
  fakeViews,
  holdBack,
  layoutRecord,
  type FakeViews,
} from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  copySink.current = undefined;
  await unmount?.();
  unmount = undefined;
});

const ROWS = ["src", "src/a.ts", "src/b.ts", "docs", "README.md"];
const tree = (selectedId: string | null = null): PublicClientNode => ({
  kind: "group",
  nodeId: "root",
  label: "Files",
  children: [
    {
      kind: "choice",
      nodeId: "tree",
      label: "Files",
      options: ROWS.map((id) => ({ id, label: id })),
      selectedId,
    },
    { kind: "button", nodeId: "refresh", label: "Refresh" },
  ],
});

async function mount(settings: Record<string, Record<string, unknown>>) {
  const fake = fakeViews();
  fake.set({ deliveries: [delivery({ root: tree(), packageId: "files" })] });
  const release = holdBack(fake);
  const focused: string[] = [];
  const m = await mountFeature(
    pluginViewsFeature({ views: fake.views }),
    ["sidebar.left", "sidebar.right", "plugin.views"],
    {
      settings,
      columns: 100,
      before: ({ actions }) => {
        actions.register({
          id: "composer.focus",
          title: "Focus the composer",
          run: () => void focused.push("composer"),
        });
      },
    },
  );
  release(m);
  unmount = () => m.view.unmount();
  await m.settle();
  return { m, fake, focused };
}
const picked = (fake: FakeViews) =>
  fake.actions.map(({ value }) => (value.kind === "choice" ? value.optionId : value.kind));
const DOCKED = { pluginViews: { dockedPanels: "files" } };

describe("a package panel docked in a sidebar", () => {
  it("stays above the composer until the person docks it", async () => {
    const { m } = await mount({});
    expect(m.slots.resolve("sidebar.left")).toHaveLength(0);
    expect(m.view.frame()).toContain("src/a.ts");
  });

  it("moves into the left sidebar, with its controls live", async () => {
    const { m, fake } = await mount(DOCKED);
    expect(m.slots.resolve("sidebar.left")).toHaveLength(1);
    expect(m.view.frame().split("src/a.ts").length - 1, "drawn once").toBe(1);
    await m.view.user.press(m.view.getByRole("button", { name: /^docs$/u }));
    await m.settle();
    expect(picked(fake)).toEqual(["docs"]);
  });

  it("follows the side setting", async () => {
    const { m } = await mount({ pluginViews: { dockedPanels: "files", dockSide: "right" } });
    expect(m.slots.resolve("sidebar.left")).toHaveLength(0);
    expect(m.slots.resolve("sidebar.right")).toHaveLength(1);
  });

  it("walks the tree with the arrow keys and keeps the keyboard in the list", async () => {
    const { m, fake, focused } = await mount(DOCKED);
    // The first control of the screen starts focused: the list itself.
    await m.view.user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await m.settle();
    expect(picked(fake)).toEqual(["src/b.ts"]);
    expect(focused).toEqual([]);
  });

  it("keeps the keyboard in the list when the package republishes the view", async () => {
    const { m, fake } = await mount(DOCKED);
    await m.view.user.keyboard("{ArrowDown}{Enter}");
    await m.settle();
    fake.set({
      deliveries: [
        delivery({ root: tree("src"), packageId: "files", deliveryId: "d2", revision: "2" }),
      ],
    });
    await m.settle();
    await m.view.user.keyboard("{ArrowDown}{Enter}");
    await m.settle();
    expect(picked(fake)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("hands the keyboard back to the composer on Escape", async () => {
    const { m, focused } = await mount(DOCKED);
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(focused).toEqual(["composer"]);
  });
});

describe("keys in a list of paths", () => {
  const key = (current: string, name: string) =>
    nextCursor(
      ROWS.map((id) => ({ id })),
      current,
      name,
    );

  it("open and close branches with Right and Left, and step in and out", () => {
    expect(key("src", "ArrowRight")).toEqual({ move: "src/a.ts" });
    expect(key("src", "ArrowLeft")).toEqual({ pick: "src" });
    expect(key("docs", "ArrowRight")).toEqual({ pick: "docs" });
    expect(key("docs", "ArrowLeft")).toEqual({});
    expect(key("src/b.ts", "ArrowLeft")).toEqual({ move: "src" });
    expect(key("src/b.ts", "Enter")).toEqual({ pick: "src/b.ts" });
  });

  it("stop at both ends of the list", () => {
    expect(key("src", "ArrowUp")).toEqual({ move: "src" });
    expect(key("README.md", "ArrowDown")).toEqual({ move: "README.md" });
    expect(key("src", "a")).toBeUndefined();
  });
});

describe("a static sidebar module", () => {
  const root: PublicClientNode = {
    kind: "group",
    nodeId: "root",
    label: "Tips",
    children: [
      { kind: "button", nodeId: "client:copy:hello", label: "Copy hello" },
      { kind: "button", nodeId: "other", label: "Other" },
    ],
  };

  async function mountModule(settings: Record<string, Record<string, unknown>> = {}) {
    const fake = fakeViews();
    fake.set({
      records: [
        layoutRecord("alpha", "panel", ["body"]),
        componentRecord("alpha", "body", "BODY", root),
      ],
    });
    const m = await mountFeature(pluginViewsFeature({ views: fake.views }), ["sidebar.left"], {
      settings,
      columns: 100,
    });
    unmount = () => m.view.unmount();
    await m.settle();
    return { m, fake };
  }

  it("runs the buttons the client answers itself and leaves the rest inert", async () => {
    const copied: string[] = [];
    copySink.current = (text) => void copied.push(text);
    const { m, fake } = await mountModule();
    await m.view.user.press(m.view.getByRole("button", { name: /^Copy hello$/u }));
    await m.settle();
    expect(copied).toEqual(["hello"]);
    expect(m.view.frame()).toContain("Copied");
    expect(fake.actions).toEqual([]);
    expect(m.view.queryByRole("button", { name: /^Other$/u })).toBeNull();
  });

  it("keeps every button inert when the setting is off", async () => {
    const { m } = await mountModule({ pluginViews: { intents: false } });
    expect(m.view.queryByRole("button", { name: /^Copy hello$/u })).toBeNull();
  });
});
