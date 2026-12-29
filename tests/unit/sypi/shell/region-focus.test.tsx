import type { ReactElement } from "react";
import { Button } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";
import { describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import type { SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import type { FeatureContext } from "../../../../apps/sypi/src/features/feature.ts";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import {
  FOCUS_NEXT,
  FOCUS_PREVIOUS,
  litRegion,
  regionFocusFeature,
} from "../../../../apps/sypi/src/shell/region-focus.ts";
import { eventually } from "../../../helpers/eventually.ts";

const catalog = buildCatalog(builtinThemes());

/** The shell with a focusable button in the header and the transcript; the composer's focus is a recorded action. */
async function mount(mode: SypiConfig["ui"]["mode"] = "full") {
  const base = testConfig();
  const config = { ...base, ui: { ...base.ui, mode } };
  const store = createAppStore({
    themeId: config.theme.id,
    runtime: { profile: "Default", workspace: "/work" },
  });
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const log: string[] = [];
  actions.provide({
    id: "composer.focus",
    title: "Focus composer",
    run: () => void log.push("composer"),
  });
  const slots = createSlotRegistry();
  const button = (name: string) => (): ReactElement => (
    <Button aria-label={name} onFocus={() => log.push(name)}>
      {name}
    </Button>
  );
  slots.declare("header", button("header-button"));
  slots.declare("transcript", button("transcript-button"));
  slots.declare("composer", () => <span>COMPOSER</span>);
  regionFocusFeature.install({ actions } as unknown as FeatureContext);
  const first = catalog.get(config.theme.id);
  if (first === undefined) throw new Error("theme missing");
  const app = (
    <App
      store={store}
      catalog={catalog}
      config={createStore(config)}
      actions={actions}
      slots={slots}
    />
  );
  const view = await render(app, {
    columns: 100,
    rows: 30,
    tailwind: { theme: tailwindThemeCss(first) },
  });
  return { view, actions, log };
}

describe("F6 region focus", () => {
  it("in Zen F6 walks between the conversation and the composer", async () => {
    const m = await mount("zen");
    try {
      expect(m.view.frame()).not.toContain("header-button");
      // Launch focus is the header's first control: the conversation comes first, then the composer.
      await m.actions.run(FOCUS_NEXT);
      await m.actions.run(FOCUS_NEXT);
      expect(m.log.at(-1)).toBe("composer");
      const composer = () => m.log.filter((entry) => entry === "composer").length;
      const before = composer();
      // No header or sidebars: the next stop is the conversation, not the composer again.
      expect(await m.actions.run(FOCUS_NEXT)).toEqual({ ok: true });
      expect(composer()).toBe(before);
      await m.actions.run(FOCUS_PREVIOUS);
      expect(composer()).toBe(before + 1);
    } finally {
      await m.view.unmount();
    }
  });

  it("F6 leaves the composer for the header and Shift+F6 comes back to it", async () => {
    const m = await mount();
    try {
      // The first element drawn takes focus at launch (a header control); F6 goes on from there.
      await m.actions.run(FOCUS_NEXT);
      await m.actions.run(FOCUS_NEXT);
      expect(m.log.at(-1)).toBe("composer");
      const composerFocuses = m.log.filter((entry) => entry === "composer").length;
      await m.actions.run(FOCUS_NEXT);
      expect(m.log.filter((entry) => entry === "composer")).toHaveLength(composerFocuses);
      await m.actions.run(FOCUS_PREVIOUS);
      expect(m.log.filter((entry) => entry === "composer")).toHaveLength(composerFocuses + 1);
    } finally {
      await m.view.unmount();
    }
  });

  it("starts from where focus really is, not from where F6 last put it", async () => {
    const m = await mount();
    try {
      await m.actions.run(FOCUS_NEXT);
      await m.actions.run(FOCUS_NEXT);
      // Focus moved by the user (Tab, a click) into the transcript: F6 goes on from there.
      m.log.length = 0;
      await m.view.user.press(m.view.getByText("transcript-button"));
      await m.actions.run(FOCUS_NEXT);
      await eventually(() => expect(m.log.at(-1)).toBe("composer"));
    } finally {
      await m.view.unmount();
    }
  });

  it("lights a region for F6 but not for a click inside it", async () => {
    const m = await mount();
    try {
      // The mark is module state: clear what earlier tests' F6 left.
      litRegion.set(undefined);
      await m.view.user.press(m.view.getByText("transcript-button"));
      expect(m.log).toContain("transcript-button");
      expect(litRegion.get()).toBeUndefined();
      await m.actions.run(FOCUS_NEXT);
      expect(litRegion.get()).toBe("composer");
    } finally {
      await m.view.unmount();
    }
  });
});
