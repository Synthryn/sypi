import { render } from "sytui/testing";
import { describe, expect, it } from "vitest";
import { registerDefaultActions } from "../actions/defaults.ts";
import { createActionRegistry } from "../actions/registry.ts";
import { App } from "../app.tsx";
import type { SypiConfig } from "../config/schema.ts";
import { createSlotRegistry } from "../slots/registry.ts";
import { createAppStore } from "../state/app-state.ts";
import { createStore } from "../state/store.ts";
import { testConfig } from "../testing/settings.ts";
import { tailwindThemeCss } from "../theme/css.ts";
import { buildCatalog } from "../theme/registry.ts";
import { BUILTIN_THEMES } from "../theme/themes/builtin.ts";

const catalog = buildCatalog(BUILTIN_THEMES);

async function mountWith(settings: Record<string, Record<string, unknown>> = {}) {
  const config = testConfig(settings);
  const configStore = createStore<SypiConfig>(config);
  const store = createAppStore({
    themeId: config.theme.id,
    runtime: { profile: "Review work", workspace: "/work", model: "gpt-6.1-sol" },
  });
  const actions = createActionRegistry();
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const first = catalog.get(config.theme.id);
  if (first === undefined) throw new Error("theme missing");
  const app = (
    <App
      store={store}
      catalog={catalog}
      config={configStore}
      actions={actions}
      slots={createSlotRegistry()}
    />
  );
  const view = await render(app, {
    columns: 100,
    rows: 30,
    tailwind: { theme: tailwindThemeCss(first) },
  });
  return { view, configStore, settle: () => view.rerender(app) };
}

const withHeader = (config: SypiConfig, header: Partial<SypiConfig["header"]>): SypiConfig => ({
  ...config,
  header: { ...config.header, ...header },
});

const mount = () => mountWith();

/** The row of the title, which sits on the middle row of a three-row header. */
const markRow = (frame: string): number =>
  frame.split("\n").findIndex((line) => line.includes("SyPi"));

describe("the header", () => {
  it("names the session and the model, each only while its setting is on", async () => {
    const t = await mount();
    try {
      expect(t.view.frame()).toContain("Review work");
      expect(t.view.frame()).toContain("gpt-6.1-sol");
      t.configStore.set((current) => withHeader(current, { showModel: false }));
      await t.settle();
      expect(t.view.frame()).toContain("Review work");
      expect(t.view.frame()).not.toContain("gpt-6.1-sol");
      t.configStore.set((current) => withHeader(current, { showSession: false }));
      await t.settle();
      expect(t.view.frame()).not.toContain("Review work");
    } finally {
      await t.view.unmount();
    }
  });

  it("centres the mark, title, chips and icon buttons on one line", async () => {
    const t = await mount();
    try {
      const lines = t.view.frame().split("\n");
      const row = lines.findIndex((line) => line.includes("SyPi"));
      expect(lines[row]).toContain("Review work");
      expect(lines[row]).toContain("\u2630");
      expect(lines[row]).toContain("\u2699");
    } finally {
      await t.view.unmount();
    }
  });

  it("offers the settings icon button only while its setting is on", async () => {
    const t = await mount();
    try {
      expect(t.view.queryByRole("button", { name: "Settings" })).not.toBeNull();
      t.configStore.set((current) => withHeader(current, { showSettings: false }));
      await t.settle();
      expect(t.view.queryByRole("button", { name: "Settings" })).toBeNull();
      t.configStore.set((current) =>
        withHeader(current, { showSettings: true, settingsLabel: "Prefs" }),
      );
      await t.settle();
      expect(t.view.queryByRole("button", { name: "Prefs" })).not.toBeNull();
    } finally {
      await t.view.unmount();
    }
  });

  it("is three rows tall, or one when the header size is compact", async () => {
    const regular = await mount();
    const compact = await mountWith({ ui: { headerSize: "compact" } });
    try {
      expect(markRow(regular.view.frame())).toBeGreaterThan(markRow(compact.view.frame()));
    } finally {
      await regular.view.unmount();
      await compact.view.unmount();
    }
  });
});
