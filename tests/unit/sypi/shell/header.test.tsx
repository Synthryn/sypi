import { render } from "@synthryn/sytui/testing";
import { describe, expect, it } from "vitest";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { createActionRegistry } from "../../../../apps/sypi/src/actions/registry.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import type { SypiConfig } from "../../../../apps/sypi/src/config/schema.ts";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { Header } from "../../../../apps/sypi/src/shell/header.tsx";
import { SlotsProvider } from "../../../../apps/sypi/src/slots/slot.tsx";
import { EnvironmentProvider } from "../../../../apps/sypi/src/theme/context.tsx";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";

const catalog = buildCatalog(builtinThemes());

async function mountWith(
  settings: Record<string, Record<string, unknown>> = {},
  size: { columns: number; model: string; effort?: string } = {
    columns: 120,
    model: "gpt-6.1-sol",
  },
) {
  // These tests find the header by its title, which is off by default.
  const config = testConfig({
    ...settings,
    header: { showTitle: true, ...settings["header"] },
  });
  const configStore = createStore<SypiConfig>(config);
  const store = createAppStore({
    themeId: config.theme.id,
    runtime: {
      profile: "Review work",
      workspace: "/work",
      model: size.model,
      ...(size.effort === undefined ? {} : { effort: size.effort }),
    },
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
    columns: size.columns,
    rows: 30,
    tailwind: { theme: tailwindThemeCss(first) },
  });
  return { view, configStore, settle: () => view.rerender(app) };
}

const withHeader = (config: SypiConfig, header: Partial<SypiConfig["header"]>): SypiConfig => ({
  ...config,
  header: { ...config.header, ...header },
});

/** The row of the title, which sits on the middle row of a three-row header. */
const markRow = (frame: string): number =>
  frame.split("\n").findIndex((line) => line.includes("SyPi"));

describe("the header", () => {
  it("folds the model and Settings into one menu on a phone, keeping Commands", async () => {
    const t = await mountWith({}, { columns: 40, model: "private-fixture-model" });
    try {
      const frame = t.view.frame();
      expect(frame).not.toContain("private-fixture-model");
      expect(t.view.queryByRole("button", { name: "More" })).not.toBeNull();
      expect(t.view.queryByRole("button", { name: "Menu" })).not.toBeNull();
    } finally {
      await t.view.unmount();
    }
  });

  it("keeps the model and Settings on one row where the sidebar cannot dock", async () => {
    const t = await mountWith({}, { columns: 80, model: "private-fixture-model" });
    const wide = await mountWith({}, { columns: 160, model: "private-fixture-model" });
    try {
      expect(t.view.frame()).toContain("private-fixture-model");
      expect(t.view.queryByRole("button", { name: "More" })).toBeNull();
      expect(t.view.queryByRole("button", { name: "Settings" })).not.toBeNull();
      expect(wide.view.frame()).toContain("private-fixture-model");
      expect(wide.view.queryByRole("button", { name: "More" })).toBeNull();
    } finally {
      await t.view.unmount();
      await wide.view.unmount();
    }
  });

  it("shows the model as a plain picker, only while its setting is on, and no profile chip", async () => {
    const t = await mountWith();
    try {
      expect(t.view.frame()).toContain("gpt-6.1-sol");
      expect(t.view.frame()).not.toContain("Review work");
      t.configStore.set((current) => withHeader(current, { showModel: false }));
      await t.settle();
      expect(t.view.frame()).not.toContain("gpt-6.1-sol");
    } finally {
      await t.view.unmount();
    }
  });

  it("centres the mark, title, model and icon buttons on one line", async () => {
    const t = await mountWith({ header: { showGear: true } });
    try {
      const lines = t.view.frame().split("\n");
      const row = lines.findIndex((line) => line.includes("SyPi"));
      expect(lines[row]).toContain("gpt-6.1-sol");
      expect(lines[row]).toContain("\u2318");
      expect(lines[row]).toContain("\u2699");
    } finally {
      await t.view.unmount();
    }
  });

  it("leaves the app's name out of the header when nothing is set", async () => {
    const t = await mountWith();
    try {
      t.configStore.set(() => testConfig());
      await t.settle();
      const row = t.view
        .frame()
        .split("\n")
        .find((line) => line.includes("gpt-6.1-sol"));
      expect(row).toBeDefined();
      expect(row).not.toContain("SyPi");
    } finally {
      await t.view.unmount();
    }
  });

  it("shows the title and the mark only while their settings are on", async () => {
    const t = await mountWith();
    try {
      const titleRow = (): string =>
        t.view
          .frame()
          .split("\n")
          .find((line) => line.includes("gpt-6.1-sol")) ?? "";
      expect(titleRow()).toContain("SyPi");
      t.configStore.set((current) => withHeader(current, { showTitle: false }));
      await t.settle();
      expect(titleRow()).not.toContain("SyPi");
      const withMark = titleRow().search(/\S/u);
      t.configStore.set((current) => withHeader(current, { showTitle: false, showMark: false }));
      await t.settle();
      expect(titleRow().search(/\S/u)).toBeGreaterThan(withMark);
    } finally {
      await t.view.unmount();
    }
  });

  it("offers the settings icon button only while its setting is on", async () => {
    const t = await mountWith();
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

  it("ends with a gear after Commands, only while its setting is on, and never on a phone", async () => {
    const gearOn = { header: { showGear: true } };
    const t = await mountWith(gearOn);
    const phone = await mountWith(gearOn, { columns: 40, model: "private-fixture-model" });
    try {
      const gear = () => t.view.queryByRole("button", { name: "Open settings" });
      expect(gear()).not.toBeNull();
      expect(phone.view.queryByRole("button", { name: "Open settings" })).toBeNull();
      t.configStore.set((current) => withHeader(current, { showGear: false }));
      await t.settle();
      expect(gear()).toBeNull();
    } finally {
      await t.view.unmount();
      await phone.view.unmount();
    }
  });

  it("is three rows tall, or one when the header size is compact", async () => {
    const regular = await mountWith();
    const compact = await mountWith({ ui: { headerSize: "compact" } });
    try {
      expect(markRow(regular.view.frame())).toBeGreaterThan(markRow(compact.view.frame()));
    } finally {
      await regular.view.unmount();
      await compact.view.unmount();
    }
  });
});

async function pixelRows(columns: number, rows: number): Promise<string[]> {
  const config = testConfig({ header: { showTitle: true } });
  const theme = catalog.get(config.theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const actions = createActionRegistry();
  const store = createAppStore({ themeId: theme.id, runtime: undefined });
  registerDefaultActions(actions, { store, catalog, exit: () => undefined });
  const view = await render(
    <SlotsProvider value={createSlotRegistry()}>
      <EnvironmentProvider value={{ theme, config, actions, graphics: true }}>
        <div className="flex flex-col">
          <Header app={store} client={createClientStore({ schedule: () => () => undefined })} />
          <span>BELOW</span>
        </div>
      </EnvironmentProvider>
    </SlotsProvider>,
    { columns, rows, tailwind: { theme: tailwindThemeCss(theme) } },
  );
  const lines = view.frame().split("\n");
  await view.unmount();
  return lines;
}

describe("the header on pixels", () => {
  it.each([56, 80])("keeps the session title on the middle row at %i columns", async (columns) => {
    const rows = await pixelRows(columns, 24);
    expect(rows.findIndex((row) => row.includes("New session"))).toBe(1);
  });
});
