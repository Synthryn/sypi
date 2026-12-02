import type * as JsxRuntime from "sytui/jsx-dev-runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountModels, seededSource } from "./features/models/harness.tsx";
import { freshRoot, mountOnboarding } from "./features/onboarding/harness.tsx";
import { mount as mountComposer } from "./features/composer/harness.tsx";
import { mountFeature } from "./features/testing.tsx";
import { PALETTE_OPEN, paletteFeature } from "./features/palette/index.tsx";
import { mountSettings } from "./features/settings/harness.tsx";

type RealRuntime = typeof JsxRuntime;

const seen = vi.hoisted(() => ({ ids: [] as string[] }));

// Every `data-testid` an element is created with; a render pass lists the frame's elements.
vi.mock("sytui/jsx-dev-runtime", async (original) => {
  const real = await original<RealRuntime>();
  return {
    ...real,
    jsxDEV: (type: unknown, props: Record<string, unknown>, ...rest: unknown[]) => {
      const id = props["data-testid"];
      if (typeof id === "string") seen.ids.push(id);
      return (real.jsxDEV as (...args: unknown[]) => unknown)(type, props, ...rest);
    },
  };
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanups.splice(0)) await undo();
});

/** The test ids of one full render of the surface; each must name exactly one element. */
async function frameIds(redraw: () => Promise<void>): Promise<string[]> {
  seen.ids.length = 0;
  await redraw();
  return [...seen.ids];
}

const duplicates = (ids: readonly string[]): string[] =>
  ids.filter((id, at) => ids.indexOf(id) !== at);

describe("data-testid", () => {
  it("is unique per frame on the settings page, on every tab", async () => {
    const m = await mountSettings({}, [], { columns: 120, rows: 40, still: true });
    cleanups.push(() => m.view.unmount());
    await m.open();
    const first = await frameIds(m.settle);
    expect(first).toContain("settings-tab-keys");
    for (const tab of ["Keys", "Appearance", "Interface"]) {
      await m.view.user.press(m.view.getByText(tab));
      await m.settle();
      const ids = await frameIds(m.settle);
      expect(duplicates(ids), tab).toEqual([]);
    }
    expect(duplicates(first)).toEqual([]);
  });

  it("is unique per frame on onboarding, step by step", async () => {
    const m = await mountOnboarding(freshRoot(), seededSource());
    for (let step = 0; step < 9; step += 1) {
      const ids = await frameIds(m.settle);
      expect(ids, `step ${step}`).toContain("onboarding-next");
      expect(duplicates(ids), `step ${step}`).toEqual([]);
      await m.keys("{ArrowRight}");
    }
  });

  it("is unique per frame in the model picker, with provider and model rows", async () => {
    const m = await mountModels(seededSource());
    await m.actions.run("model.pick");
    await m.settle();
    const ids = await frameIds(m.settle);
    expect(ids).toContain("modal-close");
    expect(ids.some((id) => id.startsWith("model-row-"))).toBe(true);
    expect(duplicates(ids)).toEqual([]);
  });

  it("is unique per frame in the composer, with its input, model and send", async () => {
    const m = await mountComposer();
    cleanups.push(() => m.view.unmount());
    const ids = await frameIds(async () => {
      m.configStore.set((current) => ({ ...current }));
      await m.settle();
    });
    expect(ids).toEqual(
      expect.arrayContaining(["composer-input", "composer-model", "composer-send"]),
    );
    expect(duplicates(ids)).toEqual([]);
  });

  it("is unique per frame in the command palette, with its search and item rows", async () => {
    const m = await mountFeature(paletteFeature, ["palette"]);
    cleanups.push(() => m.view.unmount());
    m.actions.register({ id: "model.pick", title: "Pick model", run: () => {} });
    m.actions.register({ id: "theme.next", title: "Next theme", run: () => {} });
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    const ids = await frameIds(m.settle);
    expect(ids).toEqual(expect.arrayContaining(["palette-search", "palette-item-model.pick"]));
    expect(duplicates(ids)).toEqual([]);
  });
});
