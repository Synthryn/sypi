import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCatalog } from "../../../../apps/sypi/src/actions/catalog.ts";
import { panesModule } from "../../../../apps/sypi/src/client-modules/panes/index.ts";
import { panesActions } from "../../../../apps/sypi/src/client-modules/panes/actions.ts";
import { PANES_SURFACES } from "../../../../apps/sypi/src/client-modules/panes/surfaces.ts";
import { clientModules } from "../../../../apps/sypi/src/client-extensions/modules.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { defaultConfig, type SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { delivery, fakeViews } from "../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { mountFeature } from "../features/testing.tsx";
import type {
  ClientModule,
  ClientTerminals,
} from "../../../../apps/sypi/src/client-extensions/api.ts";
import { pageActionId } from "../../../../apps/sypi/src/client-extensions/pages.ts";
import { moduleFeature } from "./testing.ts";
import { eventually } from "../../../helpers/eventually.ts";

const surfaces = {
  version: 1,
  module: "hello",
  pages: [{ id: "hello", title: "Hello", slash: ["hello"] }],
  terminals: [],
} as const;
const OPEN = pageActionId("fixture", "hello");

const unmounts: (() => Promise<void>)[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
  for (const undo of unmounts.splice(0)) await undo();
});

async function mount(module: ClientModule) {
  const feature = moduleFeature(module, { surfaces });
  const m = await mountFeature(feature, ["transcript", "composer"], {
    before: ({ slots }) => {
      slots.declare("transcript", () => <span>TRANSCRIPT</span>);
      slots.declare("composer", () => <span>COMPOSER</span>);
    },
  });
  unmounts.push(() => m.view.unmount());
  return { ...m, feature };
}

describe("client page contribution", () => {
  it("appears with its package and is gone, closed and refocused, when the package is disabled", async () => {
    const onOpen = vi.fn<() => void>();
    const onClose = vi.fn<() => void>();
    const focus = vi.fn<() => void>();
    const m = await mount({
      activate: ({ pages }) =>
        pages.register("hello", { render: () => <span>HELLO PAGE</span>, onOpen, onClose }),
    });
    m.actions.register({ id: "composer.focus", title: "Focus", run: focus });
    expect(m.actions.get(OPEN)).toMatchObject({ title: "Hello", slash: ["hello"] });
    expect(m.view.frame()).toContain("TRANSCRIPT");

    await m.actions.run(OPEN);
    await m.settle();
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(m.view.frame()).toContain("HELLO PAGE");
    expect(m.view.frame()).not.toContain("TRANSCRIPT");
    expect(m.view.frame()).not.toContain("COMPOSER");

    m.feature.setEnabled(false);
    await m.settle();
    expect(m.actions.get(OPEN)).toBeUndefined();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(m.view.frame()).toContain("TRANSCRIPT");
    expect(m.view.frame()).toContain("COMPOSER");
    expect(m.view.frame()).not.toContain("HELLO PAGE");

    m.feature.setEnabled(true);
    await eventually(() => expect(m.actions.get(OPEN)).toBeDefined());
  });

  it("closes from the page itself and can open again", async () => {
    let close: (() => void) | undefined;
    const m = await mount({
      activate: ({ pages }) =>
        pages.register("hello", {
          render: (page) => {
            close = page.close;
            return <span>HELLO PAGE</span>;
          },
        }),
    });
    await m.actions.run(OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("HELLO PAGE");
    close?.();
    await m.settle();
    expect(m.view.frame()).toContain("TRANSCRIPT");
    await m.actions.run(OPEN);
    await m.settle();
    expect(m.view.frame()).toContain("HELLO PAGE");
  });

  it("adds nothing for a page the manifest does not declare", async () => {
    const m = await mount({
      activate: ({ pages }) => pages.register("other", { render: () => <span>X</span> }),
    });
    await m.feature.ready();
    expect(m.actions.get(pageActionId("fixture", "other"))).toBeUndefined();
    // The module broke the contract, so the package adds nothing, its stubs included.
    expect(m.actions.get(OPEN)).toBeUndefined();
    expect(m.view.frame()).toContain("TRANSCRIPT");
  });

  it("does not load the module until the page is first opened", async () => {
    const onLoad = vi.fn<() => void>();
    const feature = moduleFeature(
      {
        activate: ({ pages }) => pages.register("hello", { render: () => <span>HELLO PAGE</span> }),
      },
      { surfaces, onLoad },
    );
    const m = await mountFeature(feature, ["transcript", "composer"], {
      before: ({ slots }) => slots.declare("transcript", () => <span>TRANSCRIPT</span>),
    });
    unmounts.push(() => m.view.unmount());
    expect(m.actions.get(OPEN)).toMatchObject({ title: "Hello", slash: ["hello"] });
    await m.settle();
    expect(onLoad).not.toHaveBeenCalled();
    await m.actions.run(OPEN);
    await m.settle();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(m.view.frame()).toContain("HELLO PAGE");
    await m.actions.run(OPEN);
    expect(onLoad).toHaveBeenCalledTimes(1);
  });
});

describe("the stats package", () => {
  it("imports its client code the first time its page opens, not when it is enabled", async () => {
    const imported = vi.fn<() => void>();
    const home = await mkdtemp(join(tmpdir(), "sypi-stats-"));
    homes.push(home);
    const feature = moduleFeature(
      async () => {
        imported();
        return (await clientModules["usage-stats"]?.load()) ?? { activate: () => () => undefined };
      },
      {
        surfaces: {
          version: 1,
          module: "usage-stats",
          pages: [{ id: "stats", title: "Stats", slash: ["stats"], icon: "chart" }],
          terminals: [],
        },
        id: "stats",
        home,
        control: {},
      },
    );
    const m = await mountFeature(feature, ["transcript", "composer"], {
      before: ({ slots }) => slots.declare("transcript", () => <span>TRANSCRIPT</span>),
    });
    unmounts.push(() => m.view.unmount());
    await m.settle();
    expect(m.actions.get(pageActionId("stats", "stats"))).toMatchObject({ slash: ["stats"] });
    expect(imported).not.toHaveBeenCalled();
    await m.actions.run(pageActionId("stats", "stats"));
    await m.settle();
    expect(imported).toHaveBeenCalledTimes(1);
    expect(m.view.frame()).not.toContain("TRANSCRIPT");
  });
});

const text = (value: string) => ({ kind: "text", nodeId: "t", text: value }) as const;

describe("a page drawn from a package's view", () => {
  const board = {
    version: 1,
    pages: [{ id: "board", title: "Board", slash: ["board"], view: "board-view" }],
    terminals: [],
  } as const;
  const BOARD = pageActionId("kanban", "board");

  async function open() {
    const fake = fakeViews();
    const feature = moduleFeature(undefined, { surfaces: board, id: "kanban", views: fake.views });
    const m = await mountFeature(feature, ["transcript", "composer"], {
      before: ({ slots }) => {
        slots.declare("transcript", () => <span>TRANSCRIPT</span>);
        slots.declare("composer", () => <span>COMPOSER</span>);
      },
    });
    unmounts.push(() => m.view.unmount());
    return { m, fake, feature };
  }

  it("shows the published nodes, follows the package, and leaves with it", async () => {
    const { m, fake, feature } = await open();
    expect(m.actions.get(BOARD)).toMatchObject({ title: "Board", slash: ["board"] });
    await m.actions.run(BOARD);
    await m.settle();
    expect(m.view.frame()).toContain("has not published this page yet");
    expect(m.view.frame()).not.toContain("TRANSCRIPT");

    fake.set({
      deliveries: [
        delivery({ packageId: "other", viewId: "board-view", root: text("OTHER PACKAGE") }),
        delivery({ packageId: "kanban", viewId: "elsewhere", root: text("OTHER VIEW") }),
        delivery({ packageId: "kanban", viewId: "board-view", root: text("TO DO: ship") }),
      ],
    });
    await m.settle();
    expect(m.view.frame()).toContain("TO DO: ship");
    expect(m.view.frame()).not.toContain("OTHER");

    fake.set({
      deliveries: [
        delivery({
          packageId: "kanban",
          viewId: "board-view",
          revision: "2",
          root: text("DONE: ship"),
        }),
      ],
    });
    await m.settle();
    expect(m.view.frame()).toContain("DONE: ship");

    feature.setEnabled(false);
    await m.settle();
    expect(m.actions.get(BOARD)).toBeUndefined();
    expect(m.view.frame()).toContain("TRANSCRIPT");
    expect(m.view.frame()).not.toContain("DONE: ship");
  });

  it("closes with Esc and returns to the conversation", async () => {
    const { m, fake } = await open();
    fake.set({
      deliveries: [delivery({ packageId: "kanban", viewId: "board-view", root: text("TO DO") })],
    });
    await m.actions.run(BOARD);
    await m.settle();
    expect(m.view.frame()).toContain("TO DO");
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).toContain("TRANSCRIPT");
    expect(m.view.frame()).not.toContain("TO DO");
  });
});

describe("the panes package's actions", () => {
  const PANE = "panes.nvim.open";
  async function mountPanes() {
    const feature = moduleFeature(panesModule, {
      surfaces: PANES_SURFACES,
      id: "panes",
      actions: panesActions,
    });
    const m = await mountFeature(feature, ["transcript"], {});
    unmounts.push(() => m.view.unmount());
    return { m, feature };
  }

  it("exist only while the package is enabled", async () => {
    const { m, feature } = await mountPanes();
    for (const id of [PANE, "panes.lazygit.open", "pane.escape", "split.toggle", "split.swap"])
      expect(m.actions.get(id), id).toBeDefined();
    expect(m.actions.get("split.toggle")).toMatchObject({ slash: ["split"] });
    feature.setEnabled(false);
    for (const id of [PANE, "panes.lazygit.open", "pane.escape", "split.toggle", "split.swap"])
      expect(m.actions.get(id), id).toBeUndefined();
    feature.setEnabled(true);
    expect(m.actions.get(PANE)).toBeDefined();
  });

  it("keep the person's own key over the package's default", async () => {
    const { m } = await mountPanes();
    const keys = defaultConfig("/tmp/home").keys;
    const chord = (id: string) =>
      buildCatalog(m.actions.list(), {
        keymap: { [PANE]: { keys: ["alt+x"] } },
        commands: {},
      }).actions.find((action) => action.id === id)?.keys;
    expect(chord(PANE)).toEqual(["alt+x"]);
    expect(chord("panes.lazygit.open")).toEqual([keys.lazygit]);
  });
});

const TASKS = { version: 1, pages: [], terminals: [{ id: "tasks", title: "Tasks" }] } as const;

describe("client terminal contribution", () => {
  it("opens only declared kinds, and only kinds the person has settings for", async () => {
    let held: ClientTerminals | undefined;
    const feature = moduleFeature(
      {
        activate: ({ terminals }) => {
          held = terminals;
          return () => undefined;
        },
      },
      {
        surfaces: {
          version: 1,
          module: "hello",
          pages: [],
          terminals: [
            { id: "nvim", title: "Neovim" },
            { id: "shell", title: "Shell" },
          ],
        },
      },
    );
    const m = await mountFeature(feature, ["transcript"], {});
    unmounts.push(() => m.view.unmount());
    await feature.ready();
    expect(await held?.open("lazygit")).toEqual({
      ok: false,
      reason: 'no terminal "lazygit" is declared',
    });
    // Declared, but the person never set a program for it: the package cannot supply a command line itself.
    expect(await held?.open("shell")).toEqual({
      ok: false,
      reason: 'No program is set for "shell"; add it to panes.programs.',
    });
  });

  it("follows a changed program setting without a restart", async () => {
    const config = createStore<SypiConfig>(testConfig());
    const feature = moduleFeature(undefined, { surfaces: TASKS, id: "runner" });
    const m = await mountFeature(feature, ["transcript"], { config });
    unmounts.push(() => m.view.unmount());
    const OPEN_TASKS = "terminal.runner.tasks";
    expect(await m.actions.run(OPEN_TASKS)).toMatchObject({ ok: false });
    config.set(testConfig({ panes: { programs: "tasks=sh" } }));
    expect(await m.actions.run(OPEN_TASKS)).toEqual({ ok: true });
  });

  it("runs a package's own kind only as the person's setting says", async () => {
    const feature = moduleFeature(undefined, { surfaces: TASKS, id: "runner" });
    const m = await mountFeature(feature, ["transcript"], {
      settings: { panes: { programs: 'tasks=sh -c "echo hi" ; other=x' } },
    });
    unmounts.push(() => m.view.unmount());
    const OPEN_TASKS = "terminal.runner.tasks";
    expect(m.actions.get(OPEN_TASKS)).toMatchObject({ title: "Open Tasks" });
    expect(await m.actions.run(OPEN_TASKS)).toEqual({ ok: true });
    feature.setEnabled(false);
    expect(m.actions.get(OPEN_TASKS)).toBeUndefined();
  });
});
