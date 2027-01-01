import { afterEach, describe, expect, it } from "vitest";
import { defaultCatalog, shippedCatalog } from "../../../../apps/sypi/src/actions/defaults.ts";
import { buildKeymap } from "../../../../apps/sypi/src/actions/keymap.ts";
import { App } from "../../../../apps/sypi/src/app.tsx";
import { createSlotRegistry } from "../../../../apps/sypi/src/slots/registry.ts";
import { createAppStore } from "../../../../apps/sypi/src/state/app-state.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { tailwindThemeCss } from "../../../../apps/sypi/src/theme/css.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { shippedActionRegistry } from "../../../helpers/shipped-actions.ts";
import { runKeyed } from "../shell/keyed.tsx";

/** What tmux, Terminal.app, mosh and phone SSH apps send for F8; no other key shares it. */
const F8 = "\u001b[19~";
const PRESETS = ["default", "vim", "emacs", "lean"];

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

/** The app in `mode` with the keys of `preset`; tells which actions bytes of a terminal run. */
async function terminal(mode: string, preset: string) {
  const config = testConfig({ ui: { mode }, keys: { preset } });
  const catalog = buildCatalog(builtinThemes());
  const theme = catalog.get(config.theme.id);
  if (theme === undefined) throw new Error("theme missing");
  const store = createAppStore({
    themeId: theme.id,
    runtime: { profile: "Default", workspace: "/work" },
  });
  const ran: string[] = [];
  const actions = shippedActionRegistry();
  for (const { id, title } of shippedCatalog(config).actions)
    actions.provide({ id, title, run: () => void ran.push(id) });
  const keyed = await runKeyed(
    <App
      store={store}
      catalog={catalog}
      config={createStore(config)}
      actions={actions}
      slots={createSlotRegistry()}
    />,
    { keymap: buildKeymap(config), tailwind: { theme: tailwindThemeCss(theme) } },
    { columns: 80, rows: 24 },
  );
  stop = () => keyed.stop();
  return { ran, send: (bytes: string) => keyed.send(bytes) };
}

describe("the key that reconnects, as an old terminal sends it", () => {
  it.each([
    ...["full", "zen", "minimal", "inline"].map((mode) => ({ mode, preset: "default" })),
    ...PRESETS.slice(1).map((preset) => ({ mode: "full", preset })),
  ])("runs nothing else in $mode with the $preset keys", async ({ mode, preset }) => {
    const { ran, send } = await terminal(mode, preset);
    await send(F8);
    expect(ran).toEqual(["app.reconnect"]);
  });

  it.each(PRESETS)("is nobody else's with the %s keys, with a modifier neither", (preset) => {
    const { actions } = shippedCatalog(testConfig({ keys: { preset } }));
    const users = actions.filter((action) => action.keys.some((key) => /\bf8\b/u.test(key)));
    expect(users.map((action) => action.id)).toEqual(["app.reconnect"]);
  });

  it("is the only key, so none is named that a terminal sends as another one", () => {
    const action = defaultCatalog(testConfig()).actions.find(({ id }) => id === "app.reconnect");
    expect(action?.keys).toEqual(["f8"]);
  });
});
