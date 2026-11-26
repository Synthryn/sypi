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

async function mount() {
  const config = testConfig();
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
    rows: 20,
    tailwind: { theme: tailwindThemeCss(first) },
  });
  return { view, configStore, settle: () => view.rerender(app) };
}

const withHeader = (config: SypiConfig, header: Partial<SypiConfig["header"]>): SypiConfig => ({
  ...config,
  header: { ...config.header, ...header },
});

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
});
