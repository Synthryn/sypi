import { afterEach, describe, expect, it, vi } from "vitest";
import { mountFeature } from "../features/testing.tsx";
import type { ClientModule, ClientTerminals } from "./api.ts";
import { pageActionId } from "./pages.ts";
import { moduleFeature } from "./testing.ts";

const surfaces = {
  version: 1,
  module: "hello",
  pages: [{ id: "hello", title: "Hello", slash: ["hello"] }],
  terminals: [],
} as const;
const OPEN = pageActionId("fixture", "hello");

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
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
    await vi.waitFor(() => expect(m.actions.get(OPEN)).toBeDefined());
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
    await vi.waitFor(() => expect(m.actions.get(pageActionId("fixture", "other"))).toBeUndefined());
    expect(m.actions.get(OPEN)).toBeUndefined();
  });
});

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
    // Declared, but no `panes.kinds.shell` setting: the package cannot supply a command line itself.
    expect(await held?.open("shell")).toEqual({
      ok: false,
      reason: 'no settings for terminal "shell"',
    });
  });
});
