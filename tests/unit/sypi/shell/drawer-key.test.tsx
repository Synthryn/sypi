import { afterEach, describe, expect, it } from "vitest";
import { App } from "../../../../apps/sypi/src/app.tsx";
import { registerDefaultActions } from "../../../../apps/sypi/src/actions/defaults.ts";
import { buildKeymap } from "../../../../apps/sypi/src/actions/keymap.ts";
import { sidebarsFeature } from "../../../../apps/sypi/src/shell/sidebars.tsx";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import { runKeyed } from "./keyed.tsx";

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

describe("the session drawer's key", () => {
  it("closes the drawer it opened, both pressed as real keys", async () => {
    const config = testConfig();
    const configStore = createStore(config);
    const catalog = buildCatalog(builtinThemes());
    const theme = catalog.get(config.theme.id);
    if (theme === undefined) throw new Error("theme missing");
    const app = createAppStore({
      themeId: theme.id,
      runtime: { profile: "Default", workspace: "/work" },
    });
    const client = createClientStore({ schedule: () => () => undefined });
    const actions = shippedActionRegistry();
    registerDefaultActions(actions, { store: app, catalog, exit: () => undefined });
    const slots = createSlotRegistry();
    const uninstall = sidebarsFeature.install({
      app,
      client,
      config: configStore,
      actions,
      slots,
    });
    const terminal = await runKeyed(
      <App store={app} catalog={catalog} config={configStore} actions={actions} slots={slots} />,
      { keymap: buildKeymap(config), tailwind: { theme: tailwindThemeCss(theme) } },
      { columns: 80, rows: 24 },
    );
    stop = async () => {
      uninstall?.();
      await terminal.stop();
    };
    const ctrlB = "\x02";
    await terminal.send(ctrlB);
    expect(app.get().sidebars?.left).toBe(true);
    await terminal.send(ctrlB);
    expect(app.get().sidebars?.left).toBeUndefined();
    await terminal.send(ctrlB);
    expect(app.get().sidebars?.left).toBe(true);
  });
});
