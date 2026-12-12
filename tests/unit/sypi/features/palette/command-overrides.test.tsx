import { afterEach, describe, expect, it } from "vitest";
import { mountFeature } from "../testing.tsx";
import {
  PALETTE_OPEN,
  paletteFeature,
} from "../../../../../apps/sypi/src/features/palette/index.tsx";
import {
  CHEATSHEET_OPEN,
  cheatsheetFeature,
} from "../../../../../apps/sypi/src/features/cheatsheet/index.tsx";
import { actionLabel } from "../../../../../apps/sypi/src/features/tour/model.ts";
import { createActionRegistry } from "../../../../../apps/sypi/src/actions/registry.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

/** The user renames one command and hides another in `actions.commands`. */
const settings = {
  progress: { reduceMotion: true },
  actions: {
    commands: {
      "zebra.renamed": { title: "Okapi grooming" },
      "zebra.hidden": { hidden: true },
    },
  },
};

const declare = (actions: {
  register: (spec: { id: string; title: string; keys?: string[]; run: () => void }) => unknown;
}): void => {
  actions.register({
    id: "zebra.renamed",
    title: "Zebra shipped name",
    keys: ["f7"],
    run: () => {},
  });
  actions.register({ id: "zebra.hidden", title: "Zebra secret", keys: ["f8"], run: () => {} });
  actions.register({ id: "zebra.plain", title: "Zebra plain", keys: ["f9"], run: () => {} });
};

describe("the user's command title and hidden overrides", () => {
  it("show in the command palette", async () => {
    const m = await mountFeature(paletteFeature, ["palette"], { settings, rows: 40 });
    unmount = () => m.view.unmount();
    declare(m.actions);
    await m.actions.run(PALETTE_OPEN);
    await m.settle();
    await m.view.user.keyboard("@commands ");
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("Zebra plain");
    expect(frame).toContain("Okapi grooming");
    expect(frame).not.toContain("Zebra shipped name");
    expect(frame).not.toContain("Zebra secret");
  });

  it("show in the shortcut sheet", async () => {
    const m = await mountFeature(cheatsheetFeature, ["palette"], {
      settings,
      rows: 40,
      before: ({ actions }) => {
        actions.register({ id: CHEATSHEET_OPEN, title: "Hotkeys", keys: ["f1"], run: () => {} });
        declare(actions);
      },
    });
    unmount = () => m.view.unmount();
    await m.actions.run(CHEATSHEET_OPEN);
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("Zebra plain");
    expect(frame).toContain("Okapi grooming");
    expect(frame).not.toContain("Zebra shipped name");
    expect(frame).not.toContain("Zebra secret");
  });

  it("name a keyless, slashless command in a tour hint by its new title", () => {
    const config = testConfig({
      actions: { keymap: {}, commands: { "clipboard.copyPrompt": { title: "Grab my prompt" } } },
    });
    const actions = createActionRegistry();
    actions.register({ id: "clipboard.copyPrompt", title: "Copy last prompt", run: () => {} });
    expect(actionLabel(config, actions, "clipboard.copyPrompt", true)).toBe("Grab my prompt");
  });
});
